import { AccountShell } from '@/components/AccountShell';
import { releases } from '@/lib/changes';
export default function ChangesPage() {
 return <AccountShell title="Последние изменения"><p className="ui-muted">История новых возможностей приложения UPPETIT.</p>{releases.map(release => <article key={release.version} className="ui-panel p-5 sm:p-7 space-y-4"><p className="text-sm font-semibold text-[var(--brand)]">Версия {release.version}</p><h2 className="text-xl font-semibold">{release.title}</h2><ul className="list-disc pl-5 space-y-2">{release.changes.map(change => <li key={change}>{change}</li>)}</ul></article>)}</AccountShell>;
}
