# Настройка почты и выкладка UPPETIT Audit 3.4.0

Рабочий сервер: Ubuntu, `/var/www/uppetit-audit`, Git в `/var/www`, Nginx и PM2 `uppetit`. Все серверные блоки выполняются отдельно в SSH под root. Используйте полный SHA опубликованного релиза 3.4.0, полученный в чате. Публикация этого коммита в GitHub сама по себе не запускает миграции.

## 1. Настроить ящик отправителя

Этот шаг можно отложить: релиз работает без SMTP. При отсутствии почтовых параметров подтверждение адреса и восстановление пароля возвращают сообщение о недоступности почты; вход, профиль, TOTP и проверки работают отдельно. Режим `preview` на production не включайте.

Войдите в действующий служебный ящик Яндекс 360, например `sos@uppetit.ru`. В настройках почты, в разделе почтовых программ, разрешите подключение с помощью паролей приложений. В Яндекс ID откройте «Безопасность» → «Пароли приложений», выберите «Почта» и создайте отдельный пароль с названием `UPPETIT Audit SMTP`. Сохраните его. Параметры Яндекса: `smtp.yandex.ru`, порт 465, TLS, полный адрес ящика и пароль приложения. [Документация SMTP](https://yandex.ru/support/yandex-360/business/mail/ru/mail-clients/others) и [пароли приложений](https://yandex.ru/support/id/ru/authorization/app-passwords).

В SSH получите утилиту из проверенного коммита. Вместо `RELEASE_SHA` подставьте полный SHA релиза из чата:

```bash
cd /var/www
git fetch origin main
git show RELEASE_SHA:uppetit-audit/ops/configure-yandex-mail.py > /root/uppetit-configure-mail.py
python3 /root/uppetit-configure-mail.py
```

Введите адрес отправителя, скрытый пароль приложения и адрес, на котором сможете прочитать тестовое письмо. Если SMTP принял сообщение, проверьте получение и ответьте `y` на предложение сохранить конфигурацию. При ошибке SMTP утилита не записывает новые настройки. Приложение использует тот же ящик для подтверждения адреса, восстановления и уведомлений о смене пароля. Реальная доставка подтверждается получением письма.

## 2. Сверить состояние сервера

```bash
cd /var/www
git rev-parse HEAD
git branch --show-current
git status --short
cd /var/www/uppetit-audit
node -v
npm -v
pm2 list
nginx -t
free -h
swapon --show
df -h /var/www /root
du -sh .next node_modules public
```

Перешлите вывод для выбора способа выкладки. На прежней конфигурации сервера было 2 ГБ RAM; при сборке уже срабатывал OOM-killer. Если swap выключен, сначала оценим место и при необходимости подключим существующий swap-файл. Существующие архивы, дампы и каталоги не удаляются без отдельной проверки. Для обновления можно использовать короткое окно обслуживания и переустановку зависимостей на месте, чтобы избежать второй полной копии `node_modules` на диске.

Проверка фактических настроек базы и адреса авторизации без вывода секретов:

```bash
cd /var/www/uppetit-audit
NODE_ENV=production node <<'NODE'
require('@next/env').loadEnvConfig(process.cwd(), false)
const db = new URL(process.env.DATABASE_URL)
const auth = new URL(process.env.AUTH_URL || process.env.NEXTAUTH_URL)
console.log({ databaseHost: db.hostname, database: db.pathname, authOrigin: auth.origin,
  smtpConfigured: ['SMTP_USER','SMTP_PASSWORD','SMTP_FROM'].every(key => !!process.env[key]),
  preview: process.env.MAIL_TRANSPORT === 'preview' })
NODE
```

Ожидаем `audit_db` на локальном PostgreSQL, адрес `https://audituppetit.ru`, `preview: false`. Для выкладки без почты ожидаем `smtpConfigured: false`. Если окружение процесса PM2 задаёт собственные `DATABASE_URL`, `AUTH_URL` или SMTP-ключи, сверяем их до миграции. Не присылайте содержимое `.env` или полный вывод `pm2 env`.

До остановки сайта выполните `prisma migrate status` с фактическим production-окружением приложения и сверьте владельцев таблиц `User`, `ChecklistItem`, `Answer` с ролью подключения. Для этого релиза ожидаются только две новые pending-миграции: `20261218090000_profile_optional_answers` и `20261218100000_password_recovery`. Pending-миграции тоже дают код возврата 1; отдельно проверьте отсутствие failed-миграций и ошибок подключения. Роль для изменения структуры должна иметь права владельца затрагиваемых таблиц; обычных SELECT/INSERT/UPDATE/DELETE для ALTER TABLE недостаточно.

## 3. Резервное копирование и подготовка

После сверки определим текущий и целевой SHA. В этой инструкции выбрано обновление на месте с остановкой PM2, поэтому согласуйте время с пользователями. До остановки сохраните окружение, исходную публичную папку, прежний коммит, рабочую сборку и резервную копию БД. Архивы должны храниться в `/root/uppetit-backups`, доступ только владельцу.

```bash
(
  set -euo pipefail
  umask 077
  cd /var/www
  TARGET_COMMIT=RELEASE_SHA
  OLD_COMMIT=$(git rev-parse HEAD)
  git cat-file -e "$TARGET_COMMIT^{commit}"
  git merge-base --is-ancestor "$OLD_COMMIT" "$TARGET_COMMIT"
  test "$(git branch --show-current)" = main
  test -z "$(git diff --cached --name-only)"
  test -z "$(git diff --name-only -- . ':(exclude)uppetit-audit/public/sw.js')"
  git diff --name-only "$OLD_COMMIT" "$TARGET_COMMIT" -- uppetit-audit/prisma
  mkdir -p /root/uppetit-backups
  BACKUP_DIR=$(mktemp -d /root/uppetit-backups/"$(date -u +%Y%m%dT%H%M%SZ)"-3.4.0-XXXXXX)
  mkdir "$BACKUP_DIR/environment"
  for name in .env .env.local .env.production .env.production.local; do
    file="/var/www/uppetit-audit/$name"
    [ -f "$file" ] || continue
    cp -p -- "$file" "$BACKUP_DIR/environment/"
    sha256sum "$file" >> "$BACKUP_DIR/env.sha256"
  done
  tar -czf "$BACKUP_DIR/public.tar.gz" -C /var/www/uppetit-audit public
  pm2 jlist > "$BACKUP_DIR/pm2-before.json"
  printf 'OLD_COMMIT=%q\nTARGET_COMMIT=%q\nBACKUP_DIR=%q\n' "$OLD_COMMIT" "$TARGET_COMMIT" "$BACKUP_DIR" > /root/uppetit-deploy-340.env
  echo "Подготовлено: $BACKUP_DIR"
)
```

После проверки конфигурации базы и свободного места остановите только приложение, затем сохраните БД и рабочую сборку. Блок предполагает, что база действительно называется `audit_db`.

```bash
(
  set -euo pipefail
  umask 077
  source /root/uppetit-deploy-340.env
  cd /var/www/uppetit-audit
  test -f .next/BUILD_ID
  test ! -e "$BACKUP_DIR/next-before"
  pm2 stop uppetit --watch
  sudo -u postgres pg_dump -Fc -d audit_db > "$BACKUP_DIR/database.dump"
  test -s "$BACKUP_DIR/database.dump"
  pg_restore --list "$BACKUP_DIR/database.dump" > "$BACKUP_DIR/database-contents.txt"
  pg_restore --file=/dev/null "$BACKUP_DIR/database.dump"
  sha256sum "$BACKUP_DIR/database.dump" "$BACKUP_DIR/public.tar.gz" > "$BACKUP_DIR/backups.sha256"
  mv .next "$BACKUP_DIR/next-before"
  echo 'Резервная копия готова'
)
```

## 4. Обновить код и собрать

```bash
(
  set -euo pipefail
  source /root/uppetit-deploy-340.env
  cd /var/www
  test "$(git rev-parse HEAD)" = "$OLD_COMMIT"
  test -f "$BACKUP_DIR/next-before/BUILD_ID"
  sha256sum -c "$BACKUP_DIR/backups.sha256"
  git restore -- uppetit-audit/public/sw.js
  git merge --ff-only "$TARGET_COMMIT"
  test "$(git rev-parse HEAD)" = "$TARGET_COMMIT"
  cd uppetit-audit
  sha256sum -c "$BACKUP_DIR/env.sha256"
  npm ci --include=dev
  npx --no-install prisma generate
  NODE_ENV=production node node_modules/next/dist/bin/next typegen
  npm run typecheck
  node --test tests/security.test.cjs tests/profile.test.cjs tests/password-recovery.test.cjs tests/redesign.test.cjs tests/frontend.test.cjs tests/dashboard.test.cjs
  NODE_ENV=production NODE_OPTIONS=--max-old-space-size=1024 npm run build
  npm run test:pwa
)
```

Если сборка сообщает `SecurityFatalError` с просьбой повторить команду, Next.js 16.4.0 показывает известное предупреждение об уязвимостях. Перед запуском production желательно обновить этот пакет отдельным проверенным релизом. Если процесс завершён OOM-killer, остановитесь, проверьте память и журнал ядра. Не пытайтесь запускать незавершённую `.next`.

## 5. Применить миграции и запустить

Миграции `20261218090000_profile_optional_answers` и `20261218100000_password_recovery` добавляют поля и таблицы. У ранее существующих ответов `isSkipped=false`, у пунктов `canSkip=false`, у ранее указанных адресов нет отметки подтверждения. Резервное копирование выполняем до миграции. Почту можно подключить позднее. Используйте production-окружение приложения для Prisma, чтобы оно получило ту же `DATABASE_URL`.

```bash
(
  set -euo pipefail
  source /root/uppetit-deploy-340.env
  cd /var/www/uppetit-audit
  test "$(git -C /var/www rev-parse HEAD)" = "$TARGET_COMMIT"
  test -f .next/BUILD_ID
  sha256sum -c "$BACKUP_DIR/env.sha256"
  NODE_ENV=production node <<'NODE'
require('@next/env').loadEnvConfig(process.cwd(), false)
const db = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(db.hostname) || db.pathname !== '/audit_db') throw Error('Unexpected database target')
require('node:child_process').execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {stdio:'inherit'})
require('node:child_process').execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'status'], {stdio:'inherit'})
NODE
  cp -an "$BACKUP_DIR/next-before/static/." .next/static/
  pm2 restart uppetit
  pm2 list
)
```

Проверьте `/`, `/forgot-password`, `/reset-password`, `/sw.js` (200) и `/api/profile` без входа (401). Проверка в Nginx должна показывать HTTP/2. Войдите существующей учётной записью, откройте `/api/version` и проверьте `3.4.0`. После успешной проверки сохраните `pm2 save`.

## 6. Проверить работу с реальной почтой

При выкладке без SMTP этот раздел откладываем до настройки и проверки реальной доставки.

Используйте тестового сотрудника и адрес, к которому есть доступ. Подтвердите почту из профиля реальным письмом. Затем завершите сеанс, откройте «Забыли пароль?», запросите ссылку, измените пароль и войдите с новым паролем. Убедитесь, что старый пароль не работает, повторная ссылка отклоняется и подключённая 2FA продолжает требоваться. Проверьте получение уведомления об изменении пароля. Откройте «Что нового» и пройдите тест с необязательным пунктом.

## 7. Восстановление при ошибке

Если проблема возникла до миграции, вернём старое приложение. Если после применения новых миграций, изменения схемы добавочные. Прежняя версия может работать с дополнительными полями и таблицами, но старый код не следует запускать поверх частично применённой миграции без проверки. Не восстанавливайте старый дамп поверх рабочей БД с новыми записями. В случае ошибки остановите процесс, сохраните вывод `pm2 logs uppetit --lines 40 --nostream`, статус миграции и путь к резервной копии. Для возврата исходников, `node_modules`, старой `.next` и `public` используем проверенный прежний SHA и сохранённый каталог. База остаётся сохранённой в `database.dump`.

После сверки состояния миграций и наличия резервных копий команда возврата выглядит так:

```bash
(
  set -euo pipefail
  source /root/uppetit-deploy-340.env
  test -f "$BACKUP_DIR/next-before/BUILD_ID"
  test ! -e "$BACKUP_DIR/next-failed"
  sha256sum -c "$BACKUP_DIR/backups.sha256"
  pm2 stop uppetit --watch
  cd /var/www
  test -z "$(git diff --cached --name-only)"
  test -z "$(git diff --name-only -- . ':(exclude)uppetit-audit/public/sw.js')"
  git restore -- uppetit-audit/public/sw.js
  git switch --detach "$OLD_COMMIT"
  cd uppetit-audit
  if [ -d .next ]; then mv .next "$BACKUP_DIR/next-failed"; fi
  npm ci --include=dev
  npx --no-install prisma generate
  tar -xzf "$BACKUP_DIR/public.tar.gz" -C /var/www/uppetit-audit public
  mv "$BACKUP_DIR/next-before" .next
  pm2 restart uppetit
  pm2 list
)
```

После возврата Git будет в detached HEAD. Следующую попытку выкладки подготовим с учётом этого состояния. Если ошибка произошла до первого перемещения `.next`, достаточно проверить, что прежняя сборка на месте, и возобновить процесс PM2.

## Восстановление после P3018 / 42501 на первом ALTER TABLE

Для проверенного случая на коммите `018f5a2b94300ce711da9e78057f5480cf2fe06f` предусмотрен `ops/repair-3.4.0-migrations.cjs`. Его можно применять, когда первая новая миграция завершилась с PostgreSQL 42501 и нулём выполненных шагов, предыдущие миграции завершены, а сайт остановлен и сборка/резервные копии уже готовы. Скрипт проверяет эти условия, неизменность SQL, целевую базу, конфигурацию и сохранённые копии до изменения схемы.

Получите файл через `git show FIX_COMMIT_SHA:uppetit-audit/ops/repair-3.4.0-migrations.cjs`, используя проверенный SHA исправления из чата, и сохраните его в `/root/uppetit-repair-340.cjs`. Обновлять исходники приложения или пересобирать `.next` для этой операции не требуется. Запуск из `/var/www/uppetit-audit`:

```bash
(
  set -euo pipefail
  umask 077
  source /root/uppetit-deploy-340.env
  NODE_ENV=production node /root/uppetit-repair-340.cjs "$BACKUP_DIR" \
    2>&1 | tee "$BACKUP_DIR/migration-repair.log"
)
```

Скрипт выполняет точный SQL двух новых миграций через локальное административное подключение `sudo -u postgres psql` в одной транзакции с `ON_ERROR_STOP`. Он выдаёт существующей роли приложения CRUD-доступ к двум новым таблицам и доступ к трём новым полям, проверяет чтение от роли приложения, затем выполняет `migrate resolve --applied` для обоих действительно выполненных SQL-файлов и `migrate status`. Владельцы существующих таблиц и атрибуты роли приложения сохраняются.

Файл `migration-schema-applied` в каталоге резервной копии отмечает успешное завершение SQL-транзакции; `migration-repair-complete` отмечает завершённую сверку истории. При ошибке после первого маркера сначала сверяем схему и историю: полный скрипт повторно не применяется. Если SQL-транзакция завершилась ошибкой, изменения схемы и выдача прав откатываются вместе.

Восстановление проверено на отдельной локальной PostgreSQL 16 с Prisma 6.19.3: воспроизведены P3018/42501 с ограниченной ролью; ошибка в конце транзакции откатывает новые таблицы и поля; после успешного применения роль читает новые объекты, существующие данные MFA и владельцы сохраняются, обе миграции отражаются в истории, статус базы актуален. Для последующих релизов подготовьте административное подключение для миграций до остановки сайта.
