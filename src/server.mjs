import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { OUTLETS, createLeadStore, createPostgresLeadStore, escapeCsvCell, customerGroups } from './domain.mjs';
import { appendToGoogleSheet, ensureSheetTab, FEEDBACK_OPTIN_HEADERS, feedbackOptInToSheetRow, LOYALTY_SHEET_DEFAULT_NAME, shouldWriteFeedbackHeaders, syncLeadToGoogleSheets, syncLoyaltyRows } from './sheets.mjs';
import { createReservationStore, indiaDate, VENUES } from './reservations.mjs';
import { createFeedbackStore, guestOutcome, normalizeMobile, validateIncentive, visitedQuestion } from './feedback.mjs';
import { createLoyaltyStore } from './loyalty.mjs';
import { createWhatsAppSender, handleWebhook, verifySignature } from './feedback-whatsapp.mjs';
import { CONTRACT_VERSION, buildSnapshotDays } from './central.mjs';
import { createNotifier } from './central-notify.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BODY_LIMIT = 16 * 1024;
const SESSION_AGE_SECONDS = 8 * 60 * 60;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 5;
const STATIC_FILES = new Map([
  ['/reserve', ['public/reserve.html', 'text/html; charset=utf-8']],
  ['/reserve.js', ['public/reserve.js', 'text/javascript; charset=utf-8']],
  ['/reserve-model.js', ['public/reserve-model.js', 'text/javascript; charset=utf-8']],
  ['/reservations.css', ['public/reservations.css', 'text/css; charset=utf-8']],
  ['/reservation-panel.js', ['public/reservation-panel.js', 'text/javascript; charset=utf-8']],
  ['/feedback', ['public/feedback.html', 'text/html; charset=utf-8']],
  ['/feedback.js', ['public/feedback.js', 'text/javascript; charset=utf-8']],
  ['/feedback-qr', ['public/feedback-qr.html', 'text/html; charset=utf-8']],
  ['/feedback-qr.js', ['public/feedback-qr.js', 'text/javascript; charset=utf-8']],
  ['/loyalty-panel.js', ['public/loyalty-panel.js', 'text/javascript; charset=utf-8']],
  ['/loyalty.css', ['public/loyalty.css', 'text/css; charset=utf-8']],
  ['/neumorphic.css', ['public/neumorphic.css', 'text/css; charset=utf-8']],
  ['/dashboard.css', ['public/dashboard.css', 'text/css; charset=utf-8']],
  ['/select-skin.js', ['public/select-skin.js', 'text/javascript; charset=utf-8']],
  ['/vendor/qrcode.mjs', ['node_modules/qrcode-generator/dist/qrcode.mjs', 'text/javascript; charset=utf-8']],
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/admin', ['public/admin.html', 'text/html; charset=utf-8']],
  ['/admin.js', ['public/admin.js', 'text/javascript; charset=utf-8']],
  ['/guest.js', ['public/guest.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['public/styles.css', 'text/css; charset=utf-8']],
  ['/manifest.webmanifest', ['public/manifest.webmanifest', 'application/manifest+json']],
  ['/sw.js', ['public/sw.js', 'text/javascript; charset=utf-8']],
  ['/icons/icon.svg', ['public/icons/icon.svg', 'image/svg+xml']],
  ['/brands/kampai-interior.png', ['public/brands/kampai-interior.png', 'image/png']],
  ['/brands/kampai-google.jpg', ['public/brands/kampai-google.jpg', 'image/jpeg']],
  ['/brands/basque-garden.jpg', ['public/brands/basque-garden.jpg', 'image/jpeg']],
  ['/brands/basque-google.jpg', ['public/brands/basque-google.jpg', 'image/jpeg']],
  ['/brands/embassy-cp.jpg', ['public/brands/embassy-cp.jpg', 'image/jpeg']],
  ['/brands/embassy-elan.jpg', ['public/brands/embassy-elan.jpg', 'image/jpeg']],
  ['/brands/embassy-vk.jpg', ['public/brands/embassy-vk.jpg', 'image/jpeg']],
  ['/brands/basque-garden.webp', ['public/brands/basque-garden.webp', 'image/webp']],
  ['/brands/cocktail-glass.webp', ['public/brands/cocktail-glass.webp', 'image/webp']],
  ['/brands/cocktail-glass.png', ['public/brands/cocktail-glass.png', 'image/png']],
  ['/brands/basque-logo.webp', ['public/brands/basque-logo.webp', 'image/webp']],
  ['/brands/embassy-heritage.webp', ['public/brands/embassy-heritage.webp', 'image/webp']],
  ['/fonts/cormorant-garamond.woff2', ['public/fonts/cormorant-garamond.woff2', 'font/woff2']],
  ['/fonts/cormorant-sc.woff2', ['public/fonts/cormorant-sc.woff2', 'font/woff2']],
  ['/fonts/jost.woff2', ['public/fonts/jost.woff2', 'font/woff2']],
  ['/vendor/gsap.min.js', ['node_modules/gsap/dist/gsap.min.js', 'text/javascript; charset=utf-8']],
]);

function json(response, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(payload);
}

function empty(response, status, headers = {}) {
  response.writeHead(status, { 'cache-control': 'no-store', ...headers });
  response.end();
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];

    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) tooLarge = true;
      else chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) return reject(Object.assign(new Error('Request is too large.'), { status: 413 }));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('Send valid JSON.'), { status: 400 }));
      }
    });
    request.on('error', reject);
  });
}

