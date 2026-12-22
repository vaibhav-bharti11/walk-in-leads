import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

const { Pool } = pg;

export const OUTLETS = Object.freeze([
  'Kampai',
  'Basque',
  'Embassy — Connaught Place',
  'Embassy — Elan Epic',
  'Embassy — Vasant Kunj',
]);

export const LEAD_SOURCES = Object.freeze(['Walk-in', 'District', 'EazyDiner', 'Dineout', 'Swiggy', 'Zomato', 'Phone', 'Custom']);

class LeadValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'LeadValidationError';
    this.field = field;
  }
}

function sameDayGroupDuplicate() {
  return Object.assign(new LeadValidationError('mobile',
    'This number already has a visit on this date. Please register using a different number for more than 1 guest.'),
  { status: 409, code: 'same_day_group_duplicate' });
}

export function normalizeLead(input = {}) {
  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 80) {
    throw new LeadValidationError('name', 'Please enter your name.');
  }

  let mobile = typeof input.mobile === 'string' ? input.mobile.replace(/\D/g, '') : '';
  if (mobile.length === 12 && mobile.startsWith('91')) mobile = mobile.slice(2);
  if (!/^[6-9]\d{9}$/.test(mobile)) {
    throw new LeadValidationError('mobile', 'Enter a valid 10-digit mobile number.');
  }

  if (!OUTLETS.includes(input.outlet)) {
    throw new LeadValidationError('outlet', 'Choose one of the listed outlets.');
  }

  const pax = Number(input.pax);
  if (!Number.isInteger(pax) || pax < 1 || pax > 50) {
    throw new LeadValidationError('pax', 'Enter a party size from 1 to 50.');
  }

  const visitDate = typeof input.visit_date === 'string' ? input.visit_date : '';
  const [year, month, day] = visitDate.split('-').map(Number);
  const parsedDate = new Date(Date.UTC(year, month - 1, day));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(visitDate)
    || parsedDate.getUTCFullYear() !== year
    || parsedDate.getUTCMonth() !== month - 1
    || parsedDate.getUTCDate() !== day) {
    throw new LeadValidationError('visit_date', 'Choose a valid visit date.');
  }

  const tableNumber = typeof input.table_number === 'string' ? input.table_number.trim().replace(/\s+/g, ' ') : '';
  if (tableNumber.length < 1 || tableNumber.length > 20) {
    throw new LeadValidationError('table_number', 'Enter a table number.');
  }

  if (!LEAD_SOURCES.includes(input.lead_source)) {
    throw new LeadValidationError('lead_source', 'Choose a booking source.');
  }
  let leadSource = input.lead_source;
  if (leadSource === 'Custom') {
    leadSource = typeof input.custom_source === 'string' ? input.custom_source.trim().replace(/\s+/g, ' ') : '';
    if (leadSource.length < 2 || leadSource.length > 50) {
      throw new LeadValidationError('custom_source', 'Enter the custom booking source.');
    }
  }

  return { name, mobile, outlet: input.outlet, pax, visit_date: visitDate, table_number: tableNumber, lead_source: leadSource };
}

export function escapeCsvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function checkedOutlet(outlet) {
  if (outlet !== undefined && !OUTLETS.includes(outlet)) {
    throw new LeadValidationError('outlet', 'Choose one of the listed outlets.');
  }
  return outlet;
}

export function customerGroups(leads) {
  const groups = new Map();
  const sorted = [...leads].sort((a, b) => String(b.visit_date || b.created_at?.slice(0, 10) || '').localeCompare(String(a.visit_date || a.created_at?.slice(0, 10) || '')) || b.id - a.id);
  for (const lead of sorted) {
    let customer = groups.get(lead.mobile);
    if (!customer) {
      customer = { name: lead.name, mobile: lead.mobile, visits: [], outlets: [] };
      groups.set(lead.mobile, customer);
    }
    customer.visits.push(lead);
    if (!customer.outlets.includes(lead.outlet)) customer.outlets.push(lead.outlet);
  }
  return [...groups.values()].map((customer) => ({ ...customer, visit_count: customer.visits.length }));
}

