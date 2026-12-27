import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createApp } from '../src/server.mjs';
import { METRIC_KEYS, buildSnapshotDays } from '../src/central.mjs';

const TOKEN = 'central-test-token';

async function startTestApp() {
  const directory = mkdtempSync(join(tmpdir(), 'walkin-central-'));
  process.env.CENTRAL_SNAPSHOT_TOKEN = TOKEN;
  const app = createApp({
    databasePath: join(directory, 'leads.db'),
    adminPassword: 'correct horse battery staple',
    companyPasswords: { kampai: 'a', basque: 'b', embassy: 'c' },
    sessionSecret: 'test-session-secret-that-is-long-enough',
    dashboardToken: 'test-dashboard-integration-token',
    secureCookies: false,
  });
  const server = createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await app.close();
      rmSync(directory, { recursive: true, force: true });
      delete process.env.CENTRAL_SNAPSHOT_TOKEN;
    },
  };
}

const lead = (overrides = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    name: 'Private Guest', mobile: '9876543210', outlet: 'Kampai', pax: 4,
    visit_date: '2026-11-18', table_number: '8', lead_source: 'Walk-in', ...overrides,
  }),
});

test('central snapshot requires its own bearer token', async () => {
  const app = await startTestApp();
  try {
    const url = `${app.baseUrl}/central/snapshot?from=2026-11-01&to=2026-11-30`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer test-dashboard-integration-token' } })).status, 401);
  } finally {
    await app.close();
  }
});