function readRaw(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => { size += chunk.length; if (size <= 256 * 1024) chunks.push(chunk); });
    request.on('end', () => size > 256 * 1024 ? reject(Object.assign(new Error('Request is too large.'), { status: 413 })) : resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

function safePasswordEqual(candidate, expected, salt) {
  const left = scryptSync(String(candidate ?? ''), salt, 32);
  const right = scryptSync(expected, salt, 32);
  return timingSafeEqual(left, right);
}

function safeTokenEqual(candidate, expected) {
  const digest = (value) => createHash('sha256').update(String(value ?? '')).digest();
  return timingSafeEqual(digest(candidate), digest(expected));
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// The dashboard's date range, shared by leads, reservations, feedback and the loyalty desk.
function rangeFromQuery(url) {
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || '';
  if (from && !validDate(from)) return { error: 'Choose a valid start date.' };
  if (to && !validDate(to)) return { error: 'Choose a valid end date.' };
  if (from && to && from > to) return { error: 'The start date must be on or before the end date.' };
  return { from, to };
}

const istDay = (value) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));

function inRange(day, { from = '', to = '' }) {
  if (!day) return false;
  return (!from || day >= from) && (!to || day <= to);
}

function createSessionTools(secret) {
  function sign(payload) {
    return createHmac('sha256', secret).update(payload).digest('base64url');
  }

  return {
    issue(scope) {
      const payload = `admin:${scope}:${Date.now() + SESSION_AGE_SECONDS * 1000}`;
      return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
    },
    verify(token) {
      if (!token || !token.includes('.')) return false;
      const [encoded, signature] = token.split('.', 2);
      try {
        const payload = Buffer.from(encoded, 'base64url').toString('utf8');
        const expected = sign(payload);
        if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return false;
        const [role, scope, expires] = payload.split(':');
        return role === 'admin' && Number(expires) > Date.now() ? { scope } : null;
      } catch {
        return null;
      }
    },
  };
}

