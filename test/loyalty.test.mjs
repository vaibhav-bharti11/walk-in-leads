import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createApp } from '../src/server.mjs';
import { createLoyaltyStore, loyaltyRules, offerMessage, pointsForBill, renderOfferMessage, validateSettings } from '../src/loyalty.mjs';

async function start(env = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'loyalty-'));
  const app = createApp({
    databasePath: join(directory, 'leads.db'),
    adminPassword: 'a',
    sessionSecret: 'test-session-secret-that-is-long-enough',
    secureCookies: false,
    companyPasswords: { kampai: 'k', basque: 'basque pw', embassy: 'e' },
    feedbackEnv: env,
  });
  const server = createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: async () => { await new Promise((resolve) => server.close(resolve)); await app.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}

const post = (url, json, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(json) });
const get = (url, headers = {}) => fetch(url, { headers });

async function signIn(base, username, password) {
  const response = await post(`${base}/api/admin/login`, { username, password });
  return response.headers.get('set-cookie').split(';')[0];
}

test('rules default to the reported programme and follow the environment', () => {
  const defaults = loyaltyRules({});
  assert.equal(defaults.rupeesPerPoint, 100);
  assert.equal(defaults.pointValueRupees, 1);
  assert.equal(defaults.minRedeemPoints, 100);
  assert.equal(defaults.redeemStepPoints, 100);
  assert.equal(defaults.expiryMonths, 12);
  const custom = loyaltyRules({ LOYALTY_RUPEES_PER_POINT: '50', LOYALTY_MIN_REDEEM_POINTS: '200' });
  assert.equal(custom.rupeesPerPoint, 50);
  assert.equal(custom.minRedeemPoints, 200);
  assert.equal(pointsForBill(540, custom), 10);
  assert.equal(pointsForBill(99, defaults), 0);
  assert.equal(pointsForBill(null, defaults), 0);
  assert.match(offerMessage({ name: 'Asha Rao', outlet: 'Basque' }, defaults), /^Hi Asha, thank you for the feedback at Basque\./);
  assert.equal(renderOfferMessage('{name} gets {discount} and {drink} at {outlet}.', { name: 'Ravi Shah', outlet: 'Kampai', discount: '15% off', drink: 'a dessert' }), 'Ravi gets 15% off and a dessert at Kampai.');
  assert.throws(() => validateSettings({ minRedeemPoints: 150, redeemStepPoints: 100 }, defaults), /multiple of the redemption step/);
  assert.throws(() => validateSettings({ rupeesPerPoint: 0 }, defaults), /between/);
});

test('the discount opt-in enrols the guest and queues the WhatsApp offer', async () => {
  const t = await start();
  try {
    const submitted = await (await post(`${t.base}/api/feedback`, { venue: 'basque', food_rating: 5, service_rating: 4, name: 'Asha Rao', visited_before: 'no', request_id: randomUUID() })).json();
    const optIn = await post(`${t.base}/api/feedback/incentive`, { id: submitted.id, name: 'Asha Rao', mobile: '9876543210', birthday: '1992-06-14' });
    assert.equal(optIn.status, 201);
    const body = await optIn.json();
    assert.equal(body.loyalty.enrolled, true);

    const cookie = await signIn(t.base, 'avantika', 'a');
    const desk = await (await get(`${t.base}/api/admin/loyalty`, { cookie })).json();
    assert.equal(desk.guests.length, 1);
    assert.equal(desk.guests[0].name, 'Asha Rao');
    assert.equal(desk.guests[0].points, 0);
    assert.equal(desk.offers.length, 1);
    assert.equal(desk.offers[0].status, 'pending');
    assert.match(desk.offers[0].message, /10% off your bill/);
    assert.equal(desk.settings.minRedeemPoints, 100);

    // A second opt-in for the same guest does not queue a duplicate offer.
    const second = await (await post(`${t.base}/api/feedback`, { venue: 'basque', food_rating: 5, service_rating: 5, name: 'Asha Rao', visited_before: 'yes', request_id: randomUUID() })).json();
    await post(`${t.base}/api/feedback/incentive`, { id: second.id, name: 'Asha Rao', mobile: '9876543210', birthday: '1992-06-14' });
    const again = await (await get(`${t.base}/api/admin/loyalty`, { cookie })).json();
    assert.equal(again.offers.length, 1);

    const sent = await post(`${t.base}/api/admin/loyalty/offer`, { id: again.offers[0].id }, { cookie });
    assert.equal(sent.status, 200);
    assert.equal((await sent.json()).offer.status, 'sent');
    const after = await (await get(`${t.base}/api/admin/loyalty`, { cookie })).json();
    assert.equal(after.offers.length, 0);
  } finally { await t.close(); }
});

