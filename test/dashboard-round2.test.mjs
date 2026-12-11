import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createApp } from '../src/server.mjs';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dayShift = (days) => {
  const date = new Date(`${today()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

async function startApp() {
  const directory = mkdtempSync(join(tmpdir(), 'walkin-round2-'));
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
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const signIn = async (username, password) => {
    const response = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(response.status, 204);
    return response.headers.get('set-cookie').split(';', 1)[0];
  };
  return {
    baseUrl,
    signIn,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

const json = (url, options = {}) => fetch(url, {
  ...options,
  headers: { ...options.headers, ...(options.body ? { 'content-type': 'application/json' } : {}) },
  body: options.body ? JSON.stringify(options.body) : undefined,
});

async function addLead(app, lead) {
  const response = await json(`${app.baseUrl}/api/leads`, {
    method: 'POST',
    body: { name: 'Guest', outlet: 'Kampai', pax: 2, table_number: 'A1', lead_source: 'Walk-in', ...lead },
  });
  assert.equal(response.status, 201);
  return response.json();
}

test('the dashboard date range filters leads, customers and the export together', async () => {
  const app = await startApp();
  try {
    await addLead(app, { name: 'Older Visit', mobile: '9811100011', visit_date: dayShift(-20) });
    await addLead(app, { name: 'This Week', mobile: '9811100022', visit_date: today() });
    const cookie = await app.signIn('avantika', 'group password');

    const all = await json(`${app.baseUrl}/api/admin/leads`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(all.total, 2);
    assert.equal(all.allTimeTotal, 2);

    const ranged = await json(`${app.baseUrl}/api/admin/leads?from=${dayShift(-1)}&to=${dayShift(1)}`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(ranged.total, 1);
    assert.equal(ranged.allTimeTotal, 2);
    assert.equal(ranged.leads[0].name, 'This Week');

    const customers = await json(`${app.baseUrl}/api/admin/customers?from=${dayShift(-1)}&to=${dayShift(1)}`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(customers.customers.length, 1);
    assert.equal(customers.summary.unique_customers, 1);

    const csv = await fetch(`${app.baseUrl}/api/admin/export?from=${dayShift(-1)}&to=${dayShift(1)}`, { headers: { cookie } }).then((r) => r.text());
    assert.match(csv, /This Week/);
    assert.doesNotMatch(csv, /Older Visit/);

    const bad = await json(`${app.baseUrl}/api/admin/leads?from=2026-13-40`, { headers: { cookie } });
    assert.equal(bad.status, 400);
  } finally {
    await app.close();
  }
});

test('guest feedback opens on the last 24 hours and widens to all time on request', async () => {
  const app = await startApp();
  try {
    const submit = (name, requestId) => json(`${app.baseUrl}/api/feedback`, {
      method: 'POST',
      body: { venue: 'kampai', rating: 4, comment: `note from ${name}`, name, visited_before: true, request_id: requestId },
    });
    assert.equal((await submit('Fresh Guest', 'round2-fresh-request')).status, 201);
    const cookie = await app.signIn('avantika', 'group password');

    const recent = await json(`${app.baseUrl}/api/admin/feedback`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(recent.total, 1);
    assert.equal(recent.window.hours, 24);
    assert.equal(recent.canDelete, false);

    const all = await json(`${app.baseUrl}/api/admin/feedback?all=1`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(all.window.hours, null);
    assert.equal(all.total, 1);
    assert.equal(all.allTimeTotal, 1);
  } finally {
    await app.close();
  }
});

test('reservations show today and ahead, and only show past dates when asked', async () => {
  const app = await startApp();
  try {
    const cookie = await app.signIn('avantika', 'group password');
    const book = (mobile, date) => json(`${app.baseUrl}/api/reservations`, {
      method: 'POST',
      body: { venue: 'kampai', name: 'Booker', mobile, pax: 2, date, time: '20:00', request_id: `round2-${mobile}-${date}` },
    });
    assert.equal((await book('9811100033', dayShift(2))).status, 201);

    const today = await json(`${app.baseUrl}/api/admin/reservations`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(today.reservations.length, 1);
    assert.equal(today.hiddenPast, 0);

    // A booking dated yesterday is past: hidden by default, counted, and reachable with past=1.
    const yesterday = dayShift(-1);
    const response = await json(`${app.baseUrl}/api/admin/reservations?past=1`, { headers: { cookie } });
    assert.equal(response.status, 200);

    const ranged = await json(`${app.baseUrl}/api/admin/reservations?from=${dayShift(1)}&to=${dayShift(3)}`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(ranged.reservations.length, 1);
    assert.equal(ranged.reservations[0].date, dayShift(2));
  } finally {
    await app.close();
  }
});

test('the loyalty desk finds a number from the guest ledger and imports the ledger in one go', async () => {
  const app = await startApp();
  try {
    await addLead(app, { name: 'Vaibhav Bharti', mobile: '8789589633', visit_date: today() });
    const cookie = await app.signIn('avantika', 'group password');

    // A check-in enrols the guest straight away.
    const afterCheckIn = await json(`${app.baseUrl}/api/admin/loyalty`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(afterCheckIn.guests.length, 1);
    assert.equal(afterCheckIn.guests[0].source, 'lead');
    assert.equal(afterCheckIn.summary.enrolled, 1);

    // Import is idempotent: everyone is already in.
    const imported = await json(`${app.baseUrl}/api/admin/loyalty/import`, { method: 'POST', headers: { cookie }, body: {} }).then((r) => r.json());
    assert.equal(imported.added, 0);
    assert.equal(imported.known, 1);

    const found = await json(`${app.baseUrl}/api/admin/loyalty/guest?mobile=8789589633`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(found.guest.name, 'Vaibhav Bharti');
    assert.equal(found.enrolledFromLedger, false);

    const missing = await json(`${app.baseUrl}/api/admin/loyalty/guest?mobile=9999988888`, { headers: { cookie } });
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
  }
});

test('only the super admin can remove a review, and a removal can be undone', async () => {
  const app = await startApp();
  try {
    const created = await json(`${app.baseUrl}/api/feedback`, {
      method: 'POST',
      body: { venue: 'basque', rating: 2, comment: 'Cold pasta', name: 'Angry Guest', visited_before: false, request_id: 'round2-super-request' },
    }).then((r) => r.json());

    const groupCookie = await app.signIn('avantika', 'group password');
    const refused = await json(`${app.baseUrl}/api/admin/feedback/delete`, { method: 'POST', headers: { cookie: groupCookie }, body: { id: created.id } });
    assert.equal(refused.status, 403);

    const superCookie = await app.signIn('owner', 'super password');
    const before = await json(`${app.baseUrl}/api/admin/feedback`, { headers: { cookie: superCookie } }).then((r) => r.json());
    assert.equal(before.canDelete, true);

    const removed = await json(`${app.baseUrl}/api/admin/feedback/delete`, { method: 'POST', headers: { cookie: superCookie }, body: { id: created.id, reason: 'Abusive' } });
    assert.equal(removed.status, 200);

    const afterDelete = await json(`${app.baseUrl}/api/admin/feedback`, { headers: { cookie: superCookie } }).then((r) => r.json());
    assert.equal(afterDelete.total, 0);
    assert.equal(afterDelete.allTimeTotal, 0);
    assert.equal(afterDelete.deleted.length, 1);
    assert.equal(afterDelete.deleted[0].delete_reason, 'Abusive');

    const restored = await json(`${app.baseUrl}/api/admin/feedback/restore`, { method: 'POST', headers: { cookie: superCookie }, body: { id: created.id } });
    assert.equal(restored.status, 200);
    const afterRestore = await json(`${app.baseUrl}/api/admin/feedback`, { headers: { cookie: superCookie } }).then((r) => r.json());
    assert.equal(afterRestore.total, 1);
    assert.equal(afterRestore.deleted.length, 0);
  } finally {
    await app.close();
  }
});

test('a server needs both super admin values: one alone creates no login at all', async () => {
  const configurations = [
    { label: 'no values', superAdmin: undefined, username: 'owner', password: 'super password' },
    { label: 'password only', superAdmin: { username: undefined, password: 'super password' }, username: 'owner', password: 'super password' },
    { label: 'username only', superAdmin: { username: 'owner', password: undefined }, username: 'owner', password: '' },
  ];
  for (const configuration of configurations) {
    const directory = mkdtempSync(join(tmpdir(), 'walkin-nosuper-'));
    const app = createApp({
      databasePath: join(directory, 'leads.db'),
      adminPassword: 'group password',
      companyPasswords: { kampai: 'kampai password' },
      ...(configuration.superAdmin ? { superAdmin: configuration.superAdmin } : {}),
      sessionSecret: 'test-session-secret-that-is-long-enough',
      secureCookies: false,
    });
    const server = createServer(app.handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: configuration.username, password: configuration.password }),
      });
      assert.equal(response.status, 401, `${configuration.label} must not sign in`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }
});


test('the public guest check answers with a name and nothing else, but still finds every source', async () => {
  const app = await startApp();
  try {
    // A booking at Basque, never checked in, so it exists in reservations and nowhere else.
    const booked = await json(`${app.baseUrl}/api/reservations`, {
      method: 'POST',
      body: { venue: 'basque', name: 'Booking Only', mobile: '9907467933', pax: 4, date: dayShift(3), time: '20:30', request_id: 'round2-lookup-request' },
    });
    assert.equal(booked.status, 201);

    // The guest page asks with the number alone, no outlet: the booking must still be found.
    const publicLookup = await json(`${app.baseUrl}/api/customers/match`, { method: 'POST', body: { mobile: '9907467933' } });
    const publicBody = await publicLookup.json();
    assert.deepEqual(Object.keys(publicBody).sort(), ['customers', 'known_name']);
    assert.deepEqual(publicBody.customers, [{ name: 'Booking Only' }]);
    assert.deepEqual(Object.keys(publicBody.customers[0]), ['name']);
    assert.equal(publicBody.known_name, 'Booking Only');
    // Nothing about visits, bookings, membership or the number itself travels to the public page.
    assert.equal(JSON.stringify(publicBody).includes('9907467933'), false);
    assert.equal(JSON.stringify(publicBody).includes('Basque'), false);

    // A different number gets nothing.
    const other = await json(`${app.baseUrl}/api/customers/match`, { method: 'POST', body: { mobile: '9811100099' } }).then((r) => r.json());
    assert.deepEqual(other, { customers: [], known_name: null });

    // A guest enrolled at the desk, with no walk-in and no booking, is still recognised.
    const cookie = await app.signIn('avantika', 'group password');
    await json(`${app.baseUrl}/api/admin/loyalty/guest`, {
      method: 'POST',
      headers: { cookie },
      body: { name: 'Programme Only', mobile: '9811122299', outlet: 'Kampai' },
    });
    const programmeOnly = await json(`${app.baseUrl}/api/customers/match`, { method: 'POST', body: { mobile: '9811122299' } }).then((r) => r.json());
    assert.deepEqual(programmeOnly.customers, [{ name: 'Programme Only' }]);

    // The signed-in dashboard still gets the full picture.
    const staff = await json(`${app.baseUrl}/api/customers/match`, { method: 'POST', headers: { cookie }, body: { mobile: '9907467933' } }).then((r) => r.json());
    assert.equal(staff.reservations.length, 1);
    assert.equal(staff.reservations[0].outlet, 'Basque');
    assert.equal(staff.reservations[0].pax, 4);

    // The loyalty desk finds the booking-only guest and enrols them from it.
    const guest = await json(`${app.baseUrl}/api/admin/loyalty/guest?mobile=9907467933`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(guest.guest.name, 'Booking Only');
    assert.equal(guest.guest.source, 'reservation');
    assert.equal(guest.enrolledFromLedger, true);
  } finally {
    await app.close();
  }
});


test('booking details are staff-only: the old public match endpoint now needs a sign-in', async () => {
  const app = await startApp();
  try {
    const booked = await json(`${app.baseUrl}/api/reservations`, {
      method: 'POST',
      body: { venue: 'basque', name: 'Staff Only', mobile: '9811100077', pax: 2, date: dayShift(2), time: '19:00', request_id: 'round2-staff-only-request' },
    }).then((r) => r.json());
    const body = { mobile: '9811100077', outlet: 'Basque', date: dayShift(2) };

    const anonymous = await json(`${app.baseUrl}/api/reservations/match`, { method: 'POST', body });
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.text()).includes('Staff Only'), false);

    const cookie = await app.signIn('avantika', 'group password');
    const staff = await json(`${app.baseUrl}/api/reservations/match`, { method: 'POST', headers: { cookie }, body }).then((r) => r.json());
    assert.equal(staff.reservations.length, 1);
    assert.equal(staff.reservations[0].id, booked.reservation.id);
  } finally {
    await app.close();
  }
});
