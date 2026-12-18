#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync, spawnSync } = require('node:child_process');

const RELEASE = '018f5a2b94300ce711da9e78057f5480cf2fe06f';
const MIGRATIONS = ['20261218090000_profile_optional_answers', '20261218100000_password_recovery'];

function repairSql(scripts) {
  return `
SET LOCAL search_path TO public;
SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = '60s';
SELECT set_config('uppetit.repair_database', :'repair_database', true);
SELECT set_config('uppetit.repair_role', :'app_role', true);
DO $repair$
BEGIN
  IF current_database() <> current_setting('uppetit.repair_database') THEN
    RAISE EXCEPTION 'Unexpected database';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RAISE EXCEPTION 'An administrative migration connection is required';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = current_setting('uppetit.repair_role') AND NOT rolsuper) THEN
    RAISE EXCEPTION 'Expected the existing restricted application role';
  END IF;
  IF (SELECT count(*) FROM public."_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL) <> 1
    OR NOT EXISTS (SELECT FROM public."_prisma_migrations"
      WHERE migration_name = '${MIGRATIONS[0]}' AND finished_at IS NULL AND rolled_back_at IS NULL
        AND applied_steps_count = 0 AND logs LIKE '%42501%') THEN
    RAISE EXCEPTION 'Migration history differs from the verified ownership failure';
  END IF;
  IF EXISTS (SELECT FROM public."_prisma_migrations" WHERE migration_name IN ('${MIGRATIONS.join("','")}') AND finished_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A target migration is already complete';
  END IF;
  IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public'
    AND (table_name, column_name) IN (('User','emailVerifiedAt'),('ChecklistItem','canSkip'),('Answer','isSkipped')))
    OR to_regclass('public."EmailVerification"') IS NOT NULL OR to_regclass('public."PasswordRecovery"') IS NOT NULL THEN
    RAISE EXCEPTION 'Target schema changes already exist; inspect before retrying';
  END IF;
END
$repair$;
${scripts.join('\n')}
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."EmailVerification", public."PasswordRecovery" TO :"app_role";
GRANT SELECT ("emailVerifiedAt"), INSERT ("emailVerifiedAt"), UPDATE ("emailVerifiedAt") ON public."User" TO :"app_role";
GRANT SELECT ("canSkip"), INSERT ("canSkip"), UPDATE ("canSkip") ON public."ChecklistItem" TO :"app_role";
GRANT SELECT ("isSkipped"), INSERT ("isSkipped"), UPDATE ("isSkipped") ON public."Answer" TO :"app_role";
`;
}

async function verifyAccess(Client) {
  const client = new Client();
  try {
    for (const [table, column] of [['User','emailVerifiedAt'], ['ChecklistItem','canSkip'], ['Answer','isSkipped'], ['EmailVerification','tokenHash'], ['PasswordRecovery','tokenHash']]) {
      await client.$queryRawUnsafe(`SELECT "${column}" FROM public."${table}" LIMIT 0`);
    }
  } finally { await client.$disconnect(); }
}

function resolveHistory(run) {
  for (const migration of MIGRATIONS) run(['migrate', 'resolve', '--applied', migration]);
  run(['migrate', 'status']);
}

async function main() {
  const appDir = '/var/www/uppetit-audit';
  const repoDir = '/var/www';
  if (process.platform !== 'linux' || process.getuid() !== 0 || fs.realpathSync(process.cwd()) !== appDir) throw Error('Run under root from /var/www/uppetit-audit');
  const backupDir = process.argv[2];
  if (!backupDir || !/^\/root\/uppetit-backups\/\d{8}T\d{6}Z-3\.4\.0-[A-Za-z0-9]+$/.test(backupDir)
      || fs.realpathSync(backupDir) !== backupDir) throw Error('Unexpected backup directory');
  if (fs.readFileSync(path.join(backupDir, 'build-ready'), 'utf8').trim() !== RELEASE
      || !fs.readFileSync('.next/BUILD_ID', 'utf8').trim()
      || !fs.existsSync(path.join(backupDir, 'next-before/BUILD_ID'))) throw Error('Expected the verified release build and old build backup');
  if (fs.existsSync(path.join(backupDir, 'migration-schema-applied'))) throw Error('Schema repair was already attempted; inspect the saved checkpoint');
  if (execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim() !== RELEASE) throw Error('Unexpected release commit');
  execFileSync('sha256sum', ['-c', path.join(backupDir, 'backups.sha256')], {stdio:'inherit'});
  const manifest = path.join(backupDir, 'env.sha256');
  if (fs.statSync(manifest).size) execFileSync('sha256sum', ['-c', manifest], {stdio:'inherit'});
  const scripts = MIGRATIONS.map(name => {
    const relative = `prisma/migrations/${name}/migration.sql`;
    const actual = fs.readFileSync(relative);
    const expected = execFileSync('git', ['-C', repoDir, 'show', `${RELEASE}:uppetit-audit/${relative}`]);
    if (!actual.equals(expected)) throw Error('Migration SQL differs from the release');
    return actual.toString('utf8');
  });
  const apps = JSON.parse(execFileSync('pm2', ['jlist'], {encoding:'utf8'}));
  const matching = apps.filter(item => item.name === 'uppetit');
  if (matching.length !== 1 || matching[0].pm2_env.pm_cwd !== appDir || matching[0].pm2_env.status !== 'stopped') throw Error('Expected one stopped uppetit process');
  const env = {...matching[0].pm2_env.env, ...matching[0].pm2_env};
  delete process.env.DATABASE_URL;
  if (typeof env.DATABASE_URL === 'string') process.env.DATABASE_URL = env.DATABASE_URL;
  const projectRequire = createRequire(path.join(appDir, 'package.json'));
  projectRequire('@next/env').loadEnvConfig(appDir, false);
  let db;
  try { db = new URL(process.env.DATABASE_URL); } catch { throw Error('Invalid application database configuration'); }
  if (!['localhost','127.0.0.1'].includes(db.hostname) || db.pathname !== '/audit_db'
      || (db.port && db.port !== '5432') || (db.searchParams.get('schema') || 'public') !== 'public') throw Error('Unexpected application database target');
  const role = decodeURIComponent(db.username);
  if (!role) throw Error('Application database role is missing');
  const result = spawnSync('sudo', ['-u','postgres','psql','-X','-w','-v','ON_ERROR_STOP=1','-v',`app_role=${role}`,
    '-v','repair_database=audit_db','-1','-d','audit_db','-f','-'],
    {input:repairSql(scripts), stdio:['pipe','inherit','inherit']});
  if (result.error || result.status !== 0) throw Error('Schema transaction failed; migration history was not marked as applied');
  fs.writeFileSync(path.join(backupDir, 'migration-schema-applied'), RELEASE + '\n', {mode:0o600, flag:'wx'});
  await verifyAccess(projectRequire('@prisma/client').PrismaClient);
  resolveHistory(args => {
    const child = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', ...args], {stdio:'inherit'});
    if (child.error || child.status !== 0) throw Error('Schema is applied; migration history reconciliation needs follow-up');
  });
  fs.writeFileSync(path.join(backupDir, 'migration-repair-complete'), RELEASE + '\n', {mode:0o600, flag:'wx'});
  console.log('OK: release 3.4.0 migrations applied; application access verified. Ready to start uppetit.');
}

module.exports = {repairSql, verifyAccess, resolveHistory, MIGRATIONS};
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
