import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createApp } from '../src/server.mjs';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const tomorrow = () => {
  const date = new Date(`${today()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
};

async function startApp() {
  const directory = mkdtempSync(join(tmpdir(), 'walkin-delete-'));
  const app = createApp({
    databasePath: join(directory, 'leads.db'),
    adminPassword: 'group password',
    companyPasswords: { kampai: 'kampai password', basque: 'basque password', embassy: 'embassy password' },
    superAdmin: { username: 'owner', password: 'super password' },
    sessionSecret: 'test-session-secret-that-is-long-enough',
    secureCookies: false,
  });
  const server = createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const signIn = async (username, password) => {
    const response = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(response.status, 204);
    return response.headers.get('set-cookie').split(';', 1)[0];
  };
  const send = (path, body, cookie) => fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  return {
    baseUrl,
    signIn,
    send,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test('a reservation can be removed by the super admin and put back', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const created = await (await app.send('/api/reservations', {
    venue: 'basque', name: 'Removed Guest', mobile: '9812345670', pax: 2, date: tomorrow(), time: '20:00', request_id: randomUUID(),
  })).json();
  const superCookie = await app.signIn('owner', 'super password');

  const before = await (await fetch(`${app.baseUrl}/api/admin/reservations`, { headers: { cookie: superCookie } })).json();
  assert.equal(before.canDelete, true);
  assert.ok(before.reservations.some((booking) => booking.id === created.reservation.id));
  assert.deepEqual(before.deleted, []);

  const removed = await app.send('/api/admin/reservations/delete', { id: created.reservation.id, reason: 'Duplicate request' }, superCookie);
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).reservation.deleted_by, 'super');

  const afterDelete = await (await fetch(`${app.baseUrl}/api/admin/reservations`, { headers: { cookie: superCookie } })).json();
  assert.equal(afterDelete.reservations.some((booking) => booking.id === created.reservation.id), false);
  assert.equal(afterDelete.deleted.length, 1);
  assert.equal(afterDelete.deleted[0].delete_reason, 'Duplicate request');
  // A removed booking cannot be acted on until it is restored.
  const blocked = await app.send('/api/admin/reservations/action', { id: created.reservation.id, version: 1, status: 'confirmed', capacity_checked: true }, superCookie);
  assert.equal(blocked.status, 409);

  const restored = await app.send('/api/admin/reservations/restore', { id: created.reservation.id }, superCookie);
  assert.equal(restored.status, 200);
  const afterRestore = await (await fetch(`${app.baseUrl}/api/admin/reservations`, { headers: { cookie: superCookie } })).json();
  assert.ok(afterRestore.reservations.some((booking) => booking.id === created.reservation.id));
  assert.deepEqual(afterRestore.deleted, []);
});

test('a loyalty customer can be removed by the super admin and put back', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const superCookie = await app.signIn('owner', 'super password');
  await app.send('/api/admin/loyalty/guest', { name: 'Removed Regular', mobile: '9812345671', outlet: 'Kampai' }, superCookie);

  const list = async () => (await fetch(`${app.baseUrl}/api/admin/loyalty`, { headers: { cookie: superCookie } })).json();
  const before = await list();
  assert.equal(before.canDelete, true);
  assert.ok(before.guests.some((guest) => guest.mobile === '9812345671'));

  const removed = await app.send('/api/admin/loyalty/guest/delete', { mobile: '9812345671', reason: 'Asked to be forgotten' }, superCookie);
  assert.equal(removed.status, 200);
  const afterDelete = await list();
  assert.equal(afterDelete.guests.some((guest) => guest.mobile === '9812345671'), false);
  assert.equal(afterDelete.deletedGuests.length, 1);
  assert.equal(afterDelete.deletedGuests[0].delete_reason, 'Asked to be forgotten');
  const detail = await fetch(`${app.baseUrl}/api/admin/loyalty/guest?mobile=9812345671`, { headers: { cookie: superCookie } });
  assert.equal(detail.status, 404);

  const restored = await app.send('/api/admin/loyalty/guest/restore', { mobile: '9812345671' }, superCookie);
  assert.equal(restored.status, 200);
  const afterRestore = await list();
  assert.ok(afterRestore.guests.some((guest) => guest.mobile === '9812345671'));
  assert.deepEqual(afterRestore.deletedGuests, []);

  // A real enrolment after a removal brings the guest back rather than leaving them hidden.
  await app.send('/api/admin/loyalty/guest/delete', { mobile: '9812345671' }, superCookie);
  await app.send('/api/admin/loyalty/guest', { name: 'Removed Regular', mobile: '9812345671', outlet: 'Kampai' }, superCookie);
  assert.ok((await list()).guests.some((guest) => guest.mobile === '9812345671'));
});

test('the group login cannot remove a reservation or a loyalty customer', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const groupCookie = await app.signIn('avantika', 'group password');
  const created = await (await app.send('/api/reservations', {
    venue: 'kampai', name: 'Protected Guest', mobile: '9812345672', pax: 2, date: tomorrow(), time: '21:00', request_id: randomUUID(),
  })).json();

  const booking = await app.send('/api/admin/reservations/delete', { id: created.reservation.id }, groupCookie);
  assert.equal(booking.status, 403);
  const guest = await app.send('/api/admin/loyalty/guest/delete', { mobile: '9812345672' }, groupCookie);
  assert.equal(guest.status, 403);

  const list = await (await fetch(`${app.baseUrl}/api/admin/reservations`, { headers: { cookie: groupCookie } })).json();
  assert.equal(list.canDelete, false);
  assert.deepEqual(list.deleted, []);
});
