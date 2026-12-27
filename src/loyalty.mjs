import { randomUUID } from 'node:crypto';

import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

import { OUTLETS } from './domain.mjs';
import { normalizeMobile } from './feedback.mjs';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

export const DEFAULT_SCOPE = '__default__';

export const SETTING_FIELDS = ['rupeesPerPoint', 'pointValueRupees', 'minRedeemPoints', 'redeemStepPoints', 'expiryMonths', 'offerDiscount', 'offerDrink', 'offerMessage'];

export const DEFAULT_OFFER_MESSAGE = 'Hi {name}, thank you for the feedback at {outlet}. As promised, your next visit comes with {discount} and {drink}. Show this message at the table and we will take care of it.';

// The programme rules. These are only the starting point: the dashboard stores its own copy.
export function loyaltyRules(env = process.env) {
  const num = (name, fallback) => {
    const value = Number(env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    rupeesPerPoint: num('LOYALTY_RUPEES_PER_POINT', 100),
    pointValueRupees: num('LOYALTY_POINT_VALUE_RUPEES', 1),
    minRedeemPoints: num('LOYALTY_MIN_REDEEM_POINTS', 100),
    redeemStepPoints: num('LOYALTY_REDEEM_STEP_POINTS', 100),
    expiryMonths: num('LOYALTY_EXPIRY_MONTHS', 12),
    offerDiscount: String(env.LOYALTY_OFFER_DISCOUNT || '10% off your bill'),
    offerDrink: String(env.LOYALTY_OFFER_DRINK || 'a complimentary drink'),
    offerMessage: String(env.LOYALTY_OFFER_MESSAGE || DEFAULT_OFFER_MESSAGE),
  };
}

export function pointsForBill(billAmount, settings = loyaltyRules()) {
  const bill = Number(billAmount);
  if (!Number.isFinite(bill) || bill <= 0) return 0;
  return Math.floor(bill / settings.rupeesPerPoint);
}

// What the dashboard may change. Anything else is ignored.
export function validateSettings(input, base = loyaltyRules()) {
  const settings = { ...base };
  const positive = (key, label, { min = 1, max = 100000, integer = false } = {}) => {
    if (input[key] === undefined || input[key] === null || input[key] === '') return;
    const value = Number(input[key]);
    if (!Number.isFinite(value) || value < min || value > max) fail(`${label} must be between ${min} and ${max}.`);
    if (integer && !Number.isInteger(value)) fail(`${label} must be a whole number.`);
    settings[key] = value;
  };
  positive('rupeesPerPoint', 'Rupees per point', { min: 1, max: 100000 });
  positive('pointValueRupees', 'Value of one point', { min: 1, max: 1000 });
  positive('minRedeemPoints', 'Minimum redemption', { min: 1, max: 100000, integer: true });
  positive('redeemStepPoints', 'Redemption step', { min: 1, max: 100000, integer: true });
  positive('expiryMonths', 'Expiry in months', { min: 1, max: 120, integer: true });
  const text = (key, label, max) => {
    if (input[key] === undefined) return;
    const value = String(input[key] ?? '').trim();
    if (!value) fail(`${label} cannot be empty.`);
    if (value.length > max) fail(`${label} must be under ${max} characters.`);
    settings[key] = value;
  };
  text('offerDiscount', 'The discount line', 120);
  text('offerDrink', 'The complimentary item line', 120);
  text('offerMessage', 'The offer message', 600);
  if (settings.minRedeemPoints % settings.redeemStepPoints !== 0) {
    fail('The minimum redemption must be a multiple of the redemption step.');
  }
  return settings;
}

export function validateGuest(input) {
  const name = String(input.name || '').trim();
  if (!name) fail('Please enter the guest name.');
  if (name.length > 80) fail('Name must be under 80 characters.');
  const mobile = normalizeMobile(input.mobile);
  if (!mobile) fail('Enter a valid 10-digit mobile number.');
  const birthday = String(input.birthday || '').trim();
  if (birthday) {
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(birthday) ? new Date(`${birthday}T00:00:00Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== birthday) fail('Enter a valid birthday.');
    if (parsed.getUTCFullYear() < 1900 || parsed.getTime() > Date.now()) fail('Enter a valid birthday.');
  }
  const outlet = String(input.outlet || '').trim();
  if (outlet && !OUTLETS.includes(outlet)) fail('Choose an available outlet.');
  return { name, mobile, birthday: birthday || null, outlet: outlet || null };
}

export function validateVisit(input) {
  const mobile = normalizeMobile(input.mobile);
  if (!mobile) fail('Enter the guest mobile number.');
  const outlet = String(input.outlet || '').trim();
  if (!OUTLETS.includes(outlet)) fail('Choose the outlet.');
  const rawBill = input.bill_amount;
  const billAmount = rawBill === undefined || rawBill === null || rawBill === '' ? null : Number(rawBill);
  if (billAmount !== null && (!Number.isFinite(billAmount) || billAmount < 0 || billAmount > 1000000)) fail('Enter a valid bill amount.');
  const note = String(input.note || '').trim().slice(0, 200);
  return { mobile, outlet, bill_amount: billAmount, note };
}

export function validateRedemption(input, settings = loyaltyRules()) {
  const mobile = normalizeMobile(input.mobile);
  if (!mobile) fail('Enter the guest mobile number.');
  const outlet = String(input.outlet || '').trim();
  if (!OUTLETS.includes(outlet)) fail('Choose the outlet.');
  const points = Number(input.points);
  if (!Number.isInteger(points) || points <= 0) fail('Enter the points to redeem.');
  if (points < settings.minRedeemPoints) fail(`The smallest redemption is ${settings.minRedeemPoints} points.`);
  if (points % settings.redeemStepPoints !== 0) fail(`Redeem in steps of ${settings.redeemStepPoints} points.`);
  const note = String(input.note || '').trim().slice(0, 200);
  return { mobile, outlet, points, note };
}

// Placeholders: {name} {outlet} {discount} {drink}.
export function renderOfferMessage(template, { name, outlet, discount, drink }) {
  const guest = name ? String(name).trim().split(/\s+/)[0] : 'there';
  return String(template || DEFAULT_OFFER_MESSAGE)
    .replaceAll('{name}', guest)
    .replaceAll('{outlet}', outlet || 'us')
    .replaceAll('{discount}', discount || '')
    .replaceAll('{drink}', drink || '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function offerMessage({ name, outlet }, settings = loyaltyRules()) {
  return renderOfferMessage(settings.offerMessage, {
    name, outlet, discount: settings.offerDiscount, drink: settings.offerDrink,
  });
}

export function createLoyaltyStore({ databasePath, connectionString, env = process.env }) {
  const sqlite = connectionString ? null : new DatabaseSync(databasePath);
  const pool = connectionString ? new pg.Pool({ connectionString }) : null;
  const base = loyaltyRules(env);
  const schema = `
    CREATE TABLE IF NOT EXISTS loyalty_guests (
      id TEXT PRIMARY KEY,
      mobile TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      birthday TEXT,
      outlet TEXT,
      source TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS loyalty_events (
      id TEXT PRIMARY KEY,
      guest_id TEXT NOT NULL,
      outlet TEXT,
      kind TEXT NOT NULL,
      bill_amount DOUBLE PRECISION,
      points INTEGER NOT NULL,
      code TEXT,
      note TEXT,
      staff_scope TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT
    );
    CREATE TABLE IF NOT EXISTS loyalty_offers (
      id TEXT PRIMARY KEY,
      guest_id TEXT,
      mobile TEXT NOT NULL,
      name TEXT,
      outlet TEXT,
      message TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      sent_at TEXT
    );
    CREATE TABLE IF NOT EXISTS loyalty_settings (
      scope TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS loyalty_events_guest_idx ON loyalty_events (guest_id);
    CREATE INDEX IF NOT EXISTS loyalty_events_outlet_idx ON loyalty_events (outlet);
    CREATE INDEX IF NOT EXISTS loyalty_offers_status_idx ON loyalty_offers (status);
    CREATE INDEX IF NOT EXISTS loyalty_offers_mobile_idx ON loyalty_offers (mobile);
  `;
  const ready = pool ? pool.query(schema) : Promise.resolve(sqlite.exec(schema));
  // A removed guest keeps the record, the points and the history, so the super admin can restore them.
  const migrated = (async () => {
    await ready;
    if (pool) {
      await pool.query('ALTER TABLE loyalty_guests ADD COLUMN IF NOT EXISTS deleted_at TEXT; ALTER TABLE loyalty_guests ADD COLUMN IF NOT EXISTS deleted_by TEXT; ALTER TABLE loyalty_guests ADD COLUMN IF NOT EXISTS delete_reason TEXT;');
      return;
    }
    const columns = new Set(sqlite.prepare('PRAGMA table_info(loyalty_guests)').all().map((column) => column.name));
    if (!columns.has('deleted_at')) sqlite.exec('ALTER TABLE loyalty_guests ADD COLUMN deleted_at TEXT');
    if (!columns.has('deleted_by')) sqlite.exec('ALTER TABLE loyalty_guests ADD COLUMN deleted_by TEXT');
    if (!columns.has('delete_reason')) sqlite.exec('ALTER TABLE loyalty_guests ADD COLUMN delete_reason TEXT');
  })();
  async function q(sql, args = []) {
    await migrated;
    return pool ? (await pool.query(sql, args)).rows : sqlite.prepare(sql.replace(/\$\d+/g, '?')).all(...args);
  }
  const now = () => new Date().toISOString();
  // Visit and enrolment dates are read on the outlet's clock, not the server's.
  const istDay = (value) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));

  async function storedSettings(scope) {
    const rows = await q('SELECT payload FROM loyalty_settings WHERE scope = $1', [scope]);
    if (!rows.length) return null;
    try { return JSON.parse(rows[0].payload); } catch { return null; }
  }

  // Outlet settings win over the group default, which wins over the built-in starting point.
  async function settingsFor(outlet) {
    const shared = await storedSettings(DEFAULT_SCOPE);
    const own = outlet ? await storedSettings(outlet) : null;
    return { ...base, ...(shared || {}), ...(own || {}) };
  }

  // Only the fields the dashboard actually sets are stored, so an outlet row keeps inheriting the rest.
  async function saveSettings(scope, input) {
    const key = scope || DEFAULT_SCOPE;
    if (key !== DEFAULT_SCOPE && !OUTLETS.includes(key)) fail('Choose an available outlet.');
    const effective = await settingsFor(key === DEFAULT_SCOPE ? null : key);
    const merged = validateSettings(input, effective);
    const patch = { ...((await storedSettings(key)) || {}) };
    for (const field of SETTING_FIELDS) {
      if (input[field] !== undefined && input[field] !== null && input[field] !== '') patch[field] = merged[field];
    }
    await q(`INSERT INTO loyalty_settings (scope, payload, updated_at) VALUES ($1,$2,$3)
      ON CONFLICT (scope) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
      [key, JSON.stringify(patch), now()]);
    return { scope: key, settings: merged };
  }

  async function settingsOverview(outlets) {
    const result = { default: await settingsFor(null), outlets: {} };
    for (const outlet of outlets) {
      const own = await storedSettings(outlet);
      result.outlets[outlet] = { settings: await settingsFor(outlet), customised: Boolean(own) };
    }
    return result;
  }

  // Expired points are simply not counted, so the oldest points are always the first to go.
  const balanceSql = `SELECT COALESCE(SUM(CASE WHEN points < 0 OR expires_at IS NULL OR expires_at > $1 THEN points ELSE 0 END), 0) AS balance
    FROM loyalty_events WHERE guest_id = $2`;

  async function balanceOf(guestId) {
    const rows = await q(balanceSql, [now(), guestId]);
    return Number(rows[0]?.balance || 0);
  }

  async function visitCount(guestId) {
    const rows = await q("SELECT COUNT(*) AS visits FROM loyalty_events WHERE guest_id = $1 AND kind = 'visit'", [guestId]);
    return Number(rows[0]?.visits || 0);
  }

  async function byMobile(mobile) {
    const rows = await q('SELECT * FROM loyalty_guests WHERE mobile = $1', [mobile]);
    return rows[0] || null;
  }

  async function upsertGuest({ name, mobile, birthday, outlet, source = 'staff' }) {
    const existing = await byMobile(mobile);
    const at = now();
    if (existing) {
      // A guest who checks in again is back in the programme, so a removal is lifted by a real visit.
      await q('UPDATE loyalty_guests SET name = $1, birthday = $2, outlet = $3, updated_at = $4, deleted_at = NULL, deleted_by = NULL, delete_reason = NULL WHERE id = $5', [
        name || existing.name, birthday || existing.birthday || null, outlet || existing.outlet || null, at, existing.id,
      ]);
      return byMobile(mobile);
    }
    const id = randomUUID();
    await q('INSERT INTO loyalty_guests (id, mobile, name, birthday, outlet, source, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, mobile, name, birthday || null, outlet || null, source, at, at]);
    return byMobile(mobile);
  }

  async function guestDetail(mobile) {
    const guest = await byMobile(mobile);
    if (!guest || guest.deleted_at) return null;
    const events = await q('SELECT * FROM loyalty_events WHERE guest_id = $1 ORDER BY created_at DESC LIMIT 50', [guest.id]);
    const offers = await q('SELECT * FROM loyalty_offers WHERE guest_id = $1 ORDER BY created_at DESC LIMIT 10', [guest.id]);
    return {
      guest: { ...guest, points: await balanceOf(guest.id), visits: await visitCount(guest.id) },
      events: events.map((event) => ({ ...event, points: Number(event.points), bill_amount: event.bill_amount === null ? null : Number(event.bill_amount) })),
      offers,
      settings: await settingsFor(guest.outlet),
    };
  }

  async function logVisit(input, staffScope = 'staff') {
    const data = validateVisit(input);
    const guest = await byMobile(data.mobile);
    if (!guest) fail('That number is not in the loyalty list yet. Add the guest first.', 404);
    const settings = await settingsFor(data.outlet);
    const at = now();
    const points = pointsForBill(data.bill_amount, settings);
    const expiry = new Date(at);
    expiry.setMonth(expiry.getMonth() + settings.expiryMonths);
    await q('INSERT INTO loyalty_events (id, guest_id, outlet, kind, bill_amount, points, note, staff_scope, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [randomUUID(), guest.id, data.outlet, 'visit', data.bill_amount, points, data.note || null, staffScope, at, points > 0 ? expiry.toISOString() : null]);
    return { guest: { ...guest, points: await balanceOf(guest.id), visits: await visitCount(guest.id) }, awarded: points, settings };
  }

  async function redeem(input, staffScope = 'staff') {
    const data = validateVisit(input);
    const guest = await byMobile(data.mobile);
    if (!guest) fail('That number is not in the loyalty list yet.', 404);
    const settings = await settingsFor(data.outlet);
    const checked = validateRedemption(input, settings);
    const balance = await balanceOf(guest.id);
    if (balance < checked.points) fail(`That guest has ${balance} points, which is less than ${checked.points}.`);
    const at = now();
    const code = `LV-${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
    const note = [checked.note, `redeemed at ${checked.outlet}`].filter(Boolean).join(' · ').slice(0, 200);
    await q('INSERT INTO loyalty_events (id, guest_id, outlet, kind, bill_amount, points, code, note, staff_scope, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [randomUUID(), guest.id, checked.outlet, 'redeem', null, -checked.points, code, note, staffScope, at, null]);
    return {
      guest: { ...guest, points: await balanceOf(guest.id), visits: await visitCount(guest.id) },
      code, redeemed: checked.points, valueRupees: checked.points * settings.pointValueRupees, settings,
    };
  }

  async function queueOffer({ guest, outlet }) {
    if (!guest) return null;
    const open = await q("SELECT id FROM loyalty_offers WHERE mobile = $1 AND status = 'pending' LIMIT 1", [guest.mobile]);
    if (open.length) return null;
    const settings = await settingsFor(outlet || guest.outlet);
    const at = now();
    const message = offerMessage({ name: guest.name, outlet: outlet || guest.outlet }, settings);
    const id = randomUUID();
    await q('INSERT INTO loyalty_offers (id, guest_id, mobile, name, outlet, message, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, guest.id, guest.mobile, guest.name, outlet || guest.outlet || null, message, 'pending', at]);
    return { id, mobile: guest.mobile, name: guest.name, outlet: outlet || guest.outlet || null, message, status: 'pending', created_at: at };
  }

  async function markOfferSent(id) {
    const at = now();
    await q("UPDATE loyalty_offers SET status = 'sent', sent_at = $1 WHERE id = $2", [at, id]);
    const rows = await q('SELECT * FROM loyalty_offers WHERE id = $1', [id]);
    return rows[0] || null;
  }

  async function listGuests(outlets, { from = '', to = '' } = {}) {
    const at = now();
    const guests = await q('SELECT * FROM loyalty_guests WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 2000');
    const totals = await q(`SELECT guest_id,
        COALESCE(SUM(CASE WHEN points < 0 OR expires_at IS NULL OR expires_at > $1 THEN points ELSE 0 END), 0) AS balance,
        SUM(CASE WHEN kind = 'visit' THEN 1 ELSE 0 END) AS visits,
        MAX(CASE WHEN kind = 'visit' THEN created_at END) AS last_visit
      FROM loyalty_events GROUP BY guest_id`, [at]);
    const places = await q('SELECT DISTINCT guest_id, outlet FROM loyalty_events');
    const byGuest = new Map(totals.map((row) => [row.guest_id, row]));
    const outletsByGuest = new Map();
    for (const row of places) {
      if (!row.outlet) continue;
      if (!outletsByGuest.has(row.guest_id)) outletsByGuest.set(row.guest_id, new Set());
      outletsByGuest.get(row.guest_id).add(row.outlet);
    }
    const wanted = new Set(outlets);
    const ranged = Boolean(from || to);
    const inRange = (value) => {
      if (!ranged || !value) return false;
      const day = istDay(value);
      return (!from || day >= from) && (!to || day <= to);
    };
    return guests
      .map((guest) => {
        const totalsRow = byGuest.get(guest.id) || {};
        const visited = outletsByGuest.get(guest.id) ? [...outletsByGuest.get(guest.id)] : [];
        return {
          ...guest,
          points: Number(totalsRow.balance || 0),
          visits: Number(totalsRow.visits || 0),
          last_visit: totalsRow.last_visit || null,
          outlets: guest.outlet && !visited.includes(guest.outlet) ? [guest.outlet, ...visited] : visited,
        };
      })
      .filter((guest) => guest.outlets.some((outlet) => wanted.has(outlet)))
      // A chosen date range keeps the guests who joined or visited inside it.
      .filter((guest) => !ranged || inRange(guest.last_visit) || inRange(guest.created_at))
      .sort((a, b) => String(b.last_visit || b.updated_at).localeCompare(String(a.last_visit || a.updated_at)));
  }

  // Counts for the chosen range: visits logged and guests enrolled inside it.
  async function activitySummary(outlets, { from = '', to = '' } = {}) {
    const wanted = new Set(outlets);
    const ranged = Boolean(from || to);
    const inRange = (value) => {
      if (!ranged) return true;
      const day = istDay(value);
      return (!from || day >= from) && (!to || day <= to);
    };
    const guests = await q('SELECT id, outlet, created_at FROM loyalty_guests');
    const events = await q('SELECT guest_id, outlet, kind, created_at FROM loyalty_events');
    const guestById = new Map(guests.map((guest) => [guest.id, guest]));
    let visits = 0;
    let redemptions = 0;
    for (const event of events) {
      const outlet = event.outlet || guestById.get(event.guest_id)?.outlet;
      if (!outlet || !wanted.has(outlet) || !inRange(event.created_at)) continue;
      if (event.kind === 'visit') visits += 1;
      if (event.kind === 'redeem') redemptions += 1;
    }
    const enrolled = guests.filter((guest) => guest.outlet && wanted.has(guest.outlet) && inRange(guest.created_at)).length;
    return { visits, redemptions, enrolled };
  }

  // Everyone in the guest ledger belongs in the programme: a walk-in is a known guest with a number.
  async function importLeads(leads) {
    let added = 0;
    let known = 0;
    let skipped = 0;
    for (const lead of leads || []) {
      const mobile = normalizeMobile(lead.mobile);
      if (!mobile) { skipped += 1; continue; }
      const existing = await byMobile(mobile);
      if (existing) { known += 1; continue; }
      await upsertGuest({ name: lead.name, mobile, outlet: lead.outlet, source: 'lead' });
      added += 1;
    }
    return { added, known, skipped, total: (leads || []).length };
  }

  // Pending offers follow whatever the dashboard says now, so an edited offer applies to the queue too.
  async function pendingOffers(outlets) {
    const wanted = new Set(outlets);
    const rows = await q("SELECT * FROM loyalty_offers WHERE status = 'pending' ORDER BY created_at DESC LIMIT 500");
    const filtered = rows.filter((row) => !row.outlet || wanted.has(row.outlet));
    return Promise.all(filtered.map(async (row) => ({
      ...row,
      message: offerMessage({ name: row.name, outlet: row.outlet }, await settingsFor(row.outlet)),
    })));
  }

  // One row per guest for the Google Sheet: balances, visits, last visit, opt-in and offer state.
  async function sheetRows({ mobile } = {}) {
    const at = now();
    const guests = mobile
      ? await q('SELECT * FROM loyalty_guests WHERE mobile = $1 AND deleted_at IS NULL', [mobile])
      : await q('SELECT * FROM loyalty_guests WHERE deleted_at IS NULL ORDER BY created_at ASC LIMIT 5000');
    if (!guests.length) return [];
    const events = await q('SELECT guest_id, outlet, kind, bill_amount, points, created_at, expires_at FROM loyalty_events ORDER BY created_at ASC');
    const offers = await q('SELECT mobile, status, created_at, sent_at FROM loyalty_offers ORDER BY created_at ASC');
    const byGuest = new Map();
    for (const event of events) {
      if (!byGuest.has(event.guest_id)) byGuest.set(event.guest_id, { balance: 0, visits: 0, lastVisit: null, outlets: new Set() });
      const entry = byGuest.get(event.guest_id);
      const points = Number(event.points);
      const expired = event.expires_at && event.expires_at <= at && points > 0;
      if (!expired) entry.balance += points;
      if (event.kind === 'visit') {
        entry.visits += 1;
        if (!entry.lastVisit || String(event.created_at) > String(entry.lastVisit.created_at)) entry.lastVisit = event;
      }
      if (event.outlet) entry.outlets.add(event.outlet);
    }
    const offerByMobile = new Map();
    for (const offer of offers) {
      const entry = offerByMobile.get(offer.mobile) || { latest: null, pending: false };
      if (!entry.latest || String(offer.created_at) >= String(entry.latest.created_at)) entry.latest = offer;
      if (offer.status === 'pending') entry.pending = true;
      offerByMobile.set(offer.mobile, entry);
    }
    return Promise.all(guests.map(async (guest) => {
      const entry = byGuest.get(guest.id) || { balance: 0, visits: 0, lastVisit: null, outlets: new Set() };
      const outlets = [...entry.outlets];
      if (guest.outlet && !outlets.includes(guest.outlet)) outlets.unshift(guest.outlet);
      const offer = offerByMobile.get(guest.mobile) || { latest: null, pending: false };
      const settings = await settingsFor(guest.outlet || outlets[0] || null);
      return {
        name: guest.name,
        mobile: guest.mobile,
        birthday: guest.birthday || '',
        outlets,
        visits: entry.visits,
        points: entry.balance,
        pointValueRupees: settings.pointValueRupees,
        last_visit_at: entry.lastVisit ? entry.lastVisit.created_at : '',
        last_visit_amount: entry.lastVisit && entry.lastVisit.bill_amount !== null ? Number(entry.lastVisit.bill_amount) : '',
        opted_in_at: guest.created_at,
        offer_status: offer.latest ? offer.latest.status : 'none',
        offer_sent_at: offer.latest && offer.latest.sent_at ? offer.latest.sent_at : '',
        due_offer: offer.pending,
      };
    }));
  }

  // Removing a guest hides them everywhere and keeps the row; restoring puts them back as they were.
  async function removeGuest(mobile, { actor = '', reason = '' } = {}) {
    const guest = await byMobile(mobile);
    if (!guest || guest.deleted_at) return null;
    const at = now();
    await q('UPDATE loyalty_guests SET deleted_at = $1, deleted_by = $2, delete_reason = $3, updated_at = $4 WHERE id = $5',
      [at, actor, String(reason || '').slice(0, 200), at, guest.id]);
    return byMobile(mobile);
  }

  async function restoreGuest(mobile, { actor = '' } = {}) {
    const guest = await byMobile(mobile);
    if (!guest || !guest.deleted_at) return null;
    await q('UPDATE loyalty_guests SET deleted_at = NULL, deleted_by = NULL, delete_reason = NULL, updated_at = $1 WHERE id = $2', [now(), guest.id]);
    return byMobile(mobile);
  }

  async function listDeletedGuests(outlets) {
    const wanted = new Set(outlets);
    const rows = await q('SELECT * FROM loyalty_guests WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 200');
    return rows
      .filter((guest) => !guest.outlet || wanted.has(guest.outlet))
      .map((guest) => ({ name: guest.name, mobile: guest.mobile, outlet: guest.outlet, deleted_at: guest.deleted_at, deleted_by: guest.deleted_by, delete_reason: guest.delete_reason }));
  }

  async function summaryRows() {
    const guests = await q('SELECT id, outlet, created_at FROM loyalty_guests WHERE deleted_at IS NULL');
    const events = await q('SELECT guest_id, outlet, kind, points, created_at FROM loyalty_events');
    return {
      guests: guests.map((g) => ({ id: g.id, outlet: g.outlet, created_at: g.created_at })),
      events: events.map((e) => ({ guest_id: e.guest_id, outlet: e.outlet, kind: e.kind, points: Number(e.points) || 0, created_at: e.created_at })),
    };
  }

  return {
    settingsFor,
    summaryRows,
    removeGuest,
    restoreGuest,
    listDeletedGuests,
    saveSettings,
    settingsOverview,
    guestDetail,
    upsertGuest,
    logVisit,
    redeem,
    queueOffer,
    markOfferSent,
    listGuests,
    activitySummary,
    importLeads,
    pendingOffers,
    sheetRows,
    async close() { await ready; if (pool) await pool.end(); else sqlite.close(); },
  };
}