function customerQuery(input = {}) {
  let mobile = typeof input.mobile === 'string' ? input.mobile.replace(/\D/g, '') : '';
  if (mobile.length === 12 && mobile.startsWith('91')) mobile = mobile.slice(2);
  // A supplied number always takes precedence; never fall back to a name for an incomplete number.
  if (mobile) return /^[6-9]\d{9}$/.test(mobile) ? { mobile } : null;
  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ').toLowerCase() : '';
  if (name.length < 3 || name.length > 80) return null;
  return { name: `${name.replace(/[!%_]/g, '!$&')}%` };
}

export function createLeadStore(filename) {
  const database = new DatabaseSync(filename);
  database.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      mobile TEXT NOT NULL,
      outlet TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  const columns = new Set(database.prepare('PRAGMA table_info(leads)').all().map(({ name }) => name));
  if (!columns.has('pax')) database.exec('ALTER TABLE leads ADD COLUMN pax INTEGER');
  if (!columns.has('visit_date')) database.exec('ALTER TABLE leads ADD COLUMN visit_date TEXT');
  if (!columns.has('table_number')) database.exec('ALTER TABLE leads ADD COLUMN table_number TEXT');
  if (!columns.has('lead_source')) database.exec('ALTER TABLE leads ADD COLUMN lead_source TEXT');
  database.exec('CREATE INDEX IF NOT EXISTS leads_mobile_idx ON leads (mobile)');

  // One conditional write keeps the check and insert atomic, including across SQLite connections.
  const insert = database.prepare(`INSERT INTO leads (name, mobile, outlet, pax, visit_date, table_number, lead_source)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE ? = 1 OR NOT EXISTS (
      SELECT 1 FROM leads WHERE mobile = ?
      AND COALESCE(visit_date, date(created_at, '+5 hours', '+30 minutes')) = ?
    )`);
  const listAll = database.prepare('SELECT id, name, mobile, outlet, pax, visit_date, table_number, lead_source, created_at FROM leads ORDER BY id DESC');
  const listOutlet = database.prepare('SELECT id, name, mobile, outlet, pax, visit_date, table_number, lead_source, created_at FROM leads WHERE outlet = ? ORDER BY id DESC');
  const countAll = database.prepare('SELECT COUNT(*) AS total FROM leads');
  const countOutlet = database.prepare('SELECT COUNT(*) AS total FROM leads WHERE outlet = ?');
  const summarizeDay = database.prepare(`SELECT outlet, COUNT(*) AS entries, SUM(COALESCE(pax, 1)) AS guests
    FROM leads
    WHERE COALESCE(visit_date, date(created_at, '+5 hours', '+30 minutes')) = ?
    GROUP BY outlet`);

  return {
    matchCustomers(input) {
      const query = customerQuery(input);
      if (!query) return [];
      const rows = query.mobile
        ? database.prepare('SELECT * FROM leads WHERE mobile = ?').all(query.mobile)
        : database.prepare("SELECT * FROM leads WHERE mobile IN (SELECT mobile FROM leads WHERE LOWER(name) LIKE ? ESCAPE '!' GROUP BY mobile ORDER BY MAX(id) DESC LIMIT 8)").all(query.name);
      return customerGroups(rows);
    },
    add(input) {
      const lead = normalizeLead(input);
      const result = insert.run(lead.name, lead.mobile, lead.outlet, lead.pax, lead.visit_date, lead.table_number, lead.lead_source,
        lead.pax, lead.mobile, lead.visit_date);
      if (!result.changes) throw sameDayGroupDuplicate();
      return { id: Number(result.lastInsertRowid), ...lead };
    },
    list({ outlet } = {}) {
      checkedOutlet(outlet);
      return outlet ? listOutlet.all(outlet) : listAll.all();
    },
    count({ outlet } = {}) {
      checkedOutlet(outlet);
      return Number((outlet ? countOutlet.get(outlet) : countAll.get()).total);
    },
    dailySummary(date) {
      const rows = new Map(summarizeDay.all(date).map((row) => [row.outlet, row]));
      return OUTLETS.map((venue) => ({
        venue,
        entries: Number(rows.get(venue)?.entries || 0),
        guests: Number(rows.get(venue)?.guests || 0),
      }));
    },
    close() {
      database.close();
    },
  };
}

