#!/usr/bin/env bash
# Run a pinned copy of this script as root, passing the full release commit SHA.
# An optional second argument resumes a verified backup before activation.
set -Eeuo pipefail
umask 077

REPO_DIR=/var/www
APP_DIR=/var/www/uppetit-audit
OLD_COMMIT=667fedd5d1695040ff8154c6b24085ed025c1f63
TARGET_COMMIT=${1:?Pass the full release commit SHA}
RESUME_BACKUP_DIR=${2:-}
[[ "$TARGET_COMMIT" =~ ^[0-9a-f]{40}$ ]]
test "$(id -u)" = 0
test ! -e /run/uppetit-maintenance
cd "$REPO_DIR"
test "$(git branch --show-current)" = main
test "$(git rev-parse HEAD)" = "$OLD_COMMIT"
test -z "$(git diff --cached --name-only)"
test -z "$(git diff --name-only -- . ':(exclude)uppetit-audit/public/sw.js')"
git cat-file -e "$TARGET_COMMIT^{commit}"
git merge-base --is-ancestor "$OLD_COMMIT" "$TARGET_COMMIT"
test -z "$(git diff --name-only "$OLD_COMMIT" "$TARGET_COMMIT" -- uppetit-audit/prisma uppetit-audit/package.json uppetit-audit/package-lock.json)"
test -d "$APP_DIR/node_modules"
test -f "$APP_DIR/.next/BUILD_ID"
test -z "$(ss -H -ltn 'sport = :3001')"
nginx -t
df -h "$APP_DIR" /root

mkdir -p /root/uppetit-backups
if [ -n "$RESUME_BACKUP_DIR" ]; then
  [[ "$RESUME_BACKUP_DIR" =~ ^/root/uppetit-backups/[0-9]{8}T[0-9]{6}Z-3\.3\.5-[[:alnum:]]{6}$ ]]
  BACKUP_DIR=$(realpath -e -- "$RESUME_BACKUP_DIR")
  test "$BACKUP_DIR" = "$RESUME_BACKUP_DIR"
  test -d "$BACKUP_DIR/staging/uppetit-audit"
  test -d "$BACKUP_DIR/environment"
  test ! -e "$BACKUP_DIR/next-before"
  test ! -e "$BACKUP_DIR/next-failed"
  test -s "$BACKUP_DIR/env-before.sha256"
  test -s "$BACKUP_DIR/backups.sha256"
  sha256sum -c "$BACKUP_DIR/env-before.sha256"
  sha256sum -c "$BACKUP_DIR/backups.sha256"
  echo "Resuming prepared release in $BACKUP_DIR"
else
  BACKUP_DIR=$(mktemp -d /root/uppetit-backups/"$(date -u +%Y%m%dT%H%M%SZ)"-3.3.5-XXXXXX)
fi
STAGE_DIR="$BACKUP_DIR/staging/uppetit-audit"
mkdir -p "$BACKUP_DIR/environment" "$BACKUP_DIR/staging"
pm2 jlist > "$BACKUP_DIR/pm2-preflight.json"
node - "$BACKUP_DIR/pm2-preflight.json" <<'NODE'
const fs = require('node:fs');
const app = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).find(p => p.name === 'uppetit');
if (app?.pm2_env?.status !== 'online' || app.pm2_env.pm_cwd !== '/var/www/uppetit-audit') {
  throw Error('Expected PM2 uppetit online in /var/www/uppetit-audit');
}
NODE
if [ -z "$RESUME_BACKUP_DIR" ]; then
  cp -p -- "$BACKUP_DIR/pm2-preflight.json" "$BACKUP_DIR/pm2-before.json"
  for file in "$APP_DIR"/.env*; do
    [ -f "$file" ] || continue
    cp -p -- "$file" "$BACKUP_DIR/environment/"
    sha256sum "$file" >> "$BACKUP_DIR/env-before.sha256"
  done
  test -s "$BACKUP_DIR/env-before.sha256"
  git diff > "$BACKUP_DIR/server-before.patch"
  tar --exclude=uppetit-audit/node_modules --exclude=uppetit-audit/.next/cache \
    -czf "$BACKUP_DIR/app-before.tar.gz" -C "$REPO_DIR" uppetit-audit
  tar -tzf "$BACKUP_DIR/app-before.tar.gz" > "$BACKUP_DIR/app-before-files.txt"
  sha256sum "$BACKUP_DIR/app-before.tar.gz" > "$BACKUP_DIR/backups.sha256"
fi

# A resumed build on the 2 GiB VPS needs paging space alongside the live app.
if [ -n "$RESUME_BACKUP_DIR" ] && [ "$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo)" -eq 0 ]; then
  BUILD_SWAP=/root/uppetit-build.swap
  if [ -e "$BUILD_SWAP" ]; then
    echo "Inactive swap file already exists: $BUILD_SWAP. Stopping without overwriting it."
    exit 1
  fi
  AVAILABLE_KB=$(df -Pk /root | awk 'NR==2 {print $4}')
  if [ "$AVAILABLE_KB" -lt 2097152 ]; then
    echo 'At least 2 GiB free disk space is required for 1 GiB swap and the resumed build.'
    exit 1
  fi
  dd if=/dev/zero of="$BUILD_SWAP" bs=1M count=1024 status=progress conv=excl
  chmod 600 "$BUILD_SWAP"
  mkswap "$BUILD_SWAP"
  swapon "$BUILD_SWAP"
  free -h
fi

git archive "$TARGET_COMMIT" uppetit-audit | tar -x -C "$BACKUP_DIR/staging"
if [ -L "$STAGE_DIR/node_modules" ]; then
  test "$(readlink -f "$STAGE_DIR/node_modules")" = "$(readlink -f "$APP_DIR/node_modules")"
