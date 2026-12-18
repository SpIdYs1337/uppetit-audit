'use client';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { AccountShell } from '@/components/AccountShell';
import { Button, LoadingState, Notice } from '@/components/ui';
function Confirmation() {
 const token = useSearchParams().get('token');
 const [busy, setBusy] = useState(false), [done, setDone] = useState(false), [error, setError] = useState('');
 async function confirm() {
  setBusy(true); setError('');
  try { const r = await fetch('/api/profile/email/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) }); const data = await r.json(); if (!r.ok) throw Error(data.error); setDone(true); history.replaceState(null, '', '/confirm-email'); }
  catch(e) { setError(e instanceof Error ? e.message : 'Ошибка соединения'); } finally { setBusy(false); }
 }
 return <AccountShell title="Подтверждение почты"><section className="ui-panel p-6 space-y-4">{done ? <Notice>Адрес подтверждён и привязан к вашему аккаунту.</Notice> : <><p>Нажмите кнопку, чтобы подтвердить адрес. Ссылка действует 15 минут и используется один раз.</p><Button disabled={!token} loading={busy} onClick={() => void confirm()}>Подтвердить адрес</Button>{!token && <Notice error>В ссылке отсутствует код подтверждения.</Notice>}</>}{error && <Notice error>{error}</Notice>}<Link className="ui-button ui-button-secondary" href="/profile">В личный кабинет</Link></section></AccountShell>;
}
export default function ConfirmEmailPage() { return <Suspense fallback={<LoadingState />}><Confirmation /></Suspense>; }
