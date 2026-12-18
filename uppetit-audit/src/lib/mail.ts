import nodemailer from 'nodemailer';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const SUPPORT_EMAIL = 'sos@uppetit.ru';
export function appOrigin() {
  const origin = new URL(process.env.AUTH_URL || process.env.NEXTAUTH_URL || 'http://localhost:3000');
  if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(origin.hostname)) throw Error('HTTPS is required');
  return origin.origin;
}
export function localMailPreview() {
  if (process.env.MAIL_TRANSPORT !== 'preview') return false;
  const db = new URL(process.env.DATABASE_URL || 'http://invalid');
  return ['localhost', '127.0.0.1'].includes(new URL(appOrigin()).hostname)
    && ['localhost', '127.0.0.1'].includes(db.hostname);
}
export function mailReady() {
  return localMailPreview() || !!(process.env.SMTP_USER && process.env.SMTP_PASSWORD && process.env.SMTP_FROM);
}
async function sendMail(email: string, subject: string, text: string) {
  if (localMailPreview()) return;
  if (!mailReady()) throw Error('SMTP is not configured');
  const port = Number(process.env.SMTP_PORT || 465);
  if (![465, 587].includes(port)) throw Error('Use TLS SMTP port 465 or 587');
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.yandex.ru', port, secure: port === 465, requireTLS: port === 587,
    auth: { user: process.env.SMTP_USER!, pass: process.env.SMTP_PASSWORD! },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
  });
  await transport.sendMail({ from: process.env.SMTP_FROM!, to: email, replyTo: SUPPORT_EMAIL, subject, text });
}

export async function sendVerification(email: string, url: string) {
  await sendMail(email, 'Подтверждение почты UPPETIT',
    `Подтвердите адрес электронной почты для аккаунта UPPETIT: ${url}\nСсылка действует 15 минут и используется один раз. Если вы не запрашивали привязку, проигнорируйте письмо.\nОбратная связь: ${SUPPORT_EMAIL}`);
}

export async function sendPasswordRecovery(email: string, url: string) {
  if (localMailPreview()) {
    // Keep recovery links in a local, ignored directory, outside the web root.
    const directory = join(process.cwd(), '.preview');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, 'password-recovery-email.txt'), `Кому: ${email}\n${url}\n`, { mode: 0o600 });
    return;
  }
  await sendMail(email, 'Восстановление пароля UPPETIT',
    `Для установки нового пароля откройте ссылку:\n${url}\n\nСсылка действует 15 минут и используется один раз. Если вы не запрашивали восстановление, проигнорируйте письмо.\nОбратная связь: ${SUPPORT_EMAIL}`);
}

export async function sendPasswordChanged(email: string) {
  await sendMail(email, 'Пароль UPPETIT изменён',
    `Пароль вашего аккаунта UPPETIT изменён. Все прежние сеансы входа завершены. Если это сделали не вы, обратитесь в службу поддержки: ${SUPPORT_EMAIL}`);
}
