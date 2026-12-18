import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/requireAuth';
import { z } from 'zod';
import { Role } from '@prisma/client';
import { locationAccessWhere, calculateAudit } from '@/lib/accessControl';
import { isAuditPhotoUrl } from '@/lib/photoPolicy';
import webpush from 'web-push';
import { s3Client } from '@/lib/s3'; // <-- Единый клиент S3
import { filtersFromParams, historyWhere, historyInclude, formatHistoryAudit } from '@/lib/auditHistory';

export const dynamic = 'force-dynamic';

// Настройка ключей Web-Push
if (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) webpush.setVapidDetails(
  'mailto:admin@uppetit.ru',
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '',
  process.env.VAPID_PRIVATE_KEY || ''
);

// Вспомогательная функция для извлечения ключа
function getS3Key(urlStr: string): string | null {
  try {
    let pathPart = '';
    if (urlStr.startsWith('http')) {
      const url = new URL(urlStr);
      pathPart = decodeURIComponent(url.pathname);
    } else {
      pathPart = decodeURIComponent(urlStr);
    }

    if (pathPart.startsWith('/')) {
      pathPart = pathPart.substring(1);
    }
    return pathPart || null;
  } catch {
    return null;
  }
}

// --- ZOD СХЕМЫ ---
const auditPostSchema = z.object({
  locationId: z.string().min(1, "Требуется ID точки"),
  checklistId: z.string().min(1, "Требуется ID чек-листа"),
  checklistVersionId: z.string().min(1),
  shiftEmployees: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
  generalComment: z.string().max(5000).optional(),
  answers: z.array(z.object({
    itemId: z.string().min(1),
    zone: z.string().optional(),
    questionText: z.string(),
    isOk: z.boolean(),
    isSkipped: z.boolean().optional().default(false),
    photos: z.array(z.string().refine(isAuditPhotoUrl, 'Недопустимая ссылка на фото')).max(20).default([]),
    comment: z.string().max(5000).optional()
  })).min(1).max(1000)
});

const auditDeleteSchema = z.object({
  id: z.string().optional().nullable(),
  clearAll: z.string().optional().nullable(),
});

