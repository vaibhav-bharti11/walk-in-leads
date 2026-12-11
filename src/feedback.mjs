import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { VENUES } from './reservations.mjs';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export const FEEDBACK_VENUES = Object.keys(VENUES);

// Reviews are requested at this rating and above. Change with FEEDBACK_GOOGLE_MIN_RATING.
export const googleMinRating = () => Number(process.env.FEEDBACK_GOOGLE_MIN_RATING || 4);

// FEEDBACK_GOOGLE_REVIEW_URLS = {"basque":"https://search.google.com/local/writereview?placeid=...", ...}
const WRITE = 'https://search.google.com/local/writereview?placeid=';
// Verified public Google review links, used when the env var is not set.
export const DEFAULT_REVIEW_URLS = {
  basque: WRITE + 'ChIJ7RVSDqPXCDkRFObjj4gknRY',
  kampai: WRITE + 'ChIJl9ATbcAdDTkRnR8R1WyfpKA',
  'embassy-elan': WRITE + 'ChIJw_9xYUwjDTkRXGt8N6VUV90',
  'embassy-vk': WRITE + 'ChIJB2Lv0qwdDTkRWqwGtpjr2-8'
};
export function googleReviewUrl(venue, env = process.env) {
  try { const url = (env.FEEDBACK_GOOGLE_REVIEW_URLS ? JSON.parse(env.FEEDBACK_GOOGLE_REVIEW_URLS) : env === process.env ? DEFAULT_REVIEW_URLS : {})[venue]; return /^https:\/\//.test(url || '') ? url : null; }
  catch { return null; }
}

export function normalizeMobile(value) {
  let mobile = String(value || '').replace(/\D/g, '');
  if (mobile.length === 12 && mobile.startsWith('91')) mobile = mobile.slice(2);
  return /^[6-9]\d{9}$/.test(mobile) ? mobile : '';
}

// The Embassy outlets ask about the whole brand; the others ask about themselves.
const EMBASSY_VENUES = new Set(['embassy-vk', 'embassy-elan']);
export function visitedQuestion(venue) {
  return EMBASSY_VENUES.has(venue) ? 'Have you visited us or any of our other outlets before?' : 'Have you visited us before?';
}

export function validateFeedback(input) {
  if (!Object.hasOwn(VENUES, input.venue)) fail('Choose an available restaurant.');
  const part = (value, label) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 5) fail(`Rate the ${label} from 1 to 5.`);
    return n;
  };
  const hasParts = input.food_rating !== undefined || input.service_rating !== undefined;
  const food = hasParts ? part(input.food_rating, 'food') : null;
  const service = hasParts ? part(input.service_rating, 'service') : null;
  // Overall rating drives the Google review ask. With two questions it is the average rounded down.
  const rating = hasParts ? Math.floor((food + service) / 2) : Number(input.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail('Choose a rating from 1 to 5.');
  const comment = String(input.comment || '').trim();
  if (comment.length > 1000) fail('Feedback must be under 1000 characters.');
  const name = String(input.name || '').trim();
  if (!name) fail('Please enter your name.');
  if (name.length > 80) fail('Name must be under 80 characters.');
  // The number is no longer asked at first submission; it arrives with the discount opt-in.
  const rawMobile = String(input.mobile || '').trim();
  const mobile = rawMobile ? normalizeMobile(rawMobile) : '';
  if (rawMobile && !mobile) fail('Enter a valid 10-digit mobile number.');
  const visitedRaw = input.visited_before;
  const visited = typeof visitedRaw === 'boolean' ? visitedRaw
    : { yes: true, no: false }[String(visitedRaw ?? '').trim().toLowerCase()];
  if (typeof visited !== 'boolean') fail('Tell us whether you have visited us before.');
  if (!/^[a-zA-Z0-9-]{16,80}$/.test(input.request_id || '')) fail('Invalid request identifier. Refresh the page.');
  return { venue: input.venue, outlet: VENUES[input.venue].name, rating, ...(hasParts ? { food_rating: food, service_rating: service } : {}), comment, name, mobile, visited_before: visited };
}