test('visits award points and redemption deducts them with a code', async () => {
  const t = await start();
  try {
    const cookie = await signIn(t.base, 'avantika', 'a');
    const added = await post(`${t.base}/api/admin/loyalty/guest`, { name: 'Meera Kapoor', mobile: '9811122233', birthday: '1988-11-02', outlet: 'Kampai' }, { cookie });
    assert.equal(added.status, 201);
    assert.equal((await added.json()).guest.points, 0);

    const visit = await post(`${t.base}/api/admin/loyalty/visit`, { mobile: '9811122233', outlet: 'Kampai', bill_amount: 2450 }, { cookie });
    assert.equal(visit.status, 201);
    const afterVisit = await visit.json();
    assert.equal(afterVisit.awarded, 24);
    assert.equal(afterVisit.guest.points, 24);

    await post(`${t.base}/api/admin/loyalty/visit`, { mobile: '9811122233', outlet: 'Kampai', bill_amount: 8000 }, { cookie });
    const detail = await (await get(`${t.base}/api/admin/loyalty/guest?mobile=9811122233`, { cookie })).json();
    assert.equal(detail.guest.points, 104);
    assert.equal(detail.guest.visits, 2);
    assert.equal(detail.events.length, 2);

    const tooMany = await post(`${t.base}/api/admin/loyalty/redeem`, { mobile: '9811122233', outlet: 'Kampai', points: 200 }, { cookie });
    assert.equal(tooMany.status, 400);
    const badStep = await post(`${t.base}/api/admin/loyalty/redeem`, { mobile: '9811122233', outlet: 'Kampai', points: 50 }, { cookie });
    assert.equal(badStep.status, 400);

    const redeem = await post(`${t.base}/api/admin/loyalty/redeem`, { mobile: '9811122233', outlet: 'Kampai', points: 100 }, { cookie });
    assert.equal(redeem.status, 201);
    const redeemed = await redeem.json();
    assert.match(redeemed.code, /^LV-[A-Z0-9]{6}$/);
    assert.equal(redeemed.valueRupees, 100);
    assert.equal(redeemed.guest.points, 4);

    const unknown = await post(`${t.base}/api/admin/loyalty/visit`, { mobile: '9000000000', outlet: 'Kampai', bill_amount: 500 }, { cookie });
    assert.equal(unknown.status, 404);
  } finally { await t.close(); }
});

test('outlet logins only see and touch their own guests', async () => {
  const t = await start();
  try {
    const admin = await signIn(t.base, 'avantika', 'a');
    await post(`${t.base}/api/admin/loyalty/guest`, { name: 'Ravi Shah', mobile: '9800011122', outlet: 'Basque', birthday: '1991-02-03' }, { cookie: admin });
    await post(`${t.base}/api/admin/loyalty/guest`, { name: 'Nikhil Verma', mobile: '9800033344', outlet: 'Kampai', birthday: '1988-11-20' }, { cookie: admin });

    const kampai = await signIn(t.base, 'kampai', 'k');
    const desk = await (await get(`${t.base}/api/admin/loyalty`, { cookie: kampai })).json();
    assert.deepEqual(desk.guests.map((guest) => guest.name), ['Nikhil Verma']);
    assert.deepEqual(desk.allowedOutlets, ['Kampai']);
    assert.equal((await get(`${t.base}/api/admin/loyalty?outlet=Basque`, { cookie: kampai })).status, 403);
    assert.equal((await get(`${t.base}/api/admin/loyalty/guest?mobile=9800011122`, { cookie: kampai })).status, 403);
    assert.equal((await post(`${t.base}/api/admin/loyalty/visit`, { mobile: '9800011122', outlet: 'Basque', bill_amount: 900 }, { cookie: kampai })).status, 403);
    assert.equal((await get(`${t.base}/api/admin/loyalty`)).status, 401);
  } finally { await t.close(); }
});