export async function POST(req: Request) {
  const { error, session } = await requireAuth();
  if (error) return error;

  try {
    const body = await req.json();
    const data = auditPostSchema.parse(body);

    const activeVersion = await prisma.checklistVersion.findFirst({
      where: { checklistId: data.checklistId, isActive: true },
      include: { items: true, checklist: true }
    });

    if (!activeVersion) {
      return NextResponse.json({ error: 'Не найдена активная версия чек-листа' }, { status: 400 });
    }
    if (activeVersion.id !== data.checklistVersionId) return NextResponse.json({ error: 'Чек-лист изменился. Начните проверку по актуальной версии.' }, { status: 409 });
    if (activeVersion.checklist.isArchived || (session!.user.role !== Role.ADMIN && !activeVersion.checklist.allowedRoles.includes(session!.user.role))) {
      return NextResponse.json({ error: 'Чек-лист недоступен' }, { status: 403 });
    }
    let calculated;
    try { calculated = calculateAudit(activeVersion.items, data.answers); }
    catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'Неверные ответы' }, { status: 400 }); }

    const [user, location] = await Promise.all([
      prisma.user.findUnique({ where: { id: session!.user.id }, select: { login: true, name: true } }),
      prisma.location.findFirst({
        where: { id: data.locationId, ...locationAccessWhere(session!.user) },
        include: {
          tu: { select: { id: true, name: true, login: true } },
          tus: { select: { id: true, name: true, login: true } }
        }
      })
    ]);
    if (!location || !location.isActive) return NextResponse.json({ error: 'Точка недоступна' }, { status: 403 });
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const end = location.activeTo ? new Date(location.activeTo) : null; end?.setHours(23, 59, 59, 999);
    if ((location.activeFrom && location.activeFrom > new Date()) || (end && end < today)) {
      return NextResponse.json({ error: 'Точка неактивна в выбранный период' }, { status: 403 });
    }

    let actingTuName = 'Не был назначен';
    if (location?.tus && location.tus.length > 0) {
      actingTuName = location.tus.map(t => t.name || t.login).join(', ');
    } else if (location?.tu) {
      actingTuName = location.tu.name || location.tu.login;
    }

    const actingAuditorName = user ? (user.name || user.login) : 'Неизвестный аудитор';

    const newAudit = await prisma.audit.create({
      data: {
        userId: session!.user.id,
        locationId: data.locationId,
        auditorName: actingAuditorName,
        locationName: location?.name || 'Неизвестная точка',
        tuName: actingTuName,
        checklistVersionId: activeVersion.id,
        score: calculated.score,
        maxScore: calculated.maxScore,
        shiftEmployees: data.shiftEmployees,
        generalComment: data.generalComment,

        answers: {
          create: calculated.answers
        }
      }
    });

    try {
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const todayEnd = new Date();
      todayEnd.setHours(23, 59, 59, 999);

      await prisma.visitPlan.updateMany({
        where: {
          userId: session!.user.id,
          locationId: data.locationId,
          status: 'PLANNED',
          date: { gte: todayStart, lte: todayEnd }
        },
        data: { status: 'DONE' }
      });
    } catch (planError) {
      console.error('Не удалось автоматически закрыть план визита:', planError);
    }

    try {
      const targetUsers = await prisma.user.findMany({
        where: {
          isActive: true,
          passwordHash: { not: null },
          pushSubscription: { not: null },
          OR: [
            { role: Role.ADMIN },
            ...(location.tuId ? [{ id: location.tuId }] : []),
            { locations: { some: { id: data.locationId } } }
          ]
        },
        select: { id: true, pushSubscription: true }
      });

      if (targetUsers.length > 0) {
        const notificationPayload = JSON.stringify({
          title: 'Завершен аудит точки! 📍',
          body: `Точка: ${location.name}\nРезультат: ${calculated.score} из ${calculated.maxScore} б.\nАудитор: ${actingAuditorName}`,
          icon: '/logo3.png',
          badge: '/logo3.png',
        });

        for (const targetUser of targetUsers) {
          if (!targetUser.pushSubscription) continue;
          try {
            const subscriptionObj = JSON.parse(targetUser.pushSubscription);
            await webpush.sendNotification(subscriptionObj, notificationPayload);
          } catch (pushSendErr) {
            console.error(`Ошибка отправки пуша пользователю ${targetUser.id}:`, pushSendErr);
            if (typeof pushSendErr === 'object' && pushSendErr !== null && 'statusCode' in pushSendErr && (pushSendErr.statusCode === 410 || pushSendErr.statusCode === 404)) {
              await prisma.user.update({
                where: { id: targetUser.id },
                data: { pushSubscription: null }
              });
            }
          }
        }
      }
    } catch (pushGlobalError) {
      console.error('Ошибка в блоке отправки пуш-уведомлений:', pushGlobalError);
    }

    return NextResponse.json({ success: true, audit: newAudit });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: 'Неверные данные формы', details: err.issues }, { status: 400 });
    }
    console.error('Ошибка POST /api/audits:', err);
    return NextResponse.json({ error: 'Ошибка сохранения аудита' }, { status: 500 });
  }
}

