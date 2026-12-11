import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createApp } from '../src/server.mjs';

async function startTestApp(options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'walkin-server-'));
  const app = createApp({
    databasePath: join(directory, 'leads.db'),
    adminPassword: 'correct horse battery staple',
    companyPasswords: {
      kampai: 'kampai test password',
      basque: 'basque test password',
      embassy: 'embassy test password',
    },
    sessionSecret: 'test-session-secret-that-is-long-enough',
    dashboardToken: 'test-dashboard-integration-token',
    secureCookies: false,
    ...options,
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
    },
  };
}

async function request(url, options = {}) {
  const headers = { ...options.headers };
  if (options.json !== undefined) headers['content-type'] = 'application/json';
  return fetch(url, {
    ...options,
    headers,
    body: options.json === undefined ? options.body : JSON.stringify(options.json),
  });
}

test('matches customers across outlets, answers the public check-in with a name only, and reports repeat visits to the dashboard', async () => {
  const app = await startTestApp();
  try {
    for (const [mobile, outlet, date, pax] of [
      ['9876543210', 'Basque', '2026-10-01', 4],
      ['9876543210', 'Kampai', '2026-10-08', 2],
      ['9987654321', 'Basque', '2026-10-03', 3],
    ]) {
      assert.equal((await request(`${app.baseUrl}/api/leads`, { method: 'POST', json: {
        name: 'Aditi Sharma', mobile, outlet, visit_date: date, pax,
        table_number: '12', lead_source: 'Walk-in',
      } })).status, 201);
    }
    const lookup = async (query, cookie) => {
      const result = await request(`${app.baseUrl}/api/customers/match`, {
        method: 'POST', json: query, headers: cookie ? { cookie } : {},
      });
      assert.equal(result.status, 200);
      return (await result.json()).customers;
    };
    assert.deepEqual(await lookup({ name: 'Ad' }), []);
    assert.deepEqual(await lookup({ mobile: '98765' }), []);
    // The public check-in page is told a name and nothing else: no number, no visits, no outlets.
    const hints = await lookup({ name: '  ADITI   sharma ' });
    assert.deepEqual(hints, [{ name: 'Aditi Sharma' }]);
    const matches = await lookup({ mobile: '+91 98765 43210' });
    assert.deepEqual(matches, [{ name: 'Aditi Sharma' }]);
    assert.equal((await fetch(`${app.baseUrl}/api/admin/customers`)).status, 401);
    const signIn = async (username, password) => (await request(`${app.baseUrl}/api/admin/login`, {
      method: 'POST', json: { username, password },
    })).headers.get('set-cookie').split(';', 1)[0];
    const cookie = await signIn('avantika', 'correct horse battery staple');
    const report = await (await fetch(`${app.baseUrl}/api/admin/customers`, { headers: { cookie } })).json();
    assert.deepEqual(report.summary, { unique_customers: 2, exactly_two: 1, returning: 1, multiple_outlets: 1 });
    assert.equal(report.customers[0].visit_count, 2);
    const companyCookie = await signIn('kampai', 'kampai test password');
    const staffMatches = await lookup({ name: 'aditi' }, companyCookie);
    assert.equal(staffMatches[0].visit_count, 2);
    const companyReport = await (await fetch(`${app.baseUrl}/api/admin/customers`, { headers: { cookie: companyCookie } })).json();
    assert.equal(companyReport.summary.returning, 0);
    assert.deepEqual(companyReport.customers[0].visits.map((visit) => visit.outlet), ['Kampai']);
    assert.equal((await fetch(`${app.baseUrl}/api/admin/customers?outlet=Basque`, { headers: { cookie: companyCookie } })).status, 403);
    const filtered = await (await fetch(`${app.baseUrl}/api/admin/customers?outlet=Basque`, { headers: { cookie } })).json();
    assert.equal(filtered.summary.exactly_two, 1);
    assert.equal(filtered.customers[0].visit_count, 2);
  } finally {
    await app.close();
  }
});