// The discount opt-in collected after the feedback is submitted.
export function validateIncentive(input) {
  const name = String(input.name || '').trim();
  if (!name) fail('Please enter your name.');
  if (name.length > 80) fail('Name must be under 80 characters.');
  const mobile = normalizeMobile(input.mobile);
  if (!mobile) fail('Enter a valid 10-digit mobile number.');
  const birthday = String(input.birthday || '').trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(birthday) ? new Date(`${birthday}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== birthday) fail('Enter a valid birthday.');
  if (parsed.getUTCFullYear() < 1900 || parsed.getTime() > Date.now()) fail('Enter a valid birthday.');
  return { name, mobile, birthday };
}

// What the guest is allowed to see after submitting. Low ratings never get a review prompt.
export function guestOutcome(feedback, env = process.env) {
  const url = feedback.rating >= googleMinRating() ? googleReviewUrl(feedback.venue, env) : null;
  return url ? { askGoogleReview: true, googleReviewUrl: url } : { askGoogleReview: false };
}

export function createFeedbackStore({ databasePath, connectionString }) {
  const sqlite = connectionString ? null : new DatabaseSync(databasePath);
  const pool = connectionString ? new pg.Pool({ connectionString }) : null;
  const schema = 'CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, request_id TEXT UNIQUE, channel TEXT NOT NULL, venue TEXT, mobile TEXT, status TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL);';
  const ready = pool ? pool.query(schema) : Promise.resolve(sqlite.exec(schema));
  async function q(sql, args = []) {
    await ready;
    return pool ? (await pool.query(sql, args)).rows : sqlite.prepare(sql.replace(/\$\d+/g, '?')).all(...args);
  }
  const parse = (rows) => rows.map((row) => JSON.parse(row.payload));
  async function save(record) {
    record.updated_at = new Date().toISOString();
    await q('UPDATE feedback SET venue=$1, mobile=$2, status=$3, payload=$4, updated_at=$5 WHERE id=$6',
      [record.venue || null, record.mobile || null, record.status, JSON.stringify(record), record.updated_at, record.id]);
    return record;
  }
  async function getRecord(id) {
    const rows = await q('SELECT payload FROM feedback WHERE id=$1', [id]);
    return rows.length ? JSON.parse(rows[0].payload) : null;
  }
  async function insert(record, requestId = null) {
    record.created_at = record.updated_at = new Date().toISOString();
    await q('INSERT INTO feedback(id,request_id,channel,venue,mobile,status,payload,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [record.id, requestId, record.channel, record.venue || null, record.mobile || null, record.status, JSON.stringify(record), record.updated_at]);
    return record;
  }
  return {
    // Scan page submission. A repeated request_id returns the original entry.
    async submitForm(input, source = 'qr') {
      const data = validateFeedback(input);
      const old = await q('SELECT payload FROM feedback WHERE request_id=$1', [input.request_id]);
      if (old.length) return parse(old)[0];
      return insert({ id: randomUUID(), channel: source === 'qr' ? 'qr' : 'web', status: 'complete', ...data }, input.request_id);
    },
    async activeWhatsApp(mobile) {
      const rows = await q("SELECT payload FROM feedback WHERE channel='whatsapp' AND mobile=$1 AND status<>'complete' ORDER BY updated_at DESC LIMIT 1", [mobile]);
      const record = parse(rows)[0];
      // Abandoned conversations expire after 6 hours.
      return record && Date.now() - Date.parse(record.updated_at) < 6 * 3600 * 1000 ? record : null;
    },
    startWhatsApp: (mobile, venue) => insert({ id: randomUUID(), channel: 'whatsapp', status: venue ? 'awaiting_rating' : 'awaiting_venue', mobile,
      venue: venue || null, outlet: venue ? VENUES[venue].name : null, rating: null, comment: '', name: '' }),
    save,
    async hasWhatsAppMessage(messageId) {
      const rows = await q('SELECT id FROM feedback WHERE id=$1', ['wamid:' + messageId]);
      return rows.length > 0;
    },
    markWhatsAppMessage: (messageId) => insert({ id: 'wamid:' + messageId, channel: 'whatsapp-seen', status: 'complete' }),
    get: getRecord,
    async list(outlets) {
      const rows = parse(await q("SELECT payload FROM feedback WHERE channel<>'whatsapp-seen' AND status='complete' LIMIT 500"));
      // Newest visit first; the discount opt-in updates the row, so order on the visit date, not updated_at.
      return rows
        .filter((row) => outlets.includes(row.outlet))
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    },
    // Deleted reviews are kept, not erased, so a wrong delete can be undone.
    async listDeleted(outlets) {
      const rows = parse(await q("SELECT payload FROM feedback WHERE status='deleted' LIMIT 200"));
      return rows
        .filter((row) => outlets.includes(row.outlet))
        .sort((a, b) => String(b.deleted_at || '').localeCompare(String(a.deleted_at || '')));
    },
    async remove(id, { actor = '', reason = '' } = {}) {
      const record = await getRecord(id);
      if (!record || record.status !== 'complete') return null;
      record.status = 'deleted';
      record.deleted_at = new Date().toISOString();
      record.deleted_by = actor;
      record.delete_reason = reason;
      await save(record);
      return record;
    },
    async restore(id, { actor = '' } = {}) {
      const record = await getRecord(id);
      if (!record || record.status !== 'deleted') return null;
      record.status = 'complete';
      record.restored_at = new Date().toISOString();
      record.restored_by = actor;
      delete record.deleted_at;
      delete record.deleted_by;
      delete record.delete_reason;
      await save(record);
      return record;
    },
    async close() { await ready; if (pool) await pool.end(); else sqlite.close(); },
  };
}
