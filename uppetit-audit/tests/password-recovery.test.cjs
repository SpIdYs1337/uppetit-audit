const test = require('node:test');
const assert = require('node:assert/strict');
const { NextResponse } = require('next/server');
const { loader } = require('./helpers/module-loader.cjs');

const rateLimit = { clientAddress: () => 'local', consumeRateLimit: async () => true };
function post(path, body) {
  return new Request(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body) });
}

test('recovery requests hide account existence and send only to a confirmed active mailbox', async () => {
  let deferred, queries = [], stored, sent;
  let users = [];
  const route = loader({
    'next/server': { NextResponse, after: callback => { deferred = callback; } },
    prisma: {
      user: { findMany: async query => { queries.push(query); return users; } },
      passwordRecovery: { upsert: async value => { stored = value; } },
    },
    '@/lib/rateLimit': rateLimit,
    '@/lib/mail': { appOrigin: () => 'https://audit.test', mailReady: () => true, sendPasswordRecovery: async (...args) => { sent = args; } },
  })('src/app/api/password-recovery/route.ts');

  const request = () => post('/api/password-recovery', { email: 'Owner@Example.com' });
  const unknown = await (await route.POST(request())).json();
  assert.equal(queries.length, 0, 'account lookup must run after the response');
  await deferred();
  assert.equal(stored, undefined);
  assert.equal(queries[0].where.email.equals, 'owner@example.com');
  assert.deepEqual(queries[0].where.emailVerifiedAt, { not: null });
  assert.equal(queries[0].where.isActive, true);
  assert.deepEqual(queries[0].where.passwordHash, { not: null });

  users = [{ id: 'owner', email: 'owner@example.com', emailVerifiedAt: new Date(), authVersion: 4 }];
  assert.deepEqual(await (await route.POST(request())).json(), unknown);
  await deferred();
  assert.equal(stored.create.userId, 'owner');
  assert.equal(stored.create.authVersion, 4);
  assert.equal(stored.create.emailVerifiedAt, users[0].emailVerifiedAt);
  const link = new URL(sent[1]);
  const token = new URLSearchParams(link.hash.slice(1)).get('token');
  assert.equal(link.pathname, '/reset-password');
  assert.equal(link.search, '');
  assert.equal(stored.create.tokenHash, loader()('src/lib/security.ts').hashToken(token));
  assert.equal(sent[0], users[0].email);
  assert.equal('token' in stored.create, false);
  assert.equal('token' in unknown, false);
  assert.ok(stored.create.expiresAt.getTime() <= Date.now() + 15 * 60_000);
});

test('reset consumes an unexpired token once, rechecks verified email and version, and revokes sessions without changing MFA', async () => {
  let pending = { userId: 'owner', email: 'owner@example.com', emailVerifiedAt: new Date(), authVersion: 4, tokenHash: 'hash', expiresAt: new Date(Date.now() + 60000) };
  const original = { ...pending };
  let changed = true, writes = [], revoked = 0, notifications = 0, deferred;
  const tx = {
    passwordRecovery: { deleteMany: async () => { if (!pending) return { count: 0 }; pending = null; return { count: 1 }; } },
    user: { updateMany: async args => { writes.push(args); return { count: Number(changed) }; } },
    authSession: { deleteMany: async ({ where }) => { assert.equal(where.userId, 'owner'); revoked++; } },
    emailVerification: { deleteMany: async () => {} },
  };
  const route = loader({
    'next/server': { NextResponse, after: callback => { deferred = callback; } },
    prisma: { passwordRecovery: { findUnique: async () => pending }, $transaction: async fn => fn(tx) },
    '@/lib/rateLimit': rateLimit,
    '@/lib/security': { hashToken: () => 'hash', hashPassword: async () => 'new-hash' },
    '@/lib/mail': { sendPasswordChanged: async email => { assert.equal(email, original.email); notifications++; } },
  })('src/app/api/password-recovery/confirm/route.ts');
  const request = (password = 'Valid!123') => post('/api/password-recovery/confirm', { token: 'x'.repeat(43), password });
  assert.equal((await route.POST(request('weak'))).status, 400);
  assert.equal(writes.length, 0);
  pending = { ...original, expiresAt: new Date(0) };
  assert.equal((await route.POST(request())).status, 400);
  assert.equal(writes.length, 0);
  pending = { ...original }; changed = false;
  assert.equal((await route.POST(request())).status, 400);
  assert.equal(revoked, 0);
  pending = { ...original }; changed = true;
  assert.equal((await route.POST(request())).status, 200);
  assert.equal(writes.at(-1).where.emailVerifiedAt, original.emailVerifiedAt);
  assert.equal(writes.at(-1).where.authVersion, 4);
  assert.equal(writes.at(-1).where.email, original.email);
  assert.deepEqual(writes.at(-1).data.authVersion, { increment: 1 });
  assert.equal('totpEnabled' in writes.at(-1).data, false);
  assert.equal(revoked, 1);
  await deferred();
  assert.equal(notifications, 1);
  assert.equal((await route.POST(request())).status, 400);
  assert.equal(revoked, 1);
});