function cookieValue(request, name) {
  for (const part of String(request.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return '';
}

function csvFor(leads) {
  const rows = [
    ['Name', 'Mobile', 'Outlet', 'Guests', 'Visit date', 'Table', 'Source', 'Created'],
    ...leads.map((lead) => [lead.name, lead.mobile, lead.outlet, lead.pax, lead.visit_date, lead.table_number, lead.lead_source, lead.created_at]),
  ];
  return `\uFEFF${rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')}\r\n`;
}

export function createApp({
  databasePath,
  leadStore,
  adminPassword,
  companyPasswords = {},
  // A second, higher sign-in. It exists only when SUPER_ADMIN_PASSWORD is set on the server.
  superAdmin = {},
  sessionSecret,
  secureCookies = true,
  googleSheetId = process.env.GOOGLE_SHEET_ID,
  googleServiceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
  googlePrivateKey = process.env.GOOGLE_PRIVATE_KEY,
  googleSheetName = process.env.GOOGLE_SHEET_NAME || 'Sheet1',
  googleSheetWebhookUrl = process.env.GOOGLE_SHEET_WEBHOOK_URL,
  feedbackSheetName = process.env.FEEDBACK_SHEET_NAME || 'Feedback opt-ins',
  loyaltySheetName = process.env.LOYALTY_SHEET_NAME || LOYALTY_SHEET_DEFAULT_NAME,
  dashboardToken = process.env.DASHBOARD_INTEGRATION_TOKEN,
  whatsappSend = createWhatsAppSender(),
  whatsappAppSecret = process.env.WHATSAPP_APP_SECRET,
  whatsappVerifyToken = process.env.WHATSAPP_VERIFY_TOKEN,
  feedbackEnv = process.env,
  // WhatsApp bot is paused: off unless FEEDBACK_WHATSAPP_ENABLED=true.
  whatsappEnabled = String(feedbackEnv.FEEDBACK_WHATSAPP_ENABLED || '').toLowerCase() === 'true',
}) {
  if (!leadStore) mkdirSync(dirname(databasePath), { recursive: true });
  const store = leadStore || createLeadStore(databasePath);
  const reservations = databasePath || process.env.DATABASE_URL ? createReservationStore({ databasePath, connectionString: process.env.DATABASE_URL }) : null;
  const feedback = databasePath || process.env.DATABASE_URL ? createFeedbackStore({ databasePath, connectionString: process.env.DATABASE_URL }) : null;
  const loyalty = databasePath || process.env.DATABASE_URL ? createLoyaltyStore({ databasePath, connectionString: process.env.DATABASE_URL, env: feedbackEnv }) : null;
  const sessions = createSessionTools(sessionSecret);
  const notifier = createNotifier();
  // Recompute the windows this write touched and tell the collector. Never awaited by the request.
  const pushSnapshot = (date) => {
    if (!notifier.enabled) return;
    Promise.resolve()
      .then(async () => notifier.notify({
        leads: await store.list({}),
        feedback: feedback ? await feedback.list(OUTLETS) : [],
        reservations: reservations ? await reservations.list() : [],
        date,
      }))
      .catch(() => {});
  };
  const passwordSalt = sessionSecret.slice(0, 32);
  const cookieFlags = `Path=/; HttpOnly; SameSite=Strict${secureCookies ? '; Secure' : ''}`;
  // ponytail: per-process limiting fits one Node instance; use a proxy/shared store when horizontally scaled.
  const loginFailures = new Map();
  const credentials = new Map([
    ['avantika', { password: adminPassword, scope: 'all' }],
    ['kampai', { password: companyPasswords.kampai, scope: 'kampai' }],
    ['basque', { password: companyPasswords.basque, scope: 'basque' }],
    ['embassy', { password: companyPasswords.embassy, scope: 'embassy' }],
  ].filter(([, credential]) => credential.password));
  // Both values must be set on the server: a half-configured super admin is no super admin.
  const superUsername = String(superAdmin?.username || '').trim();
  const superPassword = String(superAdmin?.password || '');
  if (superUsername && superPassword) {
    credentials.set(superUsername.toLowerCase(), { password: superPassword, scope: 'super' });
  }
  const scopeOutlets = {
    all: OUTLETS,
    // The super admin sees every outlet and is the only scope that can remove a record.
    super: OUTLETS,
    kampai: ['Kampai'],
    basque: ['Basque'],
    embassy: OUTLETS.filter((outlet) => outlet.startsWith('Embassy — ')),
  };

  function authorized(request) {
    return sessions.verify(cookieValue(request, 'avantika_session'));
  }

  async function scopedLeads(session, outlet) {
    const allowedOutlets = scopeOutlets[session.scope] || [];
    if (outlet && !allowedOutlets.includes(outlet)) {
      throw Object.assign(new Error('This login cannot access that outlet.'), { status: 403 });
    }
    const leads = await store.list({ outlet });
    return session.scope === 'all' ? leads : leads.filter((lead) => allowedOutlets.includes(lead.outlet));
  }

  // One row per discount opt-in, in its own tab of the same spreadsheet.
  async function syncFeedbackOptIn(record) {
    if (!googleSheetId || !googleServiceAccountEmail || !googlePrivateKey) {
      console.error('Feedback opt-in not written to Google Sheets: Google Sheets API is not configured.');
      return 'not_configured';
    }
    try {
      await ensureSheetTab({ spreadsheetId: googleSheetId, sheetName: feedbackSheetName, clientEmail: googleServiceAccountEmail, privateKey: googlePrivateKey });
      await appendToGoogleSheet({
        spreadsheetId: googleSheetId,
        sheetName: feedbackSheetName,
        clientEmail: googleServiceAccountEmail,
        privateKey: googlePrivateKey,
        headers: FEEDBACK_OPTIN_HEADERS,
        headerCheck: shouldWriteFeedbackHeaders,
        rows: [feedbackOptInToSheetRow(record)],
      });
      return 'synced';
    } catch (error) {
      console.error('Feedback opt-in Google Sheets sync failed:', error.message);
      return 'failed';
    }
  }

  // The loyalty tab mirrors the guest records: one row per guest, updated in place by mobile number.
  async function syncLoyaltySheet(rows) {
    if (!googleSheetId || !googleServiceAccountEmail || !googlePrivateKey) {
      console.error('Loyalty sheet not written: Google Sheets API is not configured.');
      return 'not_configured';
    }
    try {
      const result = await syncLoyaltyRows({
        spreadsheetId: googleSheetId,
        sheetName: loyaltySheetName,
        clientEmail: googleServiceAccountEmail,
        privateKey: googlePrivateKey,
        guests: rows,
      });
      return { ...result, status: 'synced' };
    } catch (error) {
      console.error('Loyalty sheet sync failed:', error.message);
      return { status: 'failed' };
    }
  }

  // Called after a visit, redemption, enrolment or offer update so the sheet follows the app.
  function queueLoyaltySheet(mobile) {
    if (!loyalty) return;
    loyalty.sheetRows({ mobile })
      .then((rows) => syncLoyaltySheet(rows))
      .catch((error) => console.error('Loyalty sheet sync failed:', error.message));
  }

  async function handler(request, response) {
    const url = new URL(request.url, 'http://localhost');
    response.setHeader('content-security-policy', "default-src 'self'; base-uri 'none'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'");
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('x-frame-options', 'DENY');
    if (secureCookies) response.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains');
    try {
      if (url.pathname === '/api/integrations/dashboard/today' && request.method === 'GET') {
        if (!dashboardToken) return json(response, 503, { error: 'Dashboard integration is not configured.' });
        const authorization = String(request.headers.authorization || '');
        const candidate = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
        if (!candidate || !safeTokenEqual(candidate, dashboardToken)) {
          return json(response, 401, { error: 'Dashboard integration authorization required.' });
        }
        const date = url.searchParams.get('date') || '';
        if (!validDate(date)) return json(response, 400, { error: 'Choose a valid date.' });
        return json(response, 200, {
          date,
          venues: await store.dailySummary(date),
          generatedAt: new Date().toISOString(),
        });
      }
      // The central snapshot contract, v1: counts and averages per outlet per day for the owner
      // dashboard. Per-app bearer token; the dashboard's collector is the only caller.
      if (url.pathname === '/central/snapshot' && request.method === 'GET') {
        const centralToken = process.env.CENTRAL_SNAPSHOT_TOKEN;
        if (!centralToken) return json(response, 503, { error: 'Central snapshot is not configured.' });
        const authorization = String(request.headers.authorization || '');
        const candidate = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
        if (!candidate || !safeTokenEqual(candidate, centralToken)) {
          return json(response, 401, { error: 'Central snapshot authorization required.' });
        }
        const from = url.searchParams.get('from') || '';
        const to = url.searchParams.get('to') || '';
        if (!validDate(from) || !validDate(to) || to < from) return json(response, 400, { error: 'Choose a valid date range.' });
        if ((Date.parse(to) - Date.parse(from)) / 864e5 + 1 > 400) return json(response, 400, { error: 'Choose a range of 400 days or fewer.' });
        const [leads, feedbackItems, bookings, loyaltyRows] = await Promise.all([
          store.list({}),
          feedback ? feedback.list(OUTLETS) : [],
          reservations ? reservations.list() : [],
          // Counts only: members and the points ledger, never a name or a number.
          loyalty ? loyalty.summaryRows() : Promise.resolve({ guests: [], events: [] }),
        ]);
        const snapshot = buildSnapshotDays({ leads, feedback: feedbackItems, reservations: bookings, loyalty: loyaltyRows, from, to });
        return json(response, 200, {
          system: 'walk-in-leads',
          contract: CONTRACT_VERSION,
          from,
          to,
          generated_at: new Date().toISOString(),
          days: snapshot.days,
          // Exact distinct numbers for this window, which daily rows cannot add up to.
          totals: snapshot.totals,
        });
      }
      if (url.pathname === '/loyalty' || url.pathname === '/loyalty/') {
        response.writeHead(302, { location: '/admin#loyalty-report', 'cache-control': 'no-store' });
        return response.end();
      }
      if (url.pathname === '/api/feedback-config' && request.method === 'GET') {
        const venue = url.searchParams.get('venue') || '';
        if (!Object.hasOwn(VENUES, venue)) return json(response, 404, { error: 'Restaurant not found.' });
        return json(response, 200, {
          venue,
          name: VENUES[venue].name,
          image: `/brands/${VENUES[venue].image}`,
          visitedQuestion: visitedQuestion(venue),
          whatsappNumber: whatsappEnabled ? (String(feedbackEnv.WHATSAPP_DISPLAY_NUMBER || '').replace(/\D/g, '') || null) : null,
        });
      }
      if (url.pathname === '/api/feedback' && request.method === 'POST') {
        if (!feedback) return json(response, 503, { error: 'Feedback unavailable.' });
        const input = await readJson(request);
        const record = await feedback.submitForm(input, input.source);
        pushSnapshot(new Date().toISOString().slice(0, 10));
        return json(response, 201, { ok: true, id: record.id, ...guestOutcome(record, feedbackEnv) });
      }
      if (url.pathname === '/api/feedback/incentive' && request.method === 'POST') {
        if (!feedback) return json(response, 503, { error: 'Feedback unavailable.' });
        const input = await readJson(request);
        const record = await feedback.get(String(input.id || ''));
        if (!record || record.channel === 'whatsapp-seen') return json(response, 404, { error: 'Feedback not found.' });
        if (record.incentive?.opt_in) return json(response, 200, { ok: true, alreadyOptedIn: true, sheet: record.incentive.sheet || null });
        const data = validateIncentive(input);
        record.incentive = { opt_in: true, ...data, at: new Date().toISOString(), sheet: 'pending' };
        // The guest's name and number now link the feedback to a person in the CRM.
        record.name = data.name;
        record.mobile = data.mobile;
        await feedback.save(record);
        record.incentive.sheet = await syncFeedbackOptIn(record);
        await feedback.save(record);
        // The same name, number and birthday enrol the guest in the loyalty programme.
        let enrolled = false;
        if (loyalty) {
          try {
            const guest = await loyalty.upsertGuest({ name: data.name, mobile: data.mobile, birthday: data.birthday, outlet: record.outlet, source: 'feedback' });
            await loyalty.queueOffer({ guest, outlet: record.outlet });
            queueLoyaltySheet(data.mobile);
            enrolled = true;
          } catch (error) {
            console.error('Loyalty enrolment failed:', error.message);
          }
        }
        return json(response, 201, { ok: true, sheet: record.incentive.sheet, loyalty: { enrolled } });
      }
      if (url.pathname === '/api/whatsapp/webhook') {
        if (!whatsappEnabled) return empty(response, 404);
        if (request.method === 'GET') {
          const ok = whatsappVerifyToken && url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === whatsappVerifyToken;
          response.writeHead(ok ? 200 : 403, { 'content-type': 'text/plain' });
          return response.end(ok ? String(url.searchParams.get('hub.challenge') || '') : '');
        }
        if (request.method === 'POST') {
          const raw = await readRaw(request);
          if (!feedback || !verifySignature(raw, request.headers['x-hub-signature-256'], whatsappAppSecret)) return empty(response, 401);
          let payload;
          try { payload = JSON.parse(raw.toString('utf8')); } catch { return empty(response, 400); }
          empty(response, 200);
          handleWebhook(feedback, payload, whatsappSend, feedbackEnv).catch((err) => console.error('WhatsApp feedback failed:', err.message));
          return;
        }
      }
      if (url.pathname === '/api/admin/feedback' && request.method === 'GET') {
        const session = authorized(request);
        if (!session) return json(response, 401, { error: 'Admin sign-in required.' });
        if (!feedback) return json(response, 503, { error: 'Feedback unavailable.' });
        const allowed = scopeOutlets[session.scope] || [];
        const outlet = url.searchParams.get('outlet') || '';
        if (outlet && !allowed.includes(outlet)) return json(response, 403, { error: 'This login cannot access that outlet.' });
        const range = rangeFromQuery(url);
        if (range.error) return json(response, 400, { error: range.error });
        // The desk watches today's reviews: the last 24 hours unless a range or "all time" is asked for.
        const allTime = url.searchParams.get('all') === '1';
        const hours = allTime || range.from || range.to ? null : 24;
        const since = hours ? new Date(Date.now() - hours * 3600 * 1000).toISOString() : null;
        const everything = await feedback.list(outlet ? [outlet] : allowed);
        const items = everything.filter((item) => {
          if (since) return Date.parse(item.created_at) >= Date.parse(since);
          if (range.from || range.to) return inRange(istDay(item.created_at), range);
          return true;
        });
        const average = items.length ? Math.round(items.reduce((sum, item) => sum + item.rating, 0) / items.length * 10) / 10 : null;
        const byOutlet = Object.fromEntries(allowed.map((name) => [name, 0]));
        for (const item of items) byOutlet[item.outlet] = (byOutlet[item.outlet] || 0) + 1;
        const canDelete = session.scope === 'super';
        return json(response, 200, {
          total: items.length,
          allTimeTotal: everything.length,
          average,
          byOutlet,
          feedback: items,
          window: { hours, since, from: range.from, to: range.to },
          deleted: canDelete ? await feedback.listDeleted(allowed) : [],
          canDelete,
          allowedOutlets: allowed,
        });
      }
      if (request.method === 'POST' && (url.pathname === '/api/admin/feedback/delete' || url.pathname === '/api/admin/feedback/restore')) {
        const session = authorized(request);
        if (!session) return json(response, 401, { error: 'Admin sign-in required.' });
        if (!feedback) return json(response, 503, { error: 'Feedback unavailable.' });
        if (session.scope !== 'super') return json(response, 403, { error: 'Only the super admin can remove or restore a review.' });
        const input = await readJson(request);
        const allowed = scopeOutlets[session.scope] || [];
        const record = await feedback.get(String(input.id || ''));
        if (!record || !allowed.includes(record.outlet)) return json(response, 404, { error: 'Review not found.' });
        const restoring = url.pathname.endsWith('/restore');
        const saved = restoring
          ? await feedback.restore(record.id, { actor: session.scope })
          : await feedback.remove(record.id, { actor: session.scope, reason: String(input.reason || '').slice(0, 200) });
        if (!saved) return json(response, 409, { error: restoring ? 'That review is not deleted.' : 'That review is already deleted.' });
        return json(response, 200, { ok: true, id: saved.id, status: saved.status });
      }
      if (url.pathname === '/api/reservation-venues' && request.method === 'GET') return json(response,200,{ venues: VENUES });
      if (url.pathname === '/api/reservations' && request.method === 'POST') {
        if (!reservations) return json(response,503,{error:'Reservations unavailable.'});
        const created = await reservations.create(await readJson(request));
        pushSnapshot(created.date || new Date().toISOString().slice(0, 10));
        return json(response,201,{reservation:created});
      }
      if (url.pathname === '/api/reservation-status' && request.method === 'POST') {
        const input = await readJson(request);
        const r = await reservations?.byToken(String(input.token || ''));
        if (!r) return json(response,404,{error:'Reservation not found.'});
        const result = input.action === 'cancel' ? await reservations.change(r.id,{...input,status:'cancelled'},'guest',[],input.token) : r;
        const {history,mobile,...visible} = result;
        return json(response,200,{reservation:visible});
      }
      if (url.pathname === '/api/reservations/match' && request.method === 'POST') {
        // This answers with a guest's booking details, so it is staff-only: the public check-in page
        // learns a name and nothing else, and no longer calls it.
        if (!authorized(request)) return json(response,401,{error:'Admin sign-in required.'});
        if (!reservations) return json(response,503,{error:'Reservations unavailable.'});
        const input = await readJson(request);
        let mobile = String(input.mobile || '').replace(/\D/g,'');
        if (mobile.length === 12 && mobile.startsWith('91')) mobile = mobile.slice(2);
        const outlet = String(input.outlet || '');
        const date = String(input.date || '');
        if (!/^[6-9]\d{9}$/.test(mobile) || !OUTLETS.includes(outlet) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return json(response,400,{error:'Enter a valid phone number, outlet and date.'});
        }
        const matches = (await reservations.list())
          .filter(r => r.mobile === mobile && r.outlet === outlet && r.date === date)
          .map(({id,name,mobile,outlet,pax,date,time,notes,referral,status}) => ({id,name,mobile,outlet,pax,date,time,notes,referral,status}));
        return json(response,200,{reservations:matches});
      }
      if (url.pathname.startsWith('/api/admin/reservations')) {
        const session = authorized(request);
        if (!session) return json(response,401,{error:'Please sign in to check reservations.'});
        if (!reservations) return json(response,503,{error:'Reservations unavailable.'});
        const allowed = scopeOutlets[session.scope] || [];
        if (request.method === 'GET' && url.pathname === '/api/admin/reservations') {
          const range = rangeFromQuery(url);
          if (range.error) return json(response, 400, { error: range.error });
          const showPast = url.searchParams.get('past') === '1';
          const today = indiaDate();
          let list = (await reservations.list()).filter(r => allowed.includes(r.outlet));
          let hiddenPast = 0;
          if (range.from || range.to) {
            // An explicit range answers "how many bookings on these dates", so past dates count.
            list = list.filter(r => inRange(r.date, range));
          } else if (!showPast) {
            // Otherwise the desk only works today and ahead; yesterday's bookings are done with.
            hiddenPast = list.filter(r => r.date < today).length;
            list = list.filter(r => r.date >= today);
          }
          const canDelete = session.scope === 'super';
          return json(response,200,{reservations:list,allowedOutlets:allowed,today,hiddenPast,showPast,range,canDelete,deleted:canDelete?await reservations.listDeleted():[]});
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/reservations/action') {
          const input = await readJson(request);
          return json(response,200,{reservation:await reservations.change(input.id,input,session.scope,allowed)});
        }
        if (request.method === 'POST' && (url.pathname === '/api/admin/reservations/delete' || url.pathname === '/api/admin/reservations/restore')) {
          if (session.scope !== 'super') return json(response,403,{error:'Only the super admin can remove or restore a reservation.'});
          const input = await readJson(request);
          const restoring = url.pathname.endsWith('/restore');
          const saved = restoring
            ? await reservations.restore(String(input.id||''),{actor:session.scope})
            : await reservations.remove(String(input.id||''),{actor:session.scope,reason:String(input.reason||'')});
          if (!saved) return json(response,409,{error:restoring?'That reservation is not removed.':'That reservation is already removed.'});
          return json(response,200,{ok:true,reservation:saved});
        }
      }
      if (request.method === 'POST' && url.pathname === '/api/customers/match') {
        const input = await readJson(request);
        const customers = await store.matchCustomers(input);
        const hasMobile = typeof input.mobile === 'string' && /\d/.test(input.mobile);
        const authorised = Boolean(authorized(request));
        // A number can be known from a booking before it ever walks in, and a guest known at one
        // outlet must be recognised at another: this searches every outlet, not the one on screen.
        const mobile = normalizeMobile(input.mobile || '');
        let bookings = [];
        if (mobile && reservations) {
          const today = indiaDate();
          bookings = (await reservations.list())
            .filter((reservation) => reservation.mobile === mobile)
            .sort((a, b) => {
              const aAhead = a.date >= today;
              const bAhead = b.date >= today;
              if (aAhead !== bAhead) return aAhead ? -1 : 1;
              return aAhead
                ? `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)
                : `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`);
            })
            .slice(0, 12)
            .map(({ id, name, outlet, pax, date, time, status, notes }) => ({ id, name, outlet, pax, date, time, status, notes }));
        }
        // The programme is a third place a number can be registered: a guest added at the desk, or
        // enrolled from a feedback opt-in, may have no walk-in and no booking at all.
        let programme = null;
        if (mobile && loyalty) {
          const detail = await loyalty.guestDetail(mobile).catch(() => null);
          if (detail?.guest) {
            programme = { name: detail.guest.name, enrolled_at: detail.guest.created_at, outlet: detail.guest.outlet || null };
          }
        }
        const known = customers[0]?.name || bookings[0]?.name || programme?.name || null;
        // The guest page is public: a matched number is answered with the name and nothing else,
        // so no visits, bookings, membership or contact details ever travel to it.
        if (!authorised) {
          return json(response, 200, { customers: known ? [{ name: known }] : [], known_name: known });
        }
        return json(response, 200, {
          customers,
          reservations: hasMobile ? bookings : [],
          loyalty: hasMobile ? programme : null,
          known_name: known,
          searched: 'every outlet',
        });
      }
      if (request.method === 'POST' && url.pathname === '/api/leads') {
        const lead = await store.add(await readJson(request));
        // A walk-in is a known guest: put them in the programme too, with no points until a bill is logged.
        if (loyalty) {
          loyalty.upsertGuest({ name: lead.name, mobile: lead.mobile, outlet: lead.outlet, source: 'lead' })
            .then(() => { if (googleSheetId && googleServiceAccountEmail && googlePrivateKey) queueLoyaltySheet(lead.mobile); })
            .catch((error) => console.error('Loyalty enrolment from check-in failed:', error.message));
        }
        syncLeadToGoogleSheets({
          lead,
          config: {
            googleSheetId,
            googleServiceAccountEmail,
            googlePrivateKey,
            googleSheetName,
            googleSheetWebhookUrl,
          },
        }).catch((err) => {
          console.error('Google Sheets sync failed:', err.message);
        });
        pushSnapshot(lead.visit_date || new Date().toISOString().slice(0, 10));
        return json(response, 201, { lead });
      }

      if (request.method === 'POST' && url.pathname === '/api/admin/login') {
        const client = request.socket.remoteAddress || 'unknown';
        const now = Date.now();
        const previous = loginFailures.get(client);
        const failures = previous && previous.resetAt > now ? previous : { count: 0, resetAt: now + LOGIN_WINDOW_MS };
        if (failures.count >= MAX_LOGIN_FAILURES) {
          return json(response, 429, { error: 'Too many sign-in attempts. Try again later.' }, {
            'retry-after': String(Math.ceil((failures.resetAt - now) / 1000)),
          });
        }
        const { username, password } = await readJson(request);
        const credential = credentials.get(String(username || '').trim().toLowerCase());
        const passwordMatches = safePasswordEqual(password, credential?.password || adminPassword, passwordSalt);
        if (!credential || !passwordMatches) {
          failures.count += 1;
          loginFailures.set(client, failures);
          return json(response, 401, { error: 'That password is not correct.' });
        }
        loginFailures.delete(client);
        return empty(response, 204, {
          'set-cookie': `avantika_session=${sessions.issue(credential.scope)}; Max-Age=${SESSION_AGE_SECONDS}; ${cookieFlags}`,
        });
      }

      const session = authorized(request);
      if (url.pathname.startsWith('/api/admin/') && !session) {
        return json(response, 401, { error: 'Admin sign-in required.' });
      }

      if (url.pathname.startsWith('/api/admin/loyalty')) {
        if (!loyalty) return json(response, 503, { error: 'Loyalty is unavailable.' });
        const allowed = scopeOutlets[session.scope] || [];
        const pickOutlet = (value) => {
          const outlet = String(value || '').trim();
          if (outlet && !allowed.includes(outlet)) throw Object.assign(new Error('This login cannot access that outlet.'), { status: 403 });
          return outlet;
        };
        if (request.method === 'GET' && url.pathname === '/api/admin/loyalty') {
          // A single-outlet login lands on its own outlet so it sees its own settings and guests.
          const outlet = pickOutlet(url.searchParams.get('outlet')) || (session.scope === 'all' ? '' : allowed[0]);
          const outlets = outlet ? [outlet] : allowed;
          const range = rangeFromQuery(url);
          if (range.error) return json(response, 400, { error: range.error });
          const [guests, offers, summary] = await Promise.all([
            loyalty.listGuests(outlets, range),
            loyalty.pendingOffers(outlets),
            loyalty.activitySummary(outlets, range),
          ]);
          return json(response, 200, {
            settings: await loyalty.settingsFor(outlet || null),
            overview: await loyalty.settingsOverview(allowed),
            canEditDefault: session.scope === 'all' || session.scope === 'super',
            sheet: { name: loyaltySheetName, configured: Boolean(googleSheetId && googleServiceAccountEmail && googlePrivateKey) },
            guests, offers, summary, range, allowedOutlets: allowed, outlet,
            canDelete: session.scope === 'super',
            deletedGuests: session.scope === 'super' ? await loyalty.listDeletedGuests(allowed) : [],
          });
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/loyalty/import') {
          // Everyone already in the guest ledger joins the programme, so a known number is found here.
          const leads = await scopedLeads(session);
          const result = await loyalty.importLeads(leads);
          return json(response, 200, { ok: true, ...result });
        }
        if (request.method === 'POST' && (url.pathname === '/api/admin/loyalty/guest/delete' || url.pathname === '/api/admin/loyalty/guest/restore')) {
          if (session.scope !== 'super') return json(response, 403, { error: 'Only the super admin can remove or restore a loyalty customer.' });
          const input = await readJson(request);
          const mobile = normalizeMobile(String(input.mobile || ''));
          if (!mobile) return json(response, 400, { error: 'Choose a guest first.' });
          const restoring = url.pathname.endsWith('/restore');
          const known = restoring
            ? (await loyalty.listDeletedGuests(allowed)).find((guest) => guest.mobile === mobile)
            : await loyalty.guestDetail(mobile);
          if (!known || (known.outlet && !allowed.includes(known.outlet))) return json(response, 404, { error: 'Guest not found.' });
          const saved = restoring
            ? await loyalty.restoreGuest(mobile, { actor: session.scope })
            : await loyalty.removeGuest(mobile, { actor: session.scope, reason: String(input.reason || '') });
          if (!saved) return json(response, 409, { error: restoring ? 'That guest is not removed.' : 'That guest is already removed.' });
          return json(response, 200, { ok: true, guest: { name: saved.name, mobile: saved.mobile } });
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/loyalty/sheet') {
          if (session.scope !== 'all' && session.scope !== 'super') return json(response, 403, { error: 'Only the group login can refresh the loyalty sheet.' });
          const result = await syncLoyaltySheet(await loyalty.sheetRows());
          if (result === 'not_configured') {
            return json(response, 400, { error: 'Google Sheets is not configured on this server, so the loyalty tab cannot be written.' });
          }
          if (result.status === 'failed') return json(response, 502, { error: 'Google Sheets refused the loyalty sync. Check the service account has edit access to the spreadsheet.' });
          return json(response, 200, { ok: true, updated: result.updated, appended: result.appended, sheet: loyaltySheetName });
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/loyalty/settings') {
          const input = await readJson(request);
          const scope = String(input.scope || '').trim();
          if (!scope) {
            if (session.scope !== 'all' && session.scope !== 'super') return json(response, 403, { error: 'Only the group login can change the shared default.' });
          } else if (!allowed.includes(scope)) {
            return json(response, 403, { error: 'This login cannot change that outlet.' });
          }
          const saved = await loyalty.saveSettings(scope, input);
          return json(response, 200, {
            scope: saved.scope,
            settings: saved.settings,
            overview: await loyalty.settingsOverview(allowed),
            offers: await loyalty.pendingOffers(scope ? [scope] : allowed),
          });
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/loyalty/guest') {
          const mobile = normalizeMobile(url.searchParams.get('mobile') || '');
          if (!mobile) return json(response, 400, { error: 'Enter the guest mobile number.' });
          let detail = await loyalty.guestDetail(mobile);
          let enrolledFromLedger = false;
          if (!detail) {
            // The ledger knows who has walked in, and a booking knows who is coming: both enrol on first look-up.
            const lead = (await store.list()).find((row) => row.mobile === mobile && allowed.includes(row.outlet));
            const booking = lead || !reservations ? null : (await reservations.list()).find((row) => row.mobile === mobile && allowed.includes(row.outlet));
            if (lead || booking) {
              const known = lead || booking;
              await loyalty.upsertGuest({ name: known.name, mobile, outlet: known.outlet, source: lead ? 'lead' : 'reservation' });
              detail = await loyalty.guestDetail(mobile);
              enrolledFromLedger = Boolean(detail);
            }
          }
          if (!detail) return json(response, 404, { error: 'That number is not in the loyalty list yet.' });
          const seenAt = [detail.guest.outlet, ...detail.events.map((event) => event.outlet)].filter(Boolean);
          if (!seenAt.some((name) => allowed.includes(name))) return json(response, 403, { error: 'This login cannot access that outlet.' });
          return json(response, 200, { ...detail, enrolledFromLedger });
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/loyalty/guest') {
          const input = await readJson(request);
          const outlet = pickOutlet(input.outlet);
          const guest = await loyalty.upsertGuest({ ...input, outlet: outlet || allowed[0], source: 'staff' });
          queueLoyaltySheet(guest.mobile);
          return json(response, 201, await loyalty.guestDetail(guest.mobile));
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/loyalty/visit') {
          const input = await readJson(request);
          pickOutlet(input.outlet);
          const visit = await loyalty.logVisit(input, session.scope);
          queueLoyaltySheet(visit.guest.mobile);
          return json(response, 201, visit);
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/loyalty/redeem') {
          const input = await readJson(request);
          pickOutlet(input.outlet);
          const redeemed = await loyalty.redeem(input, session.scope);
          queueLoyaltySheet(redeemed.guest.mobile);
          return json(response, 201, redeemed);
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/loyalty/offer') {
          const input = await readJson(request);
          const offer = await loyalty.markOfferSent(String(input.id || ''));
          if (!offer) return json(response, 404, { error: 'Offer not found.' });
          queueLoyaltySheet(offer.mobile);
          return json(response, 200, { offer });
        }
        return json(response, 404, { error: 'Not found.' });
      }

      if (request.method === 'GET' && url.pathname === '/api/admin/customers') {
        const outlet = url.searchParams.get('outlet') || undefined;
        if (outlet && !(scopeOutlets[session.scope] || []).includes(outlet)) {
          return json(response, 403, { error: 'This login cannot access that outlet.' });
        }
        const range = rangeFromQuery(url);
        if (range.error) return json(response, 400, { error: range.error });
        const allowed = scopeOutlets[session.scope] || [];
        const leads = (await scopedLeads(session)).filter((lead) => !range.from && !range.to
          || inRange(lead.visit_date || istDay(lead.created_at), range));
        const customers = customerGroups(leads)
          .filter((customer) => !outlet || customer.outlets.includes(outlet));
        // Reviews carry a name and sometimes a number: attach them so a guest's feedback sits with their visits.
        const reviews = feedback ? await feedback.list(allowed) : [];
        const byMobile = new Map();
        const byName = new Map();
        const push = (map, key, item) => {
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(item);
        };
        for (const item of reviews) {
          if (item.mobile) push(byMobile, item.mobile, item);
          else if (item.name) push(byName, item.name.trim().toLowerCase(), item);
        }
        for (const customer of customers) {
          const seen = new Set();
          customer.feedback = [];
          for (const item of [...(byMobile.get(customer.mobile) || []), ...(byName.get(String(customer.name).trim().toLowerCase()) || [])]) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            customer.feedback.push({
              id: item.id, rating: item.rating, food_rating: item.food_rating ?? null, service_rating: item.service_rating ?? null,
              comment: item.comment || '', outlet: item.outlet, created_at: item.created_at,
              visited_before: item.visited_before ?? null, channel: item.channel,
            });
          }
          customer.feedback.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        }
        return json(response, 200, { customers, range, summary: {
          unique_customers: customers.length,
          exactly_two: customers.filter((customer) => customer.visit_count === 2).length,
          returning: customers.filter((customer) => customer.visit_count >= 2).length,
          multiple_outlets: customers.filter((customer) => customer.outlets.length >= 2).length,
        } });
      }

      if (request.method === 'GET' && url.pathname === '/api/admin/leads') {
        const outlet = url.searchParams.get('outlet') || undefined;
        const range = rangeFromQuery(url);
        if (range.error) return json(response, 400, { error: range.error });
        const all = await scopedLeads(session, outlet);
        const leads = range.from || range.to
          ? all.filter((lead) => inRange(lead.visit_date || istDay(lead.created_at), range))
          : all;
        return json(response, 200, {
          total: leads.length,
          allTimeTotal: all.length,
          range,
          leads,
          scope: session.scope,
          allowedOutlets: scopeOutlets[session.scope],
        });
      }

      if (request.method === 'GET' && url.pathname === '/api/admin/google-sheets') {
        const isDirect = Boolean(googleSheetId && googleServiceAccountEmail && googlePrivateKey);
        const isWebhook = Boolean(googleSheetWebhookUrl);
        return json(response, 200, {
          configured: isDirect || isWebhook,
          mode: isDirect ? 'google_sheets_api_v4' : (isWebhook ? 'webhook' : 'none'),
        });
      }

      if (request.method === 'POST' && url.pathname === '/api/admin/google-sheets/sync') {
        const leads = await scopedLeads(session);
        try {
          const result = await syncLeadToGoogleSheets({
            leads,
            config: {
              googleSheetId,
              googleServiceAccountEmail,
              googlePrivateKey,
              googleSheetName,
              googleSheetWebhookUrl,
            },
          });
          if (result.notConfigured) {
            return json(response, 400, {
              error: 'Google Sheets is not configured. Set GOOGLE_SHEET_ID, GOOGLE_SERVICE_ACCOUNT_EMAIL, and GOOGLE_PRIVATE_KEY in your environment, or GOOGLE_SHEET_WEBHOOK_URL.',
            });
          }
          return json(response, 200, { ok: true, syncedCount: leads.length, mode: result.api });
        } catch (err) {
          return json(response, 502, { error: `Google Sheets sync failed: ${err.message}` });
        }
      }

      if (request.method === 'GET' && url.pathname === '/api/admin/export') {
        const outlet = url.searchParams.get('outlet') || undefined;
        const range = rangeFromQuery(url);
        if (range.error) return json(response, 400, { error: range.error });
        const leads = await scopedLeads(session, outlet);
        const payload = csvFor(range.from || range.to
          ? leads.filter((lead) => inRange(lead.visit_date || istDay(lead.created_at), range))
          : leads);
        response.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="avantika-guest-list.csv"',
          'content-length': Buffer.byteLength(payload),
          'cache-control': 'no-store',
        });
        return response.end(payload);
      }

      if (request.method === 'POST' && url.pathname === '/api/admin/logout') {
        return empty(response, 204, {
          'set-cookie': `avantika_session=; Max-Age=0; ${cookieFlags}`,
        });
      }

      if (request.method === 'GET' && STATIC_FILES.has(url.pathname)) {
        const [relativePath, contentType] = STATIC_FILES.get(url.pathname);
        const payload = await readFile(join(ROOT, relativePath));
        response.writeHead(200, {
          'content-type': contentType,
          'content-length': payload.length,
          'cache-control': url.pathname === '/sw.js' ? 'no-cache' : 'public, max-age=3600',
        });
        return response.end(payload);
      }

      return json(response, 404, { error: 'Not found.' });
    } catch (error) {
      const status = error.status || (error.field ? 400 : 500);
      if (status === 500) console.error('Unhandled request error:', error);
      const body = { error: status === 500 ? 'Something went wrong.' : error.message };
      if (error.field) body.field = error.field;
      if (error.code === 'same_day_group_duplicate') body.code = error.code;
      return json(response, status, body);
    }
  }

  return { handler, close: async () => { await reservations?.close(); await feedback?.close(); await loyalty?.close(); await store.close(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const production = process.env.NODE_ENV === 'production';
  const adminPassword = process.env.ADMIN_PASSWORD;
  const companyPasswords = {
    kampai: process.env.KAMPAI_ADMIN_PASSWORD,
    basque: process.env.BASQUE_ADMIN_PASSWORD,
    embassy: process.env.EMBASSY_ADMIN_PASSWORD,
  };
  const sessionSecret = process.env.SESSION_SECRET;
  if (production && (!adminPassword || !sessionSecret || Object.values(companyPasswords).some((password) => !password))) {
    throw new Error('ADMIN_PASSWORD, KAMPAI_ADMIN_PASSWORD, BASQUE_ADMIN_PASSWORD, EMBASSY_ADMIN_PASSWORD, and SESSION_SECRET are required in production.');
  }
  const databasePath = process.env.DATABASE_PATH || join(ROOT, 'data', 'leads.db');
  const leadStore = process.env.DATABASE_URL
    ? await createPostgresLeadStore(process.env.DATABASE_URL)
    : undefined;
  const app = createApp({
    databasePath,
    leadStore,
    adminPassword: adminPassword || 'change-me-before-production',
    companyPasswords,
    // No super admin exists until the owner sets both values on the server; one alone does nothing.
    superAdmin: {
      username: process.env.SUPER_ADMIN_USERNAME,
      password: process.env.SUPER_ADMIN_PASSWORD,
    },
    sessionSecret: sessionSecret || 'local-development-secret-change-me',
    secureCookies: production,
  });
  const port = Number(process.env.PORT || 3000);
  createServer(app.handler).listen(port, () => {
    console.log(`Avantika guest list running at http://localhost:${port}`);
  });
}