test('points stop counting once they expire', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'loyalty-store-'));
  const store = createLoyaltyStore({ databasePath: join(directory, 'leads.db'), env: { LOYALTY_EXPIRY_MONTHS: '1' } });
  try {
    await store.upsertGuest({ name: 'Priya Sethi', mobile: '9765432100', outlet: 'Embassy — Vasant Kunj', source: 'staff' });
    await store.logVisit({ mobile: '9765432100', outlet: 'Embassy — Vasant Kunj', bill_amount: 1500 });
    let detail = await store.guestDetail('9765432100');
    assert.equal(detail.guest.points, 15);
    // Age the visit past the expiry window.
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(directory, 'leads.db'));
    db.exec("UPDATE loyalty_events SET expires_at = '2020-01-01T00:00:00.000Z'");
    db.close();
    detail = await store.guestDetail('9765432100');
    assert.equal(detail.guest.points, 0);
    assert.equal(detail.guest.visits, 1);
  } finally {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the dashboard changes the offer and the mechanics without code', async () => {
  const t = await start();
  try {
    const cookie = await signIn(t.base, 'avantika', 'a');
    const submitted = await (await post(`${t.base}/api/feedback`, { venue: 'basque', food_rating: 5, service_rating: 5, name: 'Asha Rao', visited_before: 'no', request_id: randomUUID() })).json();
    await post(`${t.base}/api/feedback/incentive`, { id: submitted.id, name: 'Asha Rao', mobile: '9876543210', birthday: '1992-06-14' });

    let desk = await (await get(`${t.base}/api/admin/loyalty`, { cookie })).json();
    assert.match(desk.offers[0].message, /10% off your bill/);
    assert.equal(desk.canEditDefault, true);

    const saved = await post(`${t.base}/api/admin/loyalty/settings`, {
      scope: '',
      offerDiscount: '15% off your bill',
      offerDrink: 'a free dessert',
      offerMessage: '{name}, {outlet} owes you {discount} and {drink}.',
    }, { cookie });
    assert.equal(saved.status, 200);
    desk = await (await get(`${t.base}/api/admin/loyalty`, { cookie })).json();
    assert.equal(desk.offers[0].message, 'Asha, Basque owes you 15% off your bill and a free dessert.');
    assert.equal(desk.settings.offerDiscount, '15% off your bill');

    const mechanics = await post(`${t.base}/api/admin/loyalty/settings`, {
      scope: '', rupeesPerPoint: 50, minRedeemPoints: 200, redeemStepPoints: 100, expiryMonths: 6,
    }, { cookie });
    assert.equal(mechanics.status, 200);
    const visit = await (await post(`${t.base}/api/admin/loyalty/visit`, { mobile: '9876543210', outlet: 'Basque', bill_amount: 1000 }, { cookie })).json();
    assert.equal(visit.awarded, 20);
    const belowMin = await post(`${t.base}/api/admin/loyalty/redeem`, { mobile: '9876543210', outlet: 'Basque', points: 100 }, { cookie });
    assert.equal(belowMin.status, 400);
    assert.match((await belowMin.json()).error, /smallest redemption is 200/);

    const badStep = await post(`${t.base}/api/admin/loyalty/settings`, { scope: '', minRedeemPoints: 250, redeemStepPoints: 100 }, { cookie });
    assert.equal(badStep.status, 400);

    const outlet = await post(`${t.base}/api/admin/loyalty/settings`, { scope: 'Kampai', offerDiscount: '20% off your bill' }, { cookie });
    assert.equal(outlet.status, 200);
    const overview = (await outlet.json()).overview;
    assert.equal(overview.outlets.Kampai.customised, true);
    assert.equal(overview.outlets.Kampai.settings.offerDiscount, '20% off your bill');
    assert.equal(overview.outlets.Kampai.settings.offerDrink, 'a free dessert');
    assert.equal(overview.outlets.Basque.settings.offerDiscount, '15% off your bill');
    assert.equal(overview.default.offerDiscount, '15% off your bill');
  } finally { await t.close(); }
});