else
  test ! -e "$STAGE_DIR/node_modules"
  ln -s "$APP_DIR/node_modules" "$STAGE_DIR/node_modules"
fi
for file in "$BACKUP_DIR/environment"/.env*; do
  [ -f "$file" ] || continue
  cp -p -- "$file" "$STAGE_DIR/"
done
test "$(stat -c %d "$APP_DIR")" = "$(stat -c %d "$STAGE_DIR")"
cd "$STAGE_DIR"
node <<'NODE'
const fs = require('node:fs');
if (!/APP_VERSION\s*=\s*["']3\.3\.5["']/.test(fs.readFileSync('src/lib/version.ts', 'utf8'))) {
  throw Error('Expected release 3.3.5');
}
NODE
npm run typecheck
node --test tests/security.test.cjs tests/redesign.test.cjs
if ! NODE_ENV=production NODE_OPTIONS=--max-old-space-size=1024 npm run build 2>&1 | tee "$BACKUP_DIR/build-first.log"; then
  if grep -Fq 'SecurityFatalError' "$BACKUP_DIR/build-first.log" \
    && grep -Fq 'Retry the same command' "$BACKUP_DIR/build-first.log"; then
    echo 'Next.js reported a security upgrade reminder. Retrying this build once; dependencies remain unchanged.'
    NODE_ENV=production NODE_OPTIONS=--max-old-space-size=1024 npm run build 2>&1 | tee "$BACKUP_DIR/build-retry.log"
  else
    echo "Build failed; the current application is still running. Log: $BACKUP_DIR/build-first.log"
    exit 1
  fi
fi
npm run test:pwa
sha256sum -c "$BACKUP_DIR/env-before.sha256"

CANDIDATE_PID=
cleanup() {
  if [ -n "$CANDIDATE_PID" ]; then
    kill "$CANDIDATE_PID" 2>/dev/null || true
    wait "$CANDIDATE_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT
ready() {
  local port=$1
  for attempt in {1..20}; do
    if curl --fail --silent --connect-timeout 2 --max-time 5 --output /dev/null \
      -H 'Host: audituppetit.ru' "http://127.0.0.1:$port/"; then
      return 0
    fi
    sleep 2
  done
  return 1
}
NODE_ENV=production node node_modules/next/dist/bin/next start --hostname 127.0.0.1 \
  --port 3001 > "$BACKUP_DIR/candidate.log" 2>&1 &
CANDIDATE_PID=$!
ready 3001
test "$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' \
  -H 'Host: audituppetit.ru' http://127.0.0.1:3001/api/dashboard)" = 401
cleanup
CANDIDATE_PID=
sha256sum -c "$BACKUP_DIR/backups.sha256"

cd "$REPO_DIR"
test "$(git rev-parse HEAD)" = "$OLD_COMMIT"
test -z "$(git diff --cached --name-only)"
test -z "$(git diff --name-only -- . ':(exclude)uppetit-audit/public/sw.js')"
cp -an "$APP_DIR/.next/static/." "$STAGE_DIR/.next/static/"
git merge --ff-only "$TARGET_COMMIT"

rollback() {
  local result=$1
  trap - ERR
  set +e
  echo 'Switch failed; restoring release 3.3.4.'
  if ! pm2 stop uppetit --watch; then
    echo "Cannot stop PM2 for rollback. Backup: $BACKUP_DIR"
    exit "$result"
  fi
  local restored=1
  if [ -d "$BACKUP_DIR/next-before" ]; then
    if [ -d "$APP_DIR/.next" ]; then
      mv "$APP_DIR/.next" "$BACKUP_DIR/next-failed" || restored=0
    fi
    mv "$BACKUP_DIR/next-before" "$APP_DIR/.next" || restored=0
  fi
  cd "$REPO_DIR" || restored=0
  git switch --detach "$OLD_COMMIT" || restored=0
  tar -xzf "$BACKUP_DIR/app-before.tar.gz" -C "$REPO_DIR" uppetit-audit/public || restored=0
  if [ "$restored" != 1 ]; then
    echo "Rollback needs attention. Backup: $BACKUP_DIR"
    exit "$result"
  fi
  cd "$APP_DIR" || exit "$result"
  if pm2 restart uppetit && ready 3000; then
    pm2 save
    echo 'Release 3.3.4 restored; Git is detached. Send the command output.'
  else
    echo "Rollback health check failed. Backup: $BACKUP_DIR"
  fi
  exit "$result"
}
trap 'rollback $?' ERR
cd "$APP_DIR"
pm2 stop uppetit --watch
test -z "$(ss -H -ltn 'sport = :3000')"
mv "$APP_DIR/.next" "$BACKUP_DIR/next-before"
mv "$STAGE_DIR/.next" "$APP_DIR/.next"
cp -a "$STAGE_DIR/public/." "$APP_DIR/public/"
pm2 restart uppetit
ready 3000
curl --fail --silent --show-error --max-time 15 --output /dev/null \
  --resolve audituppetit.ru:443:127.0.0.1 https://audituppetit.ru/
test "$(curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' \
  --resolve audituppetit.ru:443:127.0.0.1 https://audituppetit.ru/api/dashboard)" = 401
sha256sum -c "$BACKUP_DIR/env-before.sha256"
curl --fail --silent --show-error --max-time 15 --output /dev/null \
  --write-out 'Public HTTPS: %{http_code}\n' https://audituppetit.ru/
pm2 save
trap - ERR
printf 'OK: release 3.3.5 is running. Commit: %s\nBackup: %s\n' "$TARGET_COMMIT" "$BACKUP_DIR"