test('captures a lead and rejects invalid or oversized input', async () => {
  const app = await startTestApp();
  try {
    const saved = await request(`${app.baseUrl}/api/leads`, {
      method: 'POST',
      json: { name: 'Aditi Sharma', mobile: '+91 98765 43210', outlet: 'Basque', pax: 4, visit_date: '2026-10-01', table_number: '12', lead_source: 'District' },
    });
    assert.equal(saved.status, 201);
    assert.deepEqual(await saved.json(), {
      lead: { id: 1, name: 'Aditi Sharma', mobile: '9876543210', outlet: 'Basque', pax: 4, visit_date: '2026-10-01', table_number: '12', lead_source: 'District' },
    });

    const invalid = await request(`${app.baseUrl}/api/leads`, {
      method: 'POST',
      json: { name: '', mobile: '1', outlet: 'Nowhere' },
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: 'Please enter your name.', field: 'name' });

    const oversized = await request(`${app.baseUrl}/api/leads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'A'.repeat(17_000) }),
    });
    assert.equal(oversized.status, 413);

    const malformed = await request(`${app.baseUrl}/api/leads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    });
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { error: 'Send valid JSON.' });
  } finally {
    await app.close();
  }
});

test('dashboard summary rejects a missing or incorrect bearer token', async () => {
  const app = await startTestApp();
  try {
    const url = `${app.baseUrl}/api/integrations/dashboard/today?date=2026-11-18`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer incorrect-token' } })).status, 401);
  } finally {
    await app.close();
  }
});

test('dashboard summary rejects an invalid date', async () => {
  const app = await startTestApp();
  try {
    const response = await fetch(`${app.baseUrl}/api/integrations/dashboard/today?date=2026-02-30`, {
      headers: { authorization: 'Bearer test-dashboard-integration-token' },
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'Choose a valid date.' });
  } finally {
    await app.close();
  }
});

