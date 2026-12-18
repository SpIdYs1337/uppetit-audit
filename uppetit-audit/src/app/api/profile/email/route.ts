import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/requireAuth';
import { hashToken, verifyPassword } from '@/lib/security';
import { consumeRateLimit } from '@/lib/rateLimit';
import { appOrigin, localMailPreview, mailReady, sendVerification } from '@/lib/mail';
export const dynamic = 'force-dynamic';
const schema = z.object({ email: z.string().trim().email().max(254).transform(v => v.toLowerCase()), password: z.string().min(1).max(128) }).strict();
export async function POST(request: Request) {
 const { error, session } = await requireAuth(); if (error || !session) return error;
 if (!await consumeRateLimit('email-link', session.user.id, 5)) return NextResponse.json({ error: 'Подождите 15 минут перед повторной отправкой' }, { status: 429 });
 const parsed = schema.safeParse(await request.json().catch(() => null));
 if (!parsed.success) return NextResponse.json({ error: 'Укажите корректный адрес и текущий пароль' }, { status: 400 });
 if (!mailReady()) return NextResponse.json({ error: 'Отправка писем ещё не настроена. Обратитесь к администратору.' }, { status: 503 });
 const user = await prisma.user.findUnique({ where: { id: session.user.id } });
 if (!user?.isActive || !user.passwordHash || !await verifyPassword(parsed.data.password, user.passwordHash)) return NextResponse.json({ error: 'Неверный пароль' }, { status: 403 });
 const occupied = await prisma.user.findFirst({ where: { email: { equals: parsed.data.email, mode: 'insensitive' }, id: { not: user.id } }, select: { id: true } });
 if (occupied) return NextResponse.json({ error: 'Почта уже привязана к другому аккаунту' }, { status: 409 });
 const token = randomBytes(32).toString('base64url'), tokenHash = hashToken(token);
 const data = { email: parsed.data.email, tokenHash, authVersion: user.authVersion, expiresAt: new Date(Date.now() + 15 * 60_000) };
 await prisma.emailVerification.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
 const url = `${appOrigin()}/confirm-email?token=${token}`;
 try { await sendVerification(parsed.data.email, url); }
 catch {
  await prisma.emailVerification.deleteMany({ where: { userId: user.id, tokenHash } });
  return NextResponse.json({ error: 'Письмо не отправлено. Проверьте настройки SMTP или попробуйте позже.' }, { status: 502 });
 }
 return NextResponse.json({ success: true, ...(localMailPreview() ? { previewUrl: url } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
}
