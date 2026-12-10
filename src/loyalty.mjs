import { randomUUID } from 'node:crypto';

import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

import { OUTLETS } from './domain.mjs';
import { normalizeMobile } from './feedback.mjs';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

// The programme rules. Every number here can be changed with an environment variable.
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
  };
}

export function pointsForBill(billAmount, rules = loyaltyRules()) {
  const bill = Number(billAmount);
  if (!Number.isFinite(bill) || bill <= 0) return 0;
  return Math.floor(bill / rules.rupeesPerPoint);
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

export function validateVisit(input, rules = loyaltyRules()) {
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

export function validateRedemption(input, rules = loyaltyRules()) {
  const mobile = normalizeMobile(input.mobile);
  if (!mobile) fail('Enter the guest mobile number.');
  const outlet = String(input.outlet || '').trim();
  if (!OUTLETS.includes(outlet)) fail('Choose the outlet.');
  const points = Number(input.points);
  if (!Number.isInteger(points) || points <= 0) fail('Enter the points to redeem.');
  if (points < rules.minRedeemPoints) fail(`The smallest redemption is ${rules.minRedeemPoints} points.`);
  if (points % rules.redeemStepPoints !== 0) fail(`Redeem in steps of ${rules.redeemStepPoints} points.`);
  const note = String(input.note || '').trim().slice(0, 200);
  return { mobile, outlet, points, note };
}

// The WhatsApp message staff send by hand until a business number is available.
export function offerMessage({ name, outlet }, rules = loyaltyRules()) {
  const guest = name ? name.split(' ')[0] : 'there';
  return `Hi ${guest}, thank you for the feedback at ${outlet}. As promised, your next visit comes with ${rules.offerDiscount} and ${rules.offerDrink}. Show this message at the table and we will take care of it.`;
}

export function createLoyaltyStore({ databasePath, connectionString, env = process.env }) {
  const sqlite = connectionString ? null : new DatabaseSync(databasePath);
  const pool = connectionString ? new pg.Pool({ connectionString }) : null;
  const rules = loyaltyRules(env);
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
    CREATE INDEX IF NOT EXISTS loyalty_events_guest_idx ON loyalty_events (guest_id);
    CREATE INDEX IF NOT EXISTS loyalty_events_outlet_idx ON loyalty_events (outlet);
    CREATE INDEX IF NOT EXISTS loyalty_offers_status_idx ON loyalty_offers (status);
    CREATE INDEX IF NOT EXISTS loyalty_offers_mobile_idx ON loyalty_offers (mobile);
  `;
  const ready = pool ? pool.query(schema) : Promise.resolve(sqlite.exec(schema));
  async function q(sql, args = []) {
    await ready;
    return pool ? (await pool.query(sql, args)).rows : sqlite.prepare(sql.replace(/\$\d+/g, '?')).all(...args);
  }
  const now = () => new Date().toISOString();
  const expiryFrom = (from) => {
    const date = new Date(from);
    date.setMonth(date.getMonth() + rules.expiryMonths);
    return date.toISOString();
  };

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
      await q('UPDATE loyalty_guests SET name = $1, birthday = $2, outlet = $3, updated_at = $4 WHERE id = $5', [
        name || existing.name, birthday || existing.birthday || null, outlet || existing.outlet || null, at, existing.id,
      ]);
      return (await byMobile(mobile));
    }
    const id = randomUUID();
    await q('INSERT INTO loyalty_guests (id, mobile, name, birthday, outlet, source, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, mobile, name, birthday || null, outlet || null, source, at, at]);
    return byMobile(mobile);
  }

  async function guestDetail(mobile) {
    const guest = await byMobile(mobile);
    if (!guest) return null;
    const events = await q('SELECT * FROM loyalty_events WHERE guest_id = $1 ORDER BY created_at DESC LIMIT 50', [guest.id]);
    const offers = await q('SELECT * FROM loyalty_offers WHERE guest_id = $1 ORDER BY created_at DESC LIMIT 10', [guest.id]);
    return {
      guest: { ...guest, points: await balanceOf(guest.id), visits: await visitCount(guest.id) },
      events: events.map((event) => ({ ...event, points: Number(event.points), bill_amount: event.bill_amount === null ? null : Number(event.bill_amount) })),
      offers,
    };
  }

  async function logVisit(input, staffScope = 'staff') {
    const data = validateVisit(input, rules);
    const guest = await byMobile(data.mobile);
    if (!guest) fail('That number is not in the loyalty list yet. Add the guest first.', 404);
    const at = now();
    const points = pointsForBill(data.bill_amount, rules);
    await q('INSERT INTO loyalty_events (id, guest_id, outlet, kind, bill_amount, points, note, staff_scope, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [randomUUID(), guest.id, data.outlet, 'visit', data.bill_amount, points, data.note || null, staffScope, at, points > 0 ? expiryFrom(at) : null]);
    return { guest: { ...guest, points: await balanceOf(guest.id), visits: await visitCount(guest.id) }, awarded: points };
  }

  async function redeem(input, staffScope = 'staff') {
    const data = validateRedemption(input, rules);
    const guest = await byMobile(data.mobile);
    if (!guest) fail('That number is not in the loyalty list yet.', 404);
    const balance = await balanceOf(guest.id);
    if (balance < data.points) fail(`That guest has ${balance} points, which is less than ${data.points}.`);
    const at = now();
    const code = `LV-${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
    const note = [data.note, `redeemed at ${data.outlet}`].filter(Boolean).join(' · ').slice(0, 200);
    await q('INSERT INTO loyalty_events (id, guest_id, outlet, kind, bill_amount, points, code, note, staff_scope, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [randomUUID(), guest.id, data.outlet, 'redeem', null, -data.points, code, note, staffScope, at, null]);
    return { guest: { ...guest, points: await balanceOf(guest.id), visits: await visitCount(guest.id) }, code, redeemed: data.points, valueRupees: data.points * rules.pointValueRupees };
  }

  async function queueOffer({ guest, outlet }) {
    if (!guest) return null;
    const open = await q("SELECT id FROM loyalty_offers WHERE mobile = $1 AND status = 'pending' LIMIT 1", [guest.mobile]);
    if (open.length) return null;
    const at = now();
    const message = offerMessage({ name: guest.name, outlet: outlet || guest.outlet || 'us' }, rules);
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

  async function listGuests(outlets) {
    const at = now();
    const guests = await q('SELECT * FROM loyalty_guests ORDER BY updated_at DESC LIMIT 2000');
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
      .sort((a, b) => String(b.last_visit || b.updated_at).localeCompare(String(a.last_visit || a.updated_at)));
  }

  async function pendingOffers(outlets) {
    const wanted = new Set(outlets);
    const rows = await q("SELECT * FROM loyalty_offers WHERE status = 'pending' ORDER BY created_at DESC LIMIT 500");
    return rows.filter((row) => !row.outlet || wanted.has(row.outlet));
  }

  return {
    rules,
    guestDetail,
    upsertGuest,
    logVisit,
    redeem,
    queueOffer,
    markOfferSent,
    listGuests,
    pendingOffers,
    async close() { await ready; if (pool) await pool.end(); else sqlite.close(); },
  };
}
