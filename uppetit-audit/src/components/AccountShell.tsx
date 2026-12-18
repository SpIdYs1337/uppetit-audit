'use client';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { Brand } from './Brand';
import { ThemeToggle } from './ThemeToggle';
import { APP_VERSION } from '@/lib/version';

export function AccountShell({ title, children }: { title: string; children: React.ReactNode }) {
 const { data: session } = useSession();
 return <div className="min-h-dvh bg-dotted text-[var(--foreground)]"><header className="border-b border-[var(--border)] bg-[var(--surface)]"><div className="mx-auto max-w-5xl flex flex-wrap items-center justify-between gap-3 p-4"><Brand /><nav aria-label="Личный кабинет" className="flex flex-wrap items-center gap-2 text-sm"><Link className="ui-button ui-button-ghost" href={session?.user.role === 'ADMIN' ? '/admin' : '/audit'}>В приложение</Link><Link className="ui-button ui-button-ghost" href="/profile">Мой профиль</Link><Link className="ui-button ui-button-ghost" href="/changes">Что нового</Link><ThemeToggle /></nav></div></header><main className="max-w-5xl mx-auto p-4 sm:p-8 space-y-6"><h1 className="text-3xl font-semibold">{title}</h1>{children}</main><footer className="max-w-5xl mx-auto p-6 text-sm ui-muted flex flex-wrap gap-4 justify-between"><span>UPPETIT · {APP_VERSION}</span><a className="underline" href="mailto:sos@uppetit.ru">Обратная связь: sos@uppetit.ru</a></footer></div>;
}
