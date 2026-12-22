import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import * as domain from '../src/domain.mjs';

const {
  LEAD_SOURCES,
  OUTLETS,
  createLeadStore,
  escapeCsvCell,
  normalizeLead,
} = domain;

test('normalizes a valid Indian walk-in lead', () => {
  assert.deepEqual(
    normalizeLead({
      name: '  Rohan   Mehta ',
      mobile: '+91 98765-43210',
      outlet: 'Kampai',
      pax: '4',
      visit_date: '2026-10-01',
      table_number: ' T-4 ',
      lead_source: 'District',
    }),
    { name: 'Rohan Mehta', mobile: '9876543210', outlet: 'Kampai', pax: 4, visit_date: '2026-10-01', table_number: 'T-4', lead_source: 'District' },
  );
  assert.deepEqual(LEAD_SOURCES, ['Walk-in', 'District', 'EazyDiner', 'Dineout', 'Swiggy', 'Zomato', 'Phone', 'Custom']);
});

test('normalizes a custom booking source', () => {
  assert.equal(normalizeLead({
    name: 'Aditi Sharma', mobile: '9876543210', outlet: 'Basque', pax: 2,
    visit_date: '2026-10-01', table_number: 'Patio 2', lead_source: 'Custom', custom_source: ' Hotel concierge ',
  }).lead_source, 'Hotel concierge');
});

test('rejects invalid guest input', () => {
  const valid = {
    name: 'Aditi', mobile: '9876543210', outlet: 'Kampai', pax: 2,
    visit_date: '2026-10-01', table_number: '12', lead_source: 'Walk-in',
  };
  const cases = [
    [{ ...valid, name: '' }, 'name'],
    [{ ...valid, name: 'A' }, 'name'],
    [{ ...valid, name: 'A'.repeat(81) }, 'name'],
    [{ ...valid, mobile: '1234' }, 'mobile'],
    [{ ...valid, outlet: 'Unknown' }, 'outlet'],
    [{ ...valid, pax: 0 }, 'pax'],
    [{ ...valid, pax: 51 }, 'pax'],
    [{ ...valid, visit_date: '2026-02-30' }, 'visit_date'],
    [{ ...valid, table_number: '' }, 'table_number'],
    [{ ...valid, table_number: 'T'.repeat(21) }, 'table_number'],
    [{ ...valid, lead_source: 'Instagram' }, 'lead_source'],
    [{ ...valid, lead_source: 'Custom', custom_source: '' }, 'custom_source'],
  ];

  for (const [input, field] of cases) {
    assert.throws(() => normalizeLead(input), (error) => error.field === field);
  }
});

