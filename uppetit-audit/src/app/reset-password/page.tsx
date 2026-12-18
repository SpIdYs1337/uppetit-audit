'use client';

import { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Brand } from '@/components/Brand';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Button, Field, Icon, LoadingState, Notice } from '@/components/ui';
import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH } from '@/lib/sessionPolicy';
import { passwordIsAllowed, PASSWORD_REQUIREMENTS } from '@/lib/passwordPolicy';

function subscribeToHash(callback: () => void) {
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
}

export default function ResetPasswordPage() {
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash, () => null);
  const token = hash === null ? null : new URLSearchParams(hash.slice(1)).get('token');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (!passwordIsAllowed(password)) { setError(PASSWORD_REQUIREMENTS); return; }
    if (password !== repeat) { setError('Пароли не совпадают'); return; }
    setBusy(true);
    try {
      const response = await fetch('/api/password-recovery/confirm', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || 'Не удалось изменить пароль');
      setPassword('');
      setRepeat('');
      window.history.replaceState(null, '', '/reset-password');
      setDone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ошибка соединения. Попробуйте снова.');
    } finally { setBusy(false); }
  }

  return <main className="min-h-dvh bg-dotted flex flex-col items-center justify-center p-4 relative">
    <div className="absolute right-5 top-5"><ThemeToggle /></div>
    <section className="ui-panel w-full max-w-[420px] p-6 sm:p-9 space-y-6">
      <Brand />
      <h1 className="text-2xl font-semibold tracking-tight">Новый пароль</h1>
      {done ? <Notice>Пароль изменён. Все прежние сеансы завершены. Войдите с новым паролем.</Notice> : hash === null ? <LoadingState /> : !token || !/^[A-Za-z0-9_-]{43}$/.test(token) ? <Notice error>Ссылка недействительна. Запросите новое письмо.</Notice> : <form onSubmit={submit} className="space-y-4">
        <p className="ui-muted text-sm">{PASSWORD_REQUIREMENTS}</p>
        <Field label="Новый пароль"><div className="relative"><input className="ui-field pr-12" type={show ? 'text' : 'password'} autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} maxLength={MAX_PASSWORD_LENGTH} value={password} onChange={event => setPassword(event.target.value)} disabled={busy} /><button type="button" className="absolute right-1 top-0 min-h-11 px-3 ui-muted" aria-label={show ? 'Скрыть пароль' : 'Показать пароль'} onClick={() => setShow(!show)}><Icon name="eye" /></button></div></Field>
        <Field label="Повторите пароль"><input className="ui-field" type={show ? 'text' : 'password'} autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} maxLength={MAX_PASSWORD_LENGTH} value={repeat} onChange={event => setRepeat(event.target.value)} disabled={busy} /></Field>
        {error && <Notice error>{error}</Notice>}
        <Button type="submit" loading={busy} className="w-full">Сохранить новый пароль</Button>
      </form>}
      {!done && <Link href="/forgot-password" className="ui-button ui-button-secondary w-full">Запросить новое письмо</Link>}
      <Button variant="ghost" className="w-full" onClick={() => window.location.assign('/')}>Вернуться к входу</Button>
    </section>
  </main>;
}