export async function createPostgresLeadStore(connectionString, PoolClass = Pool) {
  const pool = new PoolClass({ connectionString });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS leads (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      mobile TEXT NOT NULL,
      outlet TEXT NOT NULL,
      pax INTEGER,
      visit_date DATE,
      table_number TEXT,
      lead_source TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query('ALTER TABLE leads ADD COLUMN IF NOT EXISTS pax INTEGER; ALTER TABLE leads ADD COLUMN IF NOT EXISTS visit_date DATE; ALTER TABLE leads ADD COLUMN IF NOT EXISTS table_number TEXT; ALTER TABLE leads ADD COLUMN IF NOT EXISTS lead_source TEXT;');
  await pool.query('CREATE INDEX IF NOT EXISTS leads_mobile_idx ON leads (mobile)');

  function dateOnly(value) {
    if (!(value instanceof Date)) return value;
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function leadFromRow(row) {
    return {
      ...row,
      id: Number(row.id),
      visit_date: dateOnly(row.visit_date),
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };
  }

  return {
    async matchCustomers(input) {
      const query = customerQuery(input);
      if (!query) return [];
      const { rows } = query.mobile
        ? await pool.query('SELECT * FROM leads WHERE mobile = $1', [query.mobile])
        : await pool.query("SELECT * FROM leads WHERE mobile IN (SELECT mobile FROM leads WHERE LOWER(name) LIKE $1 ESCAPE '!' GROUP BY mobile ORDER BY MAX(id) DESC LIMIT 8)", [query.name]);
      return customerGroups(rows.map(leadFromRow));
    },
    async add(input) {
      const lead = normalizeLead(input);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Lock solo visits too: a concurrent group entry must see whichever visit saves first.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${lead.mobile}:${lead.visit_date}`]);
        if (lead.pax > 1) {
          const existing = await client.query(`SELECT 1 FROM leads WHERE mobile = $1
            AND COALESCE(visit_date, (created_at AT TIME ZONE 'Asia/Kolkata')::date) = $2::date LIMIT 1`,
          [lead.mobile, lead.visit_date]);
          if (existing.rows.length) throw sameDayGroupDuplicate();
        }
        const { rows } = await client.query(
          'INSERT INTO leads (name, mobile, outlet, pax, visit_date, table_number, lead_source) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
          [lead.name, lead.mobile, lead.outlet, lead.pax, lead.visit_date, lead.table_number, lead.lead_source],
        );
        await client.query('COMMIT');
        return { id: Number(rows[0].id), ...lead };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async list({ outlet } = {}) {
      checkedOutlet(outlet);
      const { rows } = outlet
        ? await pool.query('SELECT id, name, mobile, outlet, pax, visit_date, table_number, lead_source, created_at FROM leads WHERE outlet = $1 ORDER BY id DESC', [outlet])
        : await pool.query('SELECT id, name, mobile, outlet, pax, visit_date, table_number, lead_source, created_at FROM leads ORDER BY id DESC');
      return rows.map(leadFromRow);
    },
    async count({ outlet } = {}) {
      checkedOutlet(outlet);
      const { rows } = outlet
        ? await pool.query('SELECT COUNT(*) AS total FROM leads WHERE outlet = $1', [outlet])
        : await pool.query('SELECT COUNT(*) AS total FROM leads');
      return Number(rows[0].total);
    },
    async dailySummary(date) {
      const { rows } = await pool.query(`SELECT outlet, COUNT(*) AS entries, SUM(COALESCE(pax, 1)) AS guests
        FROM leads
        WHERE COALESCE(visit_date, (created_at AT TIME ZONE 'Asia/Kolkata')::date) = $1::date
        GROUP BY outlet`, [date]);
      const byOutlet = new Map(rows.map((row) => [row.outlet, row]));
      return OUTLETS.map((venue) => ({
        venue,
        entries: Number(byOutlet.get(venue)?.entries || 0),
        guests: Number(byOutlet.get(venue)?.guests || 0),
      }));
    },
    close() {
      return pool.end();
    },
  };
}
