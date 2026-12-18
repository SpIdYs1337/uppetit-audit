import { NextResponse } from 'next/server';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { hashToken } from '@/lib/security';
import { clientAddress, consumeRateLimit } from '@/lib/rateLimit';
export const dynamic = 'force-dynamic';
const schema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export async function POST(request: Request) {
 if (!await consumeRateLimit('email-confirm-ip', clientAddress(request), 50)) return NextResponse.json({ error: 'Слишком много попыток' }, { status: 429 });
 const parsed = schema.safeParse(await request.json().catch(() => null));
 if (!parsed.success) return NextResponse.json({ error: 'Неверная ссылка' }, { status: 400 });
 try {
  const success = await prisma.$transaction(async tx => {
   const pending = await tx.emailVerification.findUnique({ where: { tokenHash: hashToken(parsed.data.token) } });
   if (!pending || pending.expiresAt <= new Date()) return false;
   if (await tx.user.findFirst({ where: { id: { not: pending.userId }, email: { equals: pending.email, mode: 'insensitive' } }, select: { id: true } })) return false;
   const claimed = await tx.emailVerification.deleteMany({ where: { id: pending.id, tokenHash: pending.tokenHash, expiresAt: { gt: new Date() } } });
   if (claimed.count !== 1) return false;
   const result = await tx.user.updateMany({ where: { id: pending.userId, authVersion: pending.authVersion, isActive: true }, data: { email: pending.email, emailVerifiedAt: new Date() } });
   return result.count === 1;
  }, { isolationLevel: 'Serializable' });
  return success ? NextResponse.json({ success: true }) : NextResponse.json({ error: 'Ссылка устарела или уже использована. Запросите новое письмо.' }, { status: 400 });
 } catch { return NextResponse.json({ error: 'Этот адрес уже занят или привязка изменилась. Запросите новое письмо.' }, { status: 409 }); }
}