test('outlet logins change their own offer but not the shared default', async () => {
  const t = await start();
  try {
    const kampai = await signIn(t.base, 'kampai', 'k');
    const own = await post(`${t.base}/api/admin/loyalty/settings`, { scope: 'Kampai', offerDrink: 'a free coffee' }, { cookie: kampai });
    assert.equal(own.status, 200);
    assert.equal((await post(`${t.base}/api/admin/loyalty/settings`, { scope: '', offerDrink: 'a free coffee' }, { cookie: kampai })).status, 403);
    assert.equal((await post(`${t.base}/api/admin/loyalty/settings`, { scope: 'Basque', offerDrink: 'a free coffee' }, { cookie: kampai })).status, 403);
    const desk = await (await get(`${t.base}/api/admin/loyalty`, { cookie: kampai })).json();
    assert.equal(desk.canEditDefault, false);
    assert.equal(desk.settings.offerDrink, 'a free coffee');
    assert.deepEqual(Object.keys(desk.overview.outlets), ['Kampai']);
  } finally { await t.close(); }
});

test('loyalty lives inside the CRM behind the one sign-in', async () => {
  const t = await start();
  try {
    const redirect = await fetch(`${t.base}/loyalty`, { redirect: 'manual' });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get('location'), '/admin#loyalty-report');
    const page = await (await fetch(`${t.base}/admin`)).text();
    assert.match(page, /id="loyalty-report"/);
    assert.match(page, /id="loyalty-panel"/);
    assert.match(page, /\/loyalty-panel\.js/);
    assert.doesNotMatch(page, /Open Loyalty Desk/);
    assert.equal((await fetch(`${t.base}/loyalty-panel.js`)).status, 200);
    assert.equal((await fetch(`${t.base}/loyalty.css`)).status, 200);
    assert.equal((await fetch(`${t.base}/loyalty.js`)).status, 404);
    assert.equal((await fetch(`${t.base}/loyalty.html`)).status, 404);
  } finally { await t.close(); }
});

test('the loyalty form cannot enrol a guest without a birth date', async () => {
  const t = await start();
  try {
    const cookie = await signIn(t.base, 'avantika', 'a');
    const refused = await post(`${t.base}/api/admin/loyalty/guest`, { name: 'No Birthday', mobile: '9800055566', outlet: 'Kampai' }, { cookie });
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /birthday/i);
    assert.equal((await get(`${t.base}/api/admin/loyalty`, { cookie })).status, 200);
    const desk = await (await get(`${t.base}/api/admin/loyalty`, { cookie })).json();
    assert.deepEqual(desk.guests.map((guest) => guest.name), []);
    // The same guest saves once the form carries a birth date, and lands in the roster the owner counts.
    const saved = await post(`${t.base}/api/admin/loyalty/guest`, { name: 'No Birthday', mobile: '9800055566', outlet: 'Kampai', birthday: '1990-04-02' }, { cookie });
    assert.equal(saved.status, 201);
    const after = await (await get(`${t.base}/api/admin/loyalty`, { cookie })).json();
    assert.deepEqual(after.guests.map((guest) => guest.name), ['No Birthday']);
    assert.equal(after.guests[0].birthday, '1990-04-02');
  } finally { await t.close(); }
});
