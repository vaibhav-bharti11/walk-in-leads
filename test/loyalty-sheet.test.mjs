import assert from 'node:assert/strict';
import test from 'node:test';

import { LOYALTY_HEADERS, loyaltyToSheetRow, shouldWriteLoyaltyHeaders, syncLoyaltyRows } from '../src/sheets.mjs';

const guest = {
  name: 'Asha Rao',
  mobile: '9876543210',
  birthday: '1992-06-14',
  outlets: ['Basque', 'Kampai'],
  visits: 2,
  points: 73,
  pointValueRupees: 1,
  last_visit_at: '2026-12-10T18:20:00.000Z',
  last_visit_amount: 3100,
  opted_in_at: '2026-12-10T18:00:00.000Z',
  offer_status: 'pending',
  offer_sent_at: '',
  due_offer: true,
};

test('maps a loyalty guest into one sheet row, in the header order', () => {
  const row = loyaltyToSheetRow(guest);
  assert.equal(row.length, LOYALTY_HEADERS.length);
  assert.equal(row[0], 'Asha Rao');
  assert.equal(row[1], '9876543210');
  assert.equal(row[2], '1992-06-14');
  assert.equal(row[3], 'Basque, Kampai');
  assert.equal(row[4], 2);
  assert.equal(row[5], 73);
  assert.equal(row[6], 73);
  assert.equal(row[7], '2026-12-10T18:20:00.000Z');
  assert.equal(row[8], 3100);
  assert.equal(row[9], '2026-12-10T18:00:00.000Z');
  assert.equal(row[10], 'pending');
  assert.equal(row[11], '');
  assert.equal(row[12], 'Yes');
  const blank = loyaltyToSheetRow({ name: 'Ravi', mobile: '9800011122' });
  assert.equal(blank[8], '');
  assert.equal(blank[10], 'none');
  assert.equal(blank[12], 'No');
  assert.equal(shouldWriteLoyaltyHeaders([]), true);
  assert.equal(shouldWriteLoyaltyHeaders(['Name', 'Mobile']), true);
  assert.equal(shouldWriteLoyaltyHeaders(['Something else']), false);
});

test('updates the existing row for a known mobile and appends only new guests', async () => {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    calls.push({ url: String(url), method });
    const body = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => '' });
    if (method === 'GET' && String(url).includes('A1%3A')) return body({ values: [] });
    if (method === 'GET' && String(url).includes('B2%3AB')) return body({ values: [['9876543210']] });
    return body({});
  };
  try {
    const result = await syncLoyaltyRows({
      spreadsheetId: 'SHEET',
      sheetName: 'Loyalty',
      token: 'test-token',
      guests: [guest, { ...guest, name: 'Meera Kapoor', mobile: '9811122233', outlets: ['Kampai'] }],
    });
    assert.equal(result.updated, 1);
    assert.equal(result.appended, 1);
    const paths = calls.map((call) => `${call.method} ${call.url}`);
    assert.ok(paths.some((path) => path.startsWith("PUT ") && path.includes("Loyalty")), 'writes the header row');
    assert.ok(paths.some((path) => path.startsWith('POST ') && path.includes('values:batchUpdate')), 'updates the existing row in place');
    assert.ok(paths.some((path) => path.startsWith('POST ') && path.includes(':append')), 'appends the new guest');
    assert.ok(!paths.some((path) => /Sheet1|Feedback opt-ins/.test(path)), 'touches only the loyalty tab');
  } finally {
    globalThis.fetch = original;
  }
});

test('a configured sheet sync reports failure instead of silently dropping rows', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({}), text: async () => 'denied' });
  try {
    await assert.rejects(
      syncLoyaltyRows({ spreadsheetId: 'SHEET', sheetName: 'Loyalty', token: 'test-token', guests: [guest] }),
      /header check failed \(403\)/,
    );
  } finally {
    globalThis.fetch = original;
  }
});
