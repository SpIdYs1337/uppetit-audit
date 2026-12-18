import { after, NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { clientAddress, consumeRateLimit } from '@/lib/rateLimit';
import { hashToken } from '@/lib/security';
import { appOrigin, mailReady, sendPasswordRecovery } from '@/lib/mail';

export const dynamic = 'force-dynamic';
const schema = z.object({ email: z.string().trim().email().max(254).transform(value => value.toLowerCase()) }).strict();
const accepted = () => NextResponse.json({ success: true });

async function issueRecovery(email: string) {
  const users = await prisma.user.findMany({
    where: { email: { equals: email, mode: 'insensitive' }, emailVerifiedAt: { not: null }, isActive: true, passwordHash: { not: null } },
    select: { id: true, email: true, emailVerifiedAt: true, authVersion: true },
    take: 2,
  });
  if (users.length !== 1) return;
  const user = users[0];
  if (!user.email || !user.emailVerifiedAt) return;

  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const data = { email: user.email, emailVerifiedAt: user.emailVerifiedAt, authVersion: user.authVersion, tokenHash, expiresAt: new Date(Date.now() + 15 * 60_000) };
  await prisma.passwordRecovery.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
  try {
    // The fragment is not transmitted in HTTP requests or reverse proxy logs.
    await sendPasswordRecovery(user.email, `${appOrigin()}/reset-password#token=${token}`);
  } catch {
    await prisma.passwordRecovery.deleteMany({ where: { userId: user.id, tokenHash } });
    console.error('Password recovery mail delivery failed');
  }
}

export async function POST(request: Request) {
  if (!await consumeRateLimit('password-recovery-ip', clientAddress(request), 30)) {
    return NextResponse.json({ error: 'Слишком много запросов. Повторите через 15 минут.' }, { status: 429 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Введите корректный адрес электронной почты' }, { status: 400 });
  if (!mailReady()) return NextResponse.json({ error: 'Восстановление по почте пока недоступно. Обратитесь в поддержку.' }, { status: 503 });
  if (!await consumeRateLimit('password-recovery-email', parsed.data.email, 3)) return accepted();

  // Return the same response before checking the account or contacting SMTP.
  after(async () => {
    try { await issueRecovery(parsed.data.email); }
    catch { console.error('Password recovery request failed'); }
  });
  return accepted();
}