test('stores every visit and lists newest entries with optional outlet filtering', () => {
  const directory = mkdtempSync(join(tmpdir(), 'walkin-domain-'));
  const store = createLeadStore(join(directory, 'leads.db'));

  try {
    store.add({ name: 'Rohan Mehta', mobile: '9876543210', outlet: OUTLETS[0], pax: 2, visit_date: '2026-10-01', table_number: '12', lead_source: 'Walk-in' });
    store.add({ name: 'Aditi Sharma', mobile: '9876543210', outlet: OUTLETS[1], pax: 5, visit_date: '2026-10-02', table_number: 'Patio 2', lead_source: 'EazyDiner' });

    assert.equal(store.count(), 2);
    assert.equal(store.count({ outlet: OUTLETS[0] }), 1);
    assert.deepEqual(store.list().map(({ name }) => name), ['Aditi Sharma', 'Rohan Mehta']);
    assert.deepEqual(store.list({ outlet: OUTLETS[0] }).map(({ outlet }) => outlet), [OUTLETS[0]]);
    assert.deepEqual(store.list().map(({ pax, visit_date }) => ({ pax, visit_date })), [
      { pax: 5, visit_date: '2026-10-02' },
      { pax: 2, visit_date: '2026-10-01' },
    ]);
    assert.deepEqual(store.list().map(({ table_number, lead_source }) => ({ table_number, lead_source })), [
      { table_number: 'Patio 2', lead_source: 'EazyDiner' },
      { table_number: '12', lead_source: 'Walk-in' },
    ]);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('dailySummary fills every configured venue with zero', () => {
  const store = createLeadStore(':memory:');
  try {
    assert.deepEqual(store.dailySummary('2026-11-18'), OUTLETS.map((venue) => ({
      venue,
      entries: 0,
      guests: 0,
    })));
  } finally {
    store.close();
  }
});

test('dailySummary counts entries and sums pax for one India date', () => {
  const directory = mkdtempSync(join(tmpdir(), 'walkin-summary-'));
  const path = join(directory, 'leads.db');
  const store = createLeadStore(path);
  try {
    store.add({ name: 'First Guest', mobile: '9876543210', outlet: 'Kampai', pax: 4, visit_date: '2026-11-18', table_number: '1', lead_source: 'Walk-in' });
    store.add({ name: 'Second Guest', mobile: '9987654321', outlet: 'Kampai', pax: 2, visit_date: '2026-11-18', table_number: '2', lead_source: 'District' });
    store.add({ name: 'Other Day', mobile: '9765432109', outlet: 'Kampai', pax: 7, visit_date: '2026-11-17', table_number: '3', lead_source: 'Walk-in' });

    const database = new DatabaseSync(path);
    database.prepare('INSERT INTO leads (name, mobile, outlet, created_at) VALUES (?, ?, ?, ?)')
      .run('Legacy Guest', '9654321098', 'Basque', '2026-11-17T20:00:00.000Z');
    database.close();

    const summary = store.dailySummary('2026-11-18');
    assert.deepEqual(summary.find(({ venue }) => venue === 'Kampai'), { venue: 'Kampai', entries: 2, guests: 6 });
    assert.deepEqual(summary.find(({ venue }) => venue === 'Basque'), { venue: 'Basque', entries: 1, guests: 1 });
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('dailySummary excludes adjacent dates', () => {
  const store = createLeadStore(':memory:');
  try {
    for (const [mobile, visit_date] of [['9876543210', '2026-11-17'], ['9987654321', '2026-11-19']]) {
      store.add({ name: 'Adjacent Guest', mobile, outlet: 'Basque', pax: 3, visit_date, table_number: '1', lead_source: 'Walk-in' });
    }
    assert.deepEqual(store.dailySummary('2026-11-18').find(({ venue }) => venue === 'Basque'), {
      venue: 'Basque', entries: 0, guests: 0,
    });
  } finally {
    store.close();
  }
});

test('escapes CSV formulas and quotes', () => {
  assert.equal(escapeCsvCell('=IMPORTXML("bad")'), '"\'=IMPORTXML(""bad"")"');
  assert.equal(escapeCsvCell('Aditi, Sharma'), '"Aditi, Sharma"');
  assert.equal(escapeCsvCell('Kampai'), 'Kampai');
});

test('same-day protection includes legacy entries using their Indian registration date', () => {
  const directory = mkdtempSync(join(tmpdir(), 'walkin-legacy-'));
  const path = join(directory, 'leads.db');
  createLeadStore(path).close();
  const database = new DatabaseSync(path);
  database.prepare('INSERT INTO leads (name, mobile, outlet, created_at) VALUES (?, ?, ?, ?)')
    .run('Aditi', '9876543210', 'Basque', '2026-10-11T20:00:00.000Z');
  database.close();
  const store = createLeadStore(path);
  try {
    const entry = { name: 'Aditi', mobile: '9876543210', outlet: 'Kampai', pax: 2, visit_date: '2026-10-12', table_number: '1', lead_source: 'Walk-in' };
    assert.throws(() => store.add(entry), error => error.status === 409);
    assert.equal(store.count(), 1);
    assert.equal(store.add({ ...entry, pax: 1 }).pax, 1);
    assert.equal(store.add({ ...entry, visit_date: '2026-10-11' }).pax, 2);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('customer history uses visit dates, counts three visits and treats search wildcards literally', () => {
  const store = createLeadStore(':memory:');
  try {
    const add = (name, mobile, outlet, visit_date) => store.add({ name, mobile, outlet, visit_date, pax: 2, table_number: '4', lead_source: 'Walk-in' });
    add('Aditi Sharma', '9876543210', 'Basque', '2026-10-08');
    add('Aditi Sharma', '9876543210', 'Kampai', '2026-10-07');
    add('Aditi Sharma', '9876543210', 'Basque', '2026-10-01');
    add('Aditi Sharma', '9987654321', 'Basque', '2026-10-02');
    assert.deepEqual(store.matchCustomers({ name: 'Adi%' }), []);
    assert.deepEqual(store.matchCustomers({ name: 'Adi_' }), []);
    const customer = store.matchCustomers({ mobile: '+91 98765-43210' })[0];
    assert.equal(customer.visit_count, 3);
    assert.deepEqual(customer.outlets, ['Basque', 'Kampai']);
    assert.deepEqual(customer.visits.map((visit) => visit.visit_date), ['2026-10-08', '2026-10-07', '2026-10-01']);
    assert.equal(store.matchCustomers({ name: 'aditi', mobile: '1234' }).length, 0);
    assert.equal(store.matchCustomers({ name: 'aditi' }).length, 2);
  } finally {
    store.close();
  }
});

test('stores production leads in Postgres', async () => {
  assert.equal(typeof domain.createPostgresLeadStore, 'function');

  const queries = [];
  let closed = false;
  class TestPool {
    constructor(options) {
      assert.equal(options.connectionString, 'postgres://example');
    }

    async query(text, values = []) {
      queries.push({ text, values });
      if (text.includes('GROUP BY outlet')) return { rows: [{ outlet: 'Basque', entries: '2', guests: '7' }] };
      if (text.includes('INSERT INTO leads')) return { rows: [{ id: '7' }] };
      if (text.includes('COUNT(*)')) return { rows: [{ total: '2' }] };
      if (text.includes('SELECT id')) {
        return {
          rows: [{
            id: '7',
            name: 'Aditi Sharma',
            mobile: '9876543210',
            outlet: 'Basque',
            pax: 3,
            visit_date: new Date(2026, 9, 1),
            table_number: 'A-7',
            lead_source: 'Dineout',
            created_at: new Date('2026-09-25T10:00:00.000Z'),
          }],
        };
      }
      return { rows: [] };
    }

    async end() {
      closed = true;
    }

    async connect() {
      return { query: this.query.bind(this), release() {} };
    }
  }

  const store = await domain.createPostgresLeadStore('postgres://example', TestPool);
  assert.deepEqual(
    await store.add({ name: 'Aditi Sharma', mobile: '9876543210', outlet: 'Basque', pax: 3, visit_date: '2026-10-01', table_number: 'A-7', lead_source: 'Dineout' }),
    { id: 7, name: 'Aditi Sharma', mobile: '9876543210', outlet: 'Basque', pax: 3, visit_date: '2026-10-01', table_number: 'A-7', lead_source: 'Dineout' },
  );
  assert.equal(await store.count(), 2);
  assert.deepEqual(await store.list({ outlet: 'Basque' }), [{
    id: 7,
    name: 'Aditi Sharma',
    mobile: '9876543210',
    outlet: 'Basque',
    pax: 3,
    visit_date: '2026-10-01',
    table_number: 'A-7',
    lead_source: 'Dineout',
    created_at: '2026-09-25T10:00:00.000Z',
  }]);
  assert.deepEqual((await store.dailySummary('2026-10-01')).find(({ venue }) => venue === 'Basque'), {
    venue: 'Basque', entries: 2, guests: 7,
  });
  await store.close();

  assert.match(queries[0].text, /CREATE TABLE IF NOT EXISTS leads/);
  assert.deepEqual(queries.find(({ text }) => text.includes('INSERT INTO leads')).values, ['Aditi Sharma', '9876543210', 'Basque', 3, '2026-10-01', 'A-7', 'Dineout']);
  assert.deepEqual(queries.find(({ text }) => text.includes('GROUP BY outlet')).values, ['2026-10-01']);
  assert.equal(closed, true);
});

test('Postgres keeps the duplicate check and save on one locked transaction and releases it', async () => {
  const commands = [];
  let released = 0;
  let failInsert = false;
  class TestPool {
    async query() { return { rows: [] }; }
    async connect() {
      return {
        async query(text, values = []) {
          commands.push({ text, values });
          if (text.includes('SELECT 1 FROM leads')) return { rows: [{ exists: 1 }] };
          if (text.includes('INSERT INTO leads')) {
            if (failInsert) throw new Error('Database write failed');
            return { rows: [{ id: '8' }] };
          }
          return { rows: [] };
        },
        release() { released++; },
      };
    }
    async end() {}
  }
  const store = await domain.createPostgresLeadStore('postgres://test', TestPool);
  const lead = { name: 'Aditi', mobile: '+91 98765 43210', outlet: 'Kampai', pax: 3,
    visit_date: '2026-10-12', table_number: '12', lead_source: 'Walk-in' };
  await assert.rejects(store.add(lead), error => error.code === 'same_day_group_duplicate' && error.status === 409);
  assert.equal(commands[0].text, 'BEGIN');
  assert.match(commands[1].text, /pg_advisory_xact_lock/);
  assert.deepEqual(commands[1].values, ['9876543210:2026-10-12']);
  assert.ok(!commands.some(command => command.text.includes('INSERT INTO leads')));
  assert.equal(commands.at(-1).text, 'ROLLBACK');
  assert.equal(released, 1);
  commands.length = 0;
  assert.equal((await store.add({ ...lead, pax: 1 })).id, 8);
  assert.match(commands[1].text, /pg_advisory_xact_lock/);
  assert.ok(!commands.some(command => command.text.includes('SELECT 1 FROM leads')));
  assert.equal(commands.at(-1).text, 'COMMIT');
  assert.equal(released, 2);
  failInsert = true;
  await assert.rejects(store.add({ ...lead, pax: 1 }), /Database write failed/);
  assert.equal(commands.at(-1).text, 'ROLLBACK');
  assert.equal(released, 3);
  await store.close();
});
