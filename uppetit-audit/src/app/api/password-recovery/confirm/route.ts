import { after, NextResponse } from 'next/server';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { hashPassword, hashToken } from '@/lib/security';
import { passwordIsAllowed, PASSWORD_REQUIREMENTS } from '@/lib/passwordPolicy';
import { clientAddress, consumeRateLimit } from '@/lib/rateLimit';
import { sendPasswordChanged } from '@/lib/mail';

export const dynamic = 'force-dynamic';
const schema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), password: z.string().refine(passwordIsAllowed, PASSWORD_REQUIREMENTS) }).strict();
const invalidLink = () => NextResponse.json({ error: 'Ссылка устарела, уже использована или недействительна. Запросите новое письмо.' }, { status: 400 });

export async function POST(request: Request) {
  if (!await consumeRateLimit('password-recovery-confirm-ip', clientAddress(request), 50)) {
    return NextResponse.json({ error: 'Слишком много попыток. Повторите через 15 минут.' }, { status: 429 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: `Проверьте ссылку. ${PASSWORD_REQUIREMENTS}` }, { status: 400 });
  const tokenHash = hashToken(parsed.data.token);
  if (!await consumeRateLimit('password-recovery-confirm-token', tokenHash, 10)) {
    return NextResponse.json({ error: 'Слишком много попыток. Запросите новое письмо.' }, { status: 429 });
  }
  const recovery = await prisma.passwordRecovery.findUnique({ where: { tokenHash } });
  if (!recovery || recovery.expiresAt <= new Date()) return invalidLink();
  const passwordHash = await hashPassword(parsed.data.password);

  try {
    const changed = await prisma.$transaction(async tx => {
      const claimed = await tx.passwordRecovery.deleteMany({ where: { userId: recovery.userId, tokenHash, expiresAt: { gt: new Date() } } });
      if (claimed.count !== 1) return false;
      const updated = await tx.user.updateMany({
        where: { id: recovery.userId, isActive: true, email: recovery.email, emailVerifiedAt: recovery.emailVerifiedAt,
          authVersion: recovery.authVersion, passwordHash: { not: null } },
        data: { passwordHash, authVersion: { increment: 1 }, inviteTokenHash: null, inviteExpiresAt: null, invitePurpose: null },
      });
      if (updated.count !== 1) return false;
      await tx.authSession.deleteMany({ where: { userId: recovery.userId } });
      await tx.emailVerification.deleteMany({ where: { userId: recovery.userId } });
      return true;
    });
    if (!changed) return invalidLink();
  } catch {
    return NextResponse.json({ error: 'Не удалось изменить пароль. Повторите попытку.' }, { status: 409 });
  }

  after(async () => {
    try { await sendPasswordChanged(recovery.email); }
    catch { console.error('Password change notification failed'); }
  });
  return NextResponse.json({ success: true });
}
