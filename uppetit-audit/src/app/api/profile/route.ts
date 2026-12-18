import { NextResponse } from 'next/server';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/requireAuth';
import { verifyPassword } from '@/lib/security';
import { consumeRateLimit } from '@/lib/rateLimit';
export const dynamic = 'force-dynamic';
const select = { id: true, name: true, login: true, phone: true, email: true, emailVerifiedAt: true, role: true, totpEnabled: true };
const schema = z.object({ name: z.string().trim().min(1).max(200), phone: z.string().trim().max(32).regex(/^[+0-9() -]*$/), password: z.string().max(128).default('') }).strict();
export async function GET() {
 const { error, session } = await requireAuth(); if (error || !session) return error;
 const user = await prisma.user.findUnique({ where: { id: session.user.id }, select });
 return user ? NextResponse.json(user) : NextResponse.json({ error: 'Аккаунт не найден' }, { status: 404 });
}
export async function PATCH(request: Request) {
 const { error, session } = await requireAuth(); if (error || !session) return error;
 if (!await consumeRateLimit('profile-update', session.user.id, 30)) return NextResponse.json({ error: 'Слишком много попыток' }, { status: 429 });
 const parsed = schema.safeParse(await request.json().catch(() => null));
 if (!parsed.success) return NextResponse.json({ error: 'Проверьте имя и телефон. Роль и логин меняет администратор.' }, { status: 400 });
 const current = await prisma.user.findUnique({ where: { id: session.user.id } });
 if (!current?.isActive || !current.passwordHash) return NextResponse.json({ error: 'Аккаунт недоступен' }, { status: 403 });
 const phone = parsed.data.phone || null;
 const changedPhone = phone !== current.phone;
 if (changedPhone && !await verifyPassword(parsed.data.password, current.passwordHash)) return NextResponse.json({ error: 'Для изменения телефона подтвердите текущий пароль' }, { status: 403 });
 try {
  const updated = await prisma.$transaction(async tx => {
   if (phone && await tx.user.findFirst({ where: { id: { not: current.id }, OR: [{ phone }, { login: phone }] }, select: { id: true } })) throw Error('Phone already in use');
   const claimed = await tx.user.updateMany({ where: { id: current.id, authVersion: current.authVersion, isActive: true }, data: { name: parsed.data.name, phone, ...(changedPhone ? { authVersion: { increment: 1 } } : {}) } });
   if (claimed.count !== 1) throw Error('Account changed');
   if (changedPhone) {
    await tx.authSession.deleteMany({ where: { userId: current.id, id: { not: session.sessionId } } });
    await tx.authSession.update({ where: { id: session.sessionId }, data: { authVersion: current.authVersion + 1, pendingTotp: null, pendingTotpUntil: null } });
   }
   return tx.user.findUnique({ where: { id: current.id }, select });
  }, { isolationLevel: 'Serializable' });
  return NextResponse.json(updated);
 } catch (e) {
  return NextResponse.json({ error: e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' ? 'Телефон уже используется' : 'Не удалось сохранить. Обновите страницу.' }, { status: 409 });
 }
}
