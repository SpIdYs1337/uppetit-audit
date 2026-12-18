'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Brand } from '@/components/Brand';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Button, Field, Notice } from '@/components/ui';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/password-recovery', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || 'Не удалось отправить запрос');
      setSent(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ошибка соединения. Попробуйте снова.');
    } finally { setBusy(false); }
  }

  return <main className="min-h-dvh bg-dotted flex flex-col items-center justify-center p-4 relative">
    <div className="absolute right-5 top-5"><ThemeToggle /></div>
    <section className="ui-panel w-full max-w-[420px] p-6 sm:p-9 space-y-6">
      <Brand />
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Восстановление пароля</h1>
        <p className="ui-muted mt-2 text-sm">Укажите электронную почту, которую вы подтвердили в личном кабинете.</p>
      </div>
      {sent ? <div className="space-y-4">
        <Notice>Если адрес привязан и подтверждён, на него придёт письмо со ссылкой для восстановления. Проверьте входящие и папку «Спам». Ссылка действует 15 минут.</Notice>
        <Button variant="secondary" className="w-full" onClick={() => setSent(false)}>Указать другой адрес</Button>
      </div> : <form onSubmit={submit} className="space-y-4">
        <Field label="Электронная почта"><input type="email" autoComplete="email" required maxLength={254} className="ui-field" value={email} onChange={event => setEmail(event.target.value)} disabled={busy} /></Field>
        {error && <Notice error>{error}</Notice>}
        <Button type="submit" loading={busy} className="w-full">Отправить ссылку</Button>
      </form>}
      <p className="ui-muted text-sm">Если у вас нет доступа к подтверждённой почте, обратитесь в поддержку <a className="underline" href="mailto:sos@uppetit.ru">sos@uppetit.ru</a>.</p>
      <Link href="/" className="ui-button ui-button-ghost w-full">Вернуться к входу</Link>
    </section>
  </main>;
}