test('dashboard summary returns aggregate fields without guest identity', async () => {
  const app = await startTestApp();
  try {
    await request(`${app.baseUrl}/api/leads`, { method: 'POST', json: {
      name: 'Private Guest', mobile: '9876543210', outlet: 'Kampai', pax: 4,
      visit_date: '2026-11-18', table_number: '8', lead_source: 'Walk-in',
    } });
    const response = await fetch(`${app.baseUrl}/api/integrations/dashboard/today?date=2026-11-18`, {
      headers: { authorization: 'Bearer test-dashboard-integration-token' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(body.date, '2026-11-18');
    assert.match(body.generatedAt, /^2026-|^20\d\d-/);
    assert.deepEqual(body.venues.find(({ venue }) => venue === 'Kampai'), { venue: 'Kampai', entries: 1, guests: 4 });
    assert.deepEqual(Object.keys(body).sort(), ['date', 'generatedAt', 'venues']);
    assert.doesNotMatch(JSON.stringify(body), /Private Guest|9876543210|table_number|mobile/i);
  } finally {
    await app.close();
  }
});

test('booking matching is staff-only and returns no token or history', async () => {
  const app = await startTestApp();
  try {
    const future = new Date(Date.now() + 2 * 86400000);
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(future);
    const created = await request(`${app.baseUrl}/api/reservations`, { method: 'POST', json: {
      venue: 'kampai', name: 'Google Guest', mobile: '9876543210', pax: 3,
      date, time: '23:30', referral: 'google', request_id: 'lookup-test-123456',
    } });
    assert.equal(created.status, 201);
    // A guest's booking details are no longer public: the check-in page is told a name only.
    const anonymous = await request(`${app.baseUrl}/api/reservations/match`, { method: 'POST', json: {
      mobile: '9876543210', outlet: 'Kampai', date,
    } });
    assert.equal(anonymous.status, 401);
    const login = await request(`${app.baseUrl}/api/admin/login`, { method: 'POST', json: {
      username: 'avantika', password: 'correct horse battery staple',
    } });
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    const response = await request(`${app.baseUrl}/api/reservations/match`, { method: 'POST', headers: { cookie }, json: {
      mobile: '9876543210', outlet: 'Kampai', date,
    } });
    assert.equal(response.status, 200);
    const { reservations } = await response.json();
    assert.equal(reservations.length, 1);
    assert.equal(reservations[0].name, 'Google Guest');
    assert.equal(reservations[0].referral, 'google');
    assert.equal('token' in reservations[0], false);
    assert.equal('history' in reservations[0], false);
    const none = await request(`${app.baseUrl}/api/reservations/match`, { method: 'POST', headers: { cookie }, json: {
      mobile: '9876543210', outlet: 'Basque', date,
    } });
    assert.deepEqual((await none.json()).reservations, []);
  } finally {
    await app.close();
  }
});

test('blocks same-day group duplicates across outlets but allows solo and later-day visits', async () => {
  const app = await startTestApp();
  try {
    const entry = { name: 'Aditi Sharma', mobile: '9876543210', outlet: 'Basque', pax: 4,
      visit_date: '2026-10-12', table_number: '12', lead_source: 'Walk-in' };
    const save = (changes = {}) => request(`${app.baseUrl}/api/leads`, { method: 'POST', json: { ...entry, ...changes } });
    assert.equal((await save()).status, 201);
    const duplicate = await save({ name: 'Aditi', mobile: '+91 98765 43210', outlet: 'Kampai', pax: 2 });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await duplicate.json(), {
      error: 'This number already has a visit on this date. Please register using a different number for more than 1 guest.',
      field: 'mobile', code: 'same_day_group_duplicate',
    });
    assert.equal((await save({ outlet: 'Kampai', pax: 1 })).status, 201);
    assert.equal((await save({ pax: 1 })).status, 201);
    assert.equal((await save({ visit_date: '2026-10-13', pax: 5 })).status, 201);
    const results = await Promise.all([
      save({ mobile: '9987654321', pax: 2 }),
      save({ mobile: '+91 99876 54321', outlet: 'Kampai', pax: 3 }),
    ]);
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
    const matched = await request(`${app.baseUrl}/api/customers/match`, { method: 'POST', json: { mobile: '9876543210' } });
    assert.deepEqual(await matched.json(), { customers: [{ name: 'Aditi Sharma' }], known_name: 'Aditi Sharma' });
  } finally {
    await app.close();
  }
});

test('protects admin listing and filtered CSV export with a signed session', async () => {
  const app = await startTestApp();
  try {
    for (const lead of [
      { name: '=HYPERLINK("bad")', mobile: '9876543210', outlet: 'Kampai', pax: 2, visit_date: '2026-10-01', table_number: '1', lead_source: 'Walk-in' },
      { name: 'Neha Bansal', mobile: '9987654321', outlet: 'Basque', pax: 5, visit_date: '2026-10-02', table_number: '7', lead_source: 'Custom', custom_source: 'Hotel concierge' },
    ]) {
      assert.equal((await request(`${app.baseUrl}/api/leads`, { method: 'POST', json: lead })).status, 201);
    }

    assert.equal((await fetch(`${app.baseUrl}/api/admin/leads`)).status, 401);
    assert.equal((await request(`${app.baseUrl}/api/admin/login`, {
      method: 'POST',
      json: { username: 'avantika', password: 'wrong' },
    })).status, 401);

    const login = await request(`${app.baseUrl}/api/admin/login`, {
      method: 'POST',
      json: { username: 'avantika', password: 'correct horse battery staple' },
    });
    assert.equal(login.status, 204);
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    assert.match(cookie, /^avantika_session=/);

    const listing = await fetch(`${app.baseUrl}/api/admin/leads?outlet=${encodeURIComponent('Kampai')}`, {
      headers: { cookie },
    });
    assert.equal(listing.status, 200);
    const payload = await listing.json();
    assert.equal(payload.total, 1);
    assert.deepEqual(payload.leads.map(({ outlet }) => outlet), ['Kampai']);

    const tampered = `${cookie}x`;
    assert.equal((await fetch(`${app.baseUrl}/api/admin/leads`, { headers: { cookie: tampered } })).status, 401);

    const expiredPayload = `admin:${Date.now() - 1}`;
    const expiredSignature = createHmac('sha256', 'test-session-secret-that-is-long-enough').update(expiredPayload).digest('base64url');
    const expiredCookie = `avantika_session=${Buffer.from(expiredPayload).toString('base64url')}.${expiredSignature}`;
    assert.equal((await fetch(`${app.baseUrl}/api/admin/leads`, { headers: { cookie: expiredCookie } })).status, 401);

    const exported = await fetch(`${app.baseUrl}/api/admin/export?outlet=${encodeURIComponent('Kampai')}`, {
      headers: { cookie },
    });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type'), /text\/csv/);
    assert.match(await exported.text(), /"'=HYPERLINK\(""bad""\)"/);
    assert.match(await (await fetch(`${app.baseUrl}/api/admin/export`, { headers: { cookie } })).text(), /Name,Mobile,Outlet,Guests,Visit date,Table,Source,Created/);

    const logout = await fetch(`${app.baseUrl}/api/admin/logout`, {
      method: 'POST',
      headers: { cookie },
    });
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  } finally {
    await app.close();
  }
});

test('limits company logins to their own restaurant leads and exports', async () => {
  const app = await startTestApp();
  try {
    for (const lead of [
      { name: 'Kampai Guest', mobile: '9876543210', outlet: 'Kampai', pax: 2, visit_date: '2026-10-01', table_number: '1', lead_source: 'Walk-in' },
      { name: 'Basque Guest', mobile: '9987654321', outlet: 'Basque', pax: 3, visit_date: '2026-10-01', table_number: '2', lead_source: 'District' },
      { name: 'Embassy Guest', mobile: '9765432109', outlet: 'Embassy — Elan Epic', pax: 4, visit_date: '2026-10-01', table_number: '3', lead_source: 'EazyDiner' },
    ]) assert.equal((await request(`${app.baseUrl}/api/leads`, { method: 'POST', json: lead })).status, 201);

    const login = await request(`${app.baseUrl}/api/admin/login`, {
      method: 'POST',
      json: { username: 'kampai', password: 'kampai test password' },
    });
    assert.equal(login.status, 204);
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];

    const listing = await fetch(`${app.baseUrl}/api/admin/leads`, { headers: { cookie } });
    assert.equal(listing.status, 200);
    const body = await listing.json();
    assert.equal(body.total, 1);
    assert.equal(body.scope, 'kampai');
    assert.deepEqual(body.allowedOutlets, ['Kampai']);
    assert.deepEqual(body.leads.map(({ created_at, ...lead }) => lead), [{
        id: 1,
        name: 'Kampai Guest',
        mobile: '9876543210',
        outlet: 'Kampai',
        pax: 2,
        visit_date: '2026-10-01',
        table_number: '1',
        lead_source: 'Walk-in',
    }]);
    assert.match(body.leads[0].created_at, /^2026-|^20\d\d-/);
    assert.equal((await fetch(`${app.baseUrl}/api/admin/leads?outlet=${encodeURIComponent('Basque')}`, { headers: { cookie } })).status, 403);
    const csv = await (await fetch(`${app.baseUrl}/api/admin/export`, { headers: { cookie } })).text();
    assert.match(csv, /Kampai Guest/);
    assert.doesNotMatch(csv, /Basque Guest|Embassy Guest/);
  } finally {
    await app.close();
  }
});

test('serves the installable guest shell and its local GSAP runtime', async () => {
  const app = await startTestApp();
  try {
    const page = await fetch(`${app.baseUrl}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.match(page.headers.get('content-security-policy') || '', /default-src 'self'/);
    assert.match(html, /Come in\. Stay a while\./);
    assert.match(html, /Leave us your name and number—we’ll make sure every visit feels familiar\./);
    assert.match(html, /<body[^>]*class="guest-page"[^>]*data-brand="kampai"/);
    assert.match(html, /<select[^>]*id="outlet-select"[^>]*name="outlet"/);
    for (const brand of ['kampai', 'basque', 'embassy']) {
      assert.match(html, new RegExp(`class="brand-mark brand-mark--${brand}`));
    }
    assert.match(html, /<label[^>]*for="guest-name"[^>]*>Your name<\/label>/);
    assert.match(html, /<label[^>]*for="guest-mobile"[^>]*>Mobile number<\/label>/);
    assert.match(html, /<label[^>]*for="guest-pax"[^>]*>Number of guests<\/label>/);
    assert.match(html, /<label[^>]*for="visit-date"[^>]*>Date of visit<\/label>/);
    assert.match(html, /<label[^>]*for="table-number"[^>]*>Table number<\/label>/);
    assert.match(html, /<label[^>]*for="lead-source"[^>]*>Booking source<\/label>/);
    for (const source of ['Walk-in', 'District', 'EazyDiner', 'Dineout', 'Custom']) assert.match(html, new RegExp(`<option[^>]*value="${source}"`));
    assert.match(html, /id="custom-source"/);
    assert.match(html, /Join Kampai’s guest list/);
    assert.match(html, /manifest\.webmanifest/);
    for (const outlet of ['Kampai', 'Basque', 'Embassy — Connaught Place', 'Embassy — Elan Epic', 'Embassy — Vasant Kunj']) {
      assert.match(html, new RegExp(`<option[^>]*value="${outlet}"`));
    }
    assert.doesNotMatch(html, /class="venue-panel"/);
    assert.match(html, /href="\/admin"/);

    for (const path of [
      '/manifest.webmanifest',
      '/sw.js',
      '/guest.js',
      '/styles.css',
      '/icons/icon.svg',
      '/vendor/gsap.min.js',
      '/brands/kampai-interior.png',
      '/brands/basque-garden.jpg',
      '/brands/embassy-cp.jpg',
      '/brands/embassy-elan.jpg',
      '/brands/embassy-vk.jpg',
      '/brands/basque-garden.webp',
      '/brands/basque-logo.webp',
      '/brands/embassy-heritage.webp',
      '/fonts/cormorant-garamond.woff2',
      '/fonts/cormorant-sc.woff2',
      '/fonts/jost.woff2',
    ]) {
      assert.equal((await fetch(`${app.baseUrl}${path}`)).status, 200, path);
    }

    const guestScript = await (await fetch(`${app.baseUrl}/guest.js`)).text();
    assert.match(guestScript, /const selectedOutlet = outletSelect\.value;/);
    assert.match(guestScript, /outlet: selectedOutlet/);
  } finally {
    await app.close();
  }
});

test('rate limits repeated admin password failures from one client', async () => {
  const app = await startTestApp();
  try {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await request(`${app.baseUrl}/api/admin/login`, {
        method: 'POST',
        json: { username: 'avantika', password: 'wrong' },
      });
      assert.equal(response.status, 401);
    }
    const blocked = await request(`${app.baseUrl}/api/admin/login`, {
      method: 'POST',
      json: { username: 'avantika', password: 'correct horse battery staple' },
    });
    assert.equal(blocked.status, 429);
    assert.match(blocked.headers.get('retry-after') || '', /^\d+$/);
  } finally {
    await app.close();
  }
});