test('central snapshot rejects a bad range', async () => {
  const app = await startTestApp();
  try {
    const response = await fetch(`${app.baseUrl}/central/snapshot?from=2026-11-30&to=2026-11-01`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(response.status, 400);
  } finally {
    await app.close();
  }
});

test('central snapshot returns the full metric set and no guest identity', async () => {
  const app = await startTestApp();
  try {
    assert.equal((await fetch(`${app.baseUrl}/api/leads`, lead())).status, 201);
    assert.equal((await fetch(`${app.baseUrl}/api/leads`, lead({ mobile: '9876543211', pax: 2, lead_source: 'District' }))).status, 201);
    assert.equal((await fetch(`${app.baseUrl}/api/leads`, lead({ visit_date: '2026-11-20', pax: 3 }))).status, 201);
    assert.equal((await fetch(`${app.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ venue: 'kampai', food_rating: 4, service_rating: 5, name: 'Private Guest', mobile: '9876543210', comment: '', visited_before: false, request_id: 'abcdefghijklmnop1234' }),
    })).status, 201);

    // Wide enough to include today, which is where the feedback lands.
    const response = await fetch(`${app.baseUrl}/central/snapshot?from=2026-11-01&to=2026-12-31`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(body.system, 'walk-in-leads');
    assert.equal(body.contract, 1);
    assert.equal(body.from, '2026-11-01');
    assert.equal(body.to, '2026-12-31');
    assert.match(body.generated_at, /^\d{4}-\d{2}-\d{2}T/);

    const first = body.days.find((d) => d.date === '2026-11-18');
    assert.equal(first.outlet, 'Kampai');
    assert.equal(first.metrics.walkins, 2);
    assert.equal(first.metrics.walkin_guests, 6);
    assert.equal(first.metrics.repeat_guests, 0);
    assert.equal(first.metrics.rating, null);
    for (const day of body.days) {
      assert.deepEqual(Object.keys(day.metrics).sort(), [...METRIC_KEYS].sort());
      assert.equal(day.metrics.attendance_pct, null);
      assert.equal(day.metrics.sales, null);
      assert.equal(day.metrics.service_report_completion, null);
    }
    const second = body.days.find((d) => d.date === '2026-11-20');
    assert.equal(second.metrics.repeat_guests, 1);
    // The window total counts the guest who came twice once, where the two daily rows count twice.
    const kampaiTotal = body.totals.find((t) => t.outlet === 'Kampai');
    const dailySum = body.days.filter((d) => d.outlet === 'Kampai').reduce((t, d) => t + (d.metrics.customer_numbers_collected ?? 0), 0);
    assert.equal(kampaiTotal.metrics.customer_numbers_collected, dailySum - 1);
    assert.equal(kampaiTotal.metrics.customer_numbers_collected, 2);
    // Feedback is dated when it was given, so it lands on today's row for that outlet.
    const rated = body.days.filter((d) => d.outlet === 'Kampai' && d.metrics.rating !== null);
    assert.equal(rated.length, 1);
    assert.equal(rated[0].metrics.rating, 4);
    assert.doesNotMatch(JSON.stringify(body), /Private Guest|9876543210|9876543211|table_number/);
  } finally {
    await app.close();
  }
});

test('buildSnapshotDays keeps a day with no activity out of the payload', () => {
  const days = buildSnapshotDays({
    leads: [{ mobile: '9000000000', outlet: 'Basque', pax: 2, visit_date: '2026-11-18' }],
    feedback: [],
    reservations: [],
    from: '2026-11-01',
    to: '2026-11-30',
  });
  assert.equal(days.days.length, 1);
  assert.equal(days.days[0].outlet, 'Basque');
  assert.equal(days.days[0].metrics.walkin_guests, 2);
  assert.equal(days.totals[0].metrics.customer_numbers_collected, 1);
});

test('this app outlet names are mapped to the six the contract allows', async () => {
  const { contractOutlet } = await import('../src/central.mjs');
  assert.equal(contractOutlet('Kampai'), 'Kampai');
  assert.equal(contractOutlet('Embassy — Elan Epic'), 'Embassy Elan');
  assert.equal(contractOutlet('Embassy — Vasant Kunj'), 'Embassy Vasant Kunj');
  assert.equal(contractOutlet('Embassy — Connaught Place'), 'Embassy Restaurant');
  assert.equal(contractOutlet('Somewhere Else'), 'Somewhere Else');
});

test('buildSnapshotDays carries loyalty counts, never a guest identity', () => {
  const snapshot = buildSnapshotDays({
    leads: [
      { name: 'Guest One', mobile: '9000000001', outlet: 'Kampai', pax: 2, visit_date: '2026-11-18' },
      { name: '', mobile: '9000000002', outlet: 'Kampai', pax: 1, visit_date: '2026-11-18' },
    ],
    feedback: [],
    reservations: [],
    loyalty: {
      guests: [
        { id: 'g1', outlet: 'Kampai', created_at: '2026-11-10T12:00:00+05:30' },
        { id: 'g2', outlet: 'Kampai', created_at: '2026-11-18T12:00:00+05:30' },
        { id: 'g3', outlet: 'Embassy — Elan Epic', created_at: '2026-11-19T12:00:00+05:30' },
      ],
      events: [
        { guest_id: 'g1', outlet: 'Kampai', kind: 'visit', points: 40, created_at: '2026-11-12T20:00:00+05:30' },
        { guest_id: 'g1', outlet: 'Kampai', kind: 'visit', points: 60, created_at: '2026-11-18T20:00:00+05:30' },
        { guest_id: 'g1', outlet: 'Kampai', kind: 'redeem', points: -100, created_at: '2026-11-18T21:00:00+05:30' },
      ],
    },
    from: '2026-11-18',
    to: '2026-11-20',
  });

  const day = snapshot.days.find((d) => d.date === '2026-11-18' && d.outlet === 'Kampai');
  assert.equal(day.metrics.customers_named, 1);
  assert.equal(day.metrics.loyalty_members_new, 1);
  // Running total counts the guest enrolled on 10 Nov as well as the one enrolled that day.
  assert.equal(day.metrics.loyalty_members_total, 2);
  assert.equal(day.metrics.loyalty_points_issued, 60);
  assert.equal(day.metrics.loyalty_points_redeemed, 100);
  assert.equal(day.metrics.loyalty_redemptions, 1);
  assert.equal(day.metrics.loyalty_repeat_visits, 1);

  const elan = snapshot.days.find((d) => d.outlet === 'Embassy Elan');
  assert.equal(elan.metrics.loyalty_members_new, 1);
  assert.equal(elan.metrics.loyalty_members_total, 1);

  // A day with no ledger activity stays null, not zero.
  const quiet = snapshot.days.find((d) => d.date === '2026-11-19' && d.outlet === 'Kampai');
  assert.equal(quiet, undefined);
  assert.equal(day.metrics.attendance_pct, null);
  assert.doesNotMatch(JSON.stringify(snapshot), /Guest One|9000000001|9000000002/);
});

test('the snapshot totals carry a running distinct number count per outlet', () => {
  const snapshot = buildSnapshotDays({
    leads: [
      { mobile: '9000000011', outlet: 'Basque', pax: 1, visit_date: '2026-10-01' },
      { mobile: '9000000012', outlet: 'Basque', pax: 1, visit_date: '2026-11-18' },
      { mobile: '9000000012', outlet: 'Basque', pax: 1, visit_date: '2026-11-19' },
    ],
    feedback: [],
    reservations: [],
    from: '2026-11-18',
    to: '2026-11-19',
  });
  const total = snapshot.totals.find((t) => t.outlet === 'Basque');
  assert.equal(total.metrics.customer_numbers_collected, 1);
  assert.equal(total.metrics.customer_numbers_collected_running, 2);
});
