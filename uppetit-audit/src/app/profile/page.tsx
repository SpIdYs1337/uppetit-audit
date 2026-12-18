'use client';
import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { useSession } from 'next-auth/react';
import { AccountShell } from '@/components/AccountShell';
import { Badge, Button, Field, LoadingState, Notice } from '@/components/ui';
import { fetcher } from '@/lib/fetcher';

type Profile = { name: string | null; login: string; phone: string | null; email: string | null; emailVerifiedAt: string | null; role: string; totpEnabled: boolean };
export default function ProfilePage() {
 const { data, error, mutate } = useSWR<Profile>('/api/profile', fetcher);
 const { update } = useSession();
 const [edited, setEdited] = useState<Partial<{ name: string; phone: string; email: string }>>({});
 const name = edited.name ?? data?.name ?? '', phone = edited.phone ?? data?.phone ?? '', email = edited.email ?? data?.email ?? '';
 const setName = (name: string) => setEdited(value => ({ ...value, name }));
 const setPhone = (phone: string) => setEdited(value => ({ ...value, phone }));
 const setEmail = (email: string) => setEdited(value => ({ ...value, email }));
 const [password, setPassword] = useState(''), [code, setCode] = useState('');
 const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [failed, setFailed] = useState(false), [preview, setPreview] = useState('');
 async function action(url: string, method: string, body: object, success: string) {
  setBusy(true); setMessage(''); setPreview(''); setFailed(false);
  try {
   const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
   const result = await response.json();
   if (!response.ok) throw Error(result.error || 'Не удалось сохранить');
   if (result.previewUrl) setPreview(result.previewUrl);
   setPassword(''); setCode(''); await update(); await mutate(); if (url === '/api/profile') setEdited({}); setMessage(success);
  } catch (e) { setFailed(true); setMessage(e instanceof Error ? e.message : 'Ошибка соединения'); }
  finally { setBusy(false); }
 }
 return <AccountShell title="Личный кабинет">{error ? <Notice error>Не удалось загрузить профиль. Обновите страницу.</Notice> : !data ? <LoadingState /> : <>
  <div className="flex flex-wrap gap-3 items-center"><Badge>{({ ADMIN: 'Администратор', AUDITOR: 'Аудитор', TU: 'Территориальный управляющий' } as Record<string,string>)[data.role]}</Badge><span className="ui-muted text-sm">Логин: {data.login}</span></div>
  {message && <Notice error={failed}>{message}</Notice>}
  <section className="ui-panel p-5 sm:p-7 space-y-5"><h2 className="text-xl font-semibold">Личные данные</h2><p className="ui-muted text-sm">Имя и телефон можно изменить самостоятельно. Логин и права доступа назначает администратор.</p><form className="space-y-4" onSubmit={e => { e.preventDefault(); void action('/api/profile', 'PATCH', { name, phone, password }, 'Данные сохранены'); }}><div className="grid sm:grid-cols-2 gap-4"><Field label="Имя и фамилия"><input className="ui-field" required maxLength={200} value={name} onChange={e => setName(e.target.value)} /></Field><Field label="Телефон" hint="Изменение телефона требует текущего пароля"><input className="ui-field" type="tel" maxLength={32} value={phone} onChange={e => setPhone(e.target.value)} /></Field></div><Field label="Текущий пароль" hint="Для изменения телефона, подключения почты и отключения 2FA"><input className="ui-field" type="password" autoComplete="current-password" maxLength={128} value={password} onChange={e => setPassword(e.target.value)} /></Field><Button type="submit" loading={busy}>Сохранить данные</Button></form></section>
  <section className="ui-panel p-5 sm:p-7 space-y-4"><div className="flex flex-wrap gap-3 items-center justify-between"><h2 className="text-xl font-semibold">Электронная почта</h2><Badge tone={data.emailVerifiedAt ? 'success' : 'warning'}>{data.emailVerifiedAt ? 'Подтверждена' : 'Не подтверждена'}</Badge></div><p className="ui-muted text-sm">{data.email ? `Текущий адрес: ${data.email}. ` : ''}Новый адрес будет привязан после перехода по ссылке из письма. Отправка через Яндекс Почту.</p><form className="flex flex-col sm:flex-row gap-3 items-end" onSubmit={e => { e.preventDefault(); void action('/api/profile/email', 'POST', { email, password }, 'Письмо отправлено. Ссылка действует 15 минут.'); }}><div className="w-full sm:flex-1 min-w-0"><Field label="Адрес почты"><input className="ui-field" type="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} /></Field></div><Button type="submit" className="w-full sm:w-auto" disabled={!password} loading={busy}>Подтвердить почту</Button></form>{preview && <Notice><a className="underline break-all" href={preview}>Открыть тестовое письмо на этом компьютере</a></Notice>}</section>
  <section className="ui-panel p-5 sm:p-7 space-y-4"><div className="flex flex-wrap gap-3 items-center justify-between"><h2 className="text-xl font-semibold">Двухфакторная авторизация</h2><Badge tone={data.totpEnabled ? 'success' : 'neutral'}>{data.totpEnabled ? 'Включена' : 'Выключена'}</Badge></div><p className="ui-muted text-sm">Вы выбираете, использовать ли дополнительный код при входе. После подключения код потребуется при каждом новом входе.</p><Link className="ui-button ui-button-secondary" href="/setup-mfa">{data.totpEnabled ? 'Заменить аутентификатор' : 'Подключить 2FA'}</Link>{data.totpEnabled && <form className="space-y-3" onSubmit={e => { e.preventDefault(); void action('/api/mfa', 'POST', { action: 'disable', password, code }, 'Двухфакторная авторизация отключена. Остальные сеансы завершены.'); }}><Field label="Код текущего аутентификатора или резервный код"><input className="ui-field" autoComplete="one-time-code" maxLength={32} required value={code} onChange={e => setCode(e.target.value)} /></Field><Button type="submit" variant="danger" disabled={!password || !code} loading={busy}>Отключить 2FA</Button></form>}</section>
  <section className="ui-panel p-5 flex flex-wrap gap-4 justify-between items-center"><div><h2 className="font-semibold">Что нового в UPPETIT</h2><p className="ui-muted text-sm">Новые функции и изменения приложения</p></div><Link className="ui-button ui-button-secondary" href="/changes">Последние изменения</Link></section>
 </>}</AccountShell>;
}
