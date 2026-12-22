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
    assert.equal(body.contract, 2);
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

test('the booking-source split adds up to that day\'s walk-ins, custom labels included', () => {
  const snapshot = buildSnapshotDays({
    leads: [
      { mobile: '9000000021', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20', lead_source: 'Walk-in' },
      { mobile: '9000000022', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20', lead_source: 'District' },
      { mobile: '9000000023', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20', lead_source: 'EazyDiner' },
      { mobile: '9000000024', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20', lead_source: 'Dineout' },
      // Staff type the aggregators the form does not offer into the custom box.
      { mobile: '9000000025', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20', lead_source: 'SWIGGY' },
      { mobile: '9000000026', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20', lead_source: 'ZOMATO/ED' },
      { mobile: '9000000027', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20', lead_source: 'Phone booking' },
      { mobile: '9000000028', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20', lead_source: 'ROSHNI' },
      // Rows captured before the app asked for a source at all.
      { mobile: '9000000029', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20', lead_source: '' },
    ],
    from: '2026-12-20',
    to: '2026-12-20',
  });
  const metrics = snapshot.days[0].metrics;
  assert.equal(metrics.walkins, 9);
  assert.equal(metrics.source_walkin, 1);
  assert.equal(metrics.source_district, 1);
  assert.equal(metrics.source_eazydiner, 1);
  assert.equal(metrics.source_dineout, 1);
  assert.equal(metrics.source_swiggy, 1);
  assert.equal(metrics.source_zomato, 1);
  assert.equal(metrics.source_calls, 1);
  assert.equal(metrics.source_other, 1);
  assert.equal(metrics.source_unknown, 1);
  const split = ['source_walkin', 'source_eazydiner', 'source_district', 'source_dineout', 'source_swiggy',
    'source_zomato', 'source_calls', 'source_other', 'source_unknown'].reduce((sum, key) => sum + metrics[key], 0);
  assert.equal(split, metrics.walkins);
  const window = snapshot.totals[0].metrics;
  assert.equal(window.source_walkin, 1);
  assert.equal(window.source_unknown, 1);
  assert.equal(window.walkins, 9);
});

test('a loyalty member counts under the owner\'s rule only with a name, a number and a birth date', () => {
  const snapshot = buildSnapshotDays({
    leads: [{ mobile: '9000000031', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20' }],
    loyalty: {
      guests: [
        { id: 'g1', outlet: 'Kampai', created_at: '2026-11-01T12:00:00+05:30', has_birthday: true, has_name: true },
        { id: 'g2', outlet: 'Kampai', created_at: '2026-11-02T12:00:00+05:30', has_birthday: false, has_name: true },
        { id: 'g3', outlet: 'Kampai', created_at: '2026-12-19T12:00:00+05:30', has_birthday: true, has_name: false },
      ],
      events: [],
    },
    from: '2026-12-19',
    to: '2026-12-21',
  });
  const day = snapshot.days.find((d) => d.date === '2026-12-19' && d.outlet === 'Kampai');
  assert.equal(day.metrics.loyalty_members_total, 3);
  // Two have a birth date, but only one of those also has a name.
  assert.equal(day.metrics.loyalty_members_complete, 1);
  const window = snapshot.totals.find((t) => t.outlet === 'Kampai').metrics;
  assert.equal(window.loyalty_members_total, 3);
  assert.equal(window.loyalty_members_complete, 1);
  // The roster is read even when it holds nobody: a count of zero, not "no data".
  const empty = buildSnapshotDays({
    leads: [{ mobile: '9000000032', outlet: 'Basque', pax: 1, visit_date: '2026-12-20' }],
    loyalty: { guests: [], events: [] },
    from: '2026-12-20',
    to: '2026-12-20',
  });
  assert.equal(empty.days[0].metrics.loyalty_members_complete, 0);
  assert.equal(empty.totals[0].metrics.loyalty_members_complete, 0);
  // A guest record carrying a real birth date is accepted the same way, and the date never leaves.
  const raw = buildSnapshotDays({
    leads: [],
    loyalty: { guests: [{ id: 'g4', outlet: 'Basque', created_at: '2026-12-01T12:00:00+05:30', birthday: '1990-04-02', name: 'Real Guest' }], events: [] },
    from: '2026-12-01',
    to: '2026-12-01',
  });
  assert.equal(raw.totals.find((t) => t.outlet === 'Basque').metrics.loyalty_members_complete, 1);
  assert.doesNotMatch(JSON.stringify(raw), /Real Guest|1990-04-02/);
});

test('the window figures count each guest once and average the ratings they gave', () => {
  const snapshot = buildSnapshotDays({
    leads: [
      { mobile: '9000000041', outlet: 'Basque', pax: 2, visit_date: '2026-12-01' },
      { mobile: '9000000041', outlet: 'Basque', pax: 2, visit_date: '2026-12-03' },
      { mobile: '9000000041', outlet: 'Basque', pax: 2, visit_date: '2026-12-05' },
      { mobile: '9000000042', outlet: 'Basque', pax: 2, visit_date: '2026-12-05' },
    ],
    feedback: [
      { outlet: 'Basque', rating: 5, food_rating: 5, service_rating: 4, created_at: '2026-12-02T20:00:00+05:30' },
      { outlet: 'Basque', rating: 4, food_rating: 4, service_rating: 4, created_at: '2026-12-06T20:00:00+05:30' },
    ],
    from: '2026-12-01',
    to: '2026-12-06',
  });
  const window = snapshot.totals.find((t) => t.outlet === 'Basque').metrics;
  assert.equal(window.walkins, 4);
  assert.equal(window.customer_numbers_collected, 2);
  assert.equal(window.repeat_customers, 1);
  assert.equal(window.repeat_guests, 2);
  assert.equal(window.feedback_responses, 2);
  assert.equal(window.rating, 4.5);
  assert.equal(window.avg_food, 4.5);
  assert.equal(window.avg_service, 4);
});

test('the company line counts a guest once even when they visit two outlets', () => {
  const snapshot = buildSnapshotDays({
    leads: [
      { mobile: '9000000051', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20' },
      { mobile: '9000000051', outlet: 'Basque', pax: 2, visit_date: '2026-12-21' },
      { mobile: '9000000052', outlet: 'Kampai', pax: 2, visit_date: '2026-12-20' },
      { mobile: '9000000052', outlet: 'Kampai', pax: 2, visit_date: '2026-12-21' },
    ],
    feedback: [
      { outlet: 'Kampai', rating: 5, created_at: '2026-12-20T20:00:00+05:30' },
      { outlet: 'Basque', rating: 4, created_at: '2026-12-21T20:00:00+05:30' },
    ],
    loyalty: { guests: [], events: [] },
    from: '2026-12-20',
    to: '2026-12-21',
  });
  const company = snapshot.group.metrics;
  assert.equal(snapshot.group.outlet, 'All');
  assert.equal(company.walkins, 4);
  assert.equal(company.customer_numbers_collected, 2);
  // Per outlet the two-outlet guest has one visit each, so only the other guest is a repeat there.
  const kampai = snapshot.totals.find((t) => t.outlet === 'Kampai').metrics;
  const basque = snapshot.totals.find((t) => t.outlet === 'Basque').metrics;
  assert.equal(kampai.repeat_customers, 1);
  assert.equal(basque.repeat_customers, 0);
  assert.equal(kampai.repeat_customers + basque.repeat_customers, 1);
  // Company-wide the same guest is a repeat customer, and the two outlets cannot be added to get it.
  assert.equal(company.repeat_customers, 2);
  // Both guests came back: one inside Kampai, one across the two outlets.
  assert.equal(company.repeat_guests, 2);
  assert.equal(company.feedback_responses, 2);
  assert.equal(company.rating, 4.5);
});