test('serves the compact multi-step reservation flow', async () => {
  const app = await startTestApp();
  try {
    const page = await fetch(`${app.baseUrl}/reserve?venue=basque&source=google`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /id="booking-steps"/);
    assert.match(html, /data-step="schedule"/);
    assert.match(html, /data-step="seating"/);
    assert.match(html, /data-step="details"/);
    assert.match(html, /id="party-minus"/);
    assert.match(html, /id="date-options"/);
    assert.match(html, /id="time-options"/);
    assert.match(html, /Restaurant assigns the final table/);
    assert.match(html, /\/vendor\/gsap\.min\.js/);
    assert.doesNotMatch(html, /booking-photo/);
    assert.doesNotMatch(html, /Avantika Hospitality Collection/);
    assert.doesNotMatch(html, /<select name="venue"/);
    assert.match(html, /<input name="venue" type="hidden">/);
    assert.equal((await fetch(`${app.baseUrl}/reserve-model.js`)).status, 200);
  } finally {
    await app.close();
  }
});

test('serves the protected guest-book shell with accessible controls', async () => {
  const app = await startTestApp();
  try {
    const page = await fetch(`${app.baseUrl}/admin`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<form[^>]*id="login-form"/);
    assert.match(html, /<label[^>]*for="admin-username"[^>]*>Username<\/label>/);
    assert.match(html, /<label[^>]*for="admin-password"[^>]*>Password<\/label>/);
    assert.match(html, /<h1[^>]*>Guest book<\/h1>/);
    assert.match(html, /<label[^>]*for="outlet-filter"[^>]*>Outlet<\/label>/);
    for (const heading of ['Guest', 'Mobile', 'Outlet', 'Guests', 'Visit date', 'Table', 'Source', 'Arrived']) assert.match(html, new RegExp(`<th[^>]*>${heading}</th>`));
    assert.match(html, /Download guest list/);
    assert.match(html, /Sign out/);
    const adminScriptResponse = await fetch(`${app.baseUrl}/admin.js`);
    assert.equal(adminScriptResponse.status, 200);
    const adminScript = await adminScriptResponse.text();
    assert.match(adminScript, /escapeHtml\(lead\.name\)/);
    assert.match(adminScript, /sheetLink\.hidden = payload\.scope !== 'all'/);
    assert.doesNotMatch(adminScript, /sheetCard\.hidden = payload\.scope !== 'all'/);
    assert.match(adminScript, /outletFilter\.value = ''/);
  } finally {
    await app.close();
  }
});