export async function GET(req: Request) {
  const { error, session } = await requireAuth();
  if (error) return error;

  try {
    const params = new URL(req.url).searchParams;
    const paginated = params.has('page');
    const page = Number(params.get('page') ?? 1);
    const pageSize = Number(params.get('pageSize') ?? 25);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000 || ![10, 25, 50, 100].includes(pageSize)) {
      return NextResponse.json({ error: 'Некорректная страница истории' }, { status: 400 });
    }
    const filters = filtersFromParams(params);
    let whereClause;
    try { whereClause = historyWhere(session!.user, filters); }
    catch { return NextResponse.json({ error: 'Проверьте выбранный период' }, { status: 400 }); }
    const sort = params.get('sort') ?? 'desc';
    if (!['asc', 'desc'].includes(sort)) return NextResponse.json({ error: 'Некорректная сортировка' }, { status: 400 });

    // Array responses remain compatible with older installed PWA clients.
    if (!paginated) {
      const audits = await prisma.audit.findMany({ where: whereClause, take: 200, include: historyInclude, orderBy: [{ date: 'desc' }, { id: 'desc' }] });
      return NextResponse.json(audits.map(formatHistoryAudit), { headers: { 'Cache-Control': 'no-store' } });
    }
    const result = await prisma.$transaction(async tx => {
      const total = await tx.audit.count({ where: whereClause });
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const effectivePage = Math.min(page, totalPages);
      const audits = await tx.audit.findMany({
        where: whereClause, take: pageSize, skip: (effectivePage - 1) * pageSize,
        include: historyInclude, orderBy: [{ date: sort as 'asc' | 'desc' }, { id: sort as 'asc' | 'desc' }],
      });
      return { audits: audits.map(formatHistoryAudit), total, page: effectivePage, pageSize, totalPages };
    }, { isolationLevel: 'RepeatableRead' });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof z.ZodError) return NextResponse.json({ error: 'Некорректные фильтры истории' }, { status: 400 });
    console.error('Ошибка GET /api/audits:', err);
    return NextResponse.json({ error: 'Ошибка загрузки аудитов' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const { error } = await requireAuth([Role.ADMIN]);
  if (error) return error;

  try {
    const { searchParams } = new URL(req.url);
    const queryData = auditDeleteSchema.parse({
      id: searchParams.get('id'),
      clearAll: searchParams.get('clearAll')
    });

    const bucketName = (process.env.S3_BUCKET_NAME || '').trim();
    const objectsToDelete: string[] = [];

    // СЦЕНАРИЙ А: Полная очистка
    if (queryData.clearAll === 'true') {
      const allAnswers = await prisma.answer.findMany({ select: { photos: true } });
      allAnswers.forEach(ans => {
        ans.photos.forEach(url => {
          const key = getS3Key(url);
          if (key) objectsToDelete.push(key);
        });
      });

      if (objectsToDelete.length > 0 && bucketName) {
        console.log(`[S3] Запуск массовой очистки (${objectsToDelete.length} файлов)...`);
        await Promise.all(objectsToDelete.map(async (key) => {
          try {
            await s3Client.deleteObject({ Bucket: bucketName, Key: key }).promise();
          } catch {
             // Игнорируем ошибки при массовой очистке
          }
        }));
      }

      await prisma.audit.deleteMany({});

    // СЦЕНАРИЙ Б: Одиночное удаление
    } else if (queryData.id) {
      const targetAudit = await prisma.audit.findUnique({
        where: { id: queryData.id },
        include: { answers: true }
      });

      if (!targetAudit) {
        return NextResponse.json({ error: 'Аудит не найден' }, { status: 404 });
      }

      console.log('\n--- [S3 DEBUG] НАЧИНАЕМ УДАЛЕНИЕ ---');
      targetAudit.answers.forEach(ans => {
        ans.photos.forEach(url => {
          const key = getS3Key(url);
          if (key) objectsToDelete.push(key);
        });
      });

      console.log(`[S3] Найдено ключей для удаления: ${objectsToDelete.length}`);

      if (objectsToDelete.length > 0 && bucketName) {
        for (const key of objectsToDelete) {
          try {
            console.log(`[S3] Удаляю файл: ${key}...`);
            await s3Client.deleteObject({ Bucket: bucketName, Key: key }).promise();
            console.log(`[S3] ✅ Успешно удален: ${key}`);
          } catch (s3Err) {
            console.error(`❌ [S3] Ошибка при удалении файла ${key}:`, s3Err);
          }
        }
      } else {
        console.log('⚠️ [S3] Удаление пропущено: фото нет или бакет не задан.');
      }

      await prisma.audit.delete({ where: { id: queryData.id } });

    } else {
      return NextResponse.json({ error: 'Нет ID для удаления' }, { status: 400 });
    }

    return NextResponse.json({ success: true, deletedPhotosCount: objectsToDelete.length });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: 'Неверные параметры запроса', details: err.issues }, { status: 400 });
    }
    console.error('Ошибка DELETE /api/audits:', err);
    return NextResponse.json({ error: 'Ошибка удаления' }, { status: 500 });
  }
}
