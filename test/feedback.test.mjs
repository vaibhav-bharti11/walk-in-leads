import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/server.mjs';
import { createFeedbackStore } from '../src/feedback.mjs';
import { handleWhatsAppMessage } from '../src/feedback-whatsapp.mjs';

const env = { FEEDBACK_GOOGLE_REVIEW_URLS: JSON.stringify({ basque: 'https://search.google.com/local/writereview?placeid=TEST' }) };

async function start({ whatsapp = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-'));
  const sent = [];
  const app = createApp({
    databasePath: join(directory, 'leads.db'), adminPassword: 'a', sessionSecret: 'test-session-secret-that-is-long-enough', secureCookies: false,
    companyPasswords: { kampai: 'k', basque: 'basque pw', embassy: 'e' },
    whatsappSend: async (to, message) => sent.push({ to, message }), whatsappAppSecret: 'appsecret', whatsappVerifyToken: 'verify', feedbackEnv: { ...env, WHATSAPP_DISPLAY_NUMBER: '+91 98765 43210' }, whatsappEnabled: whatsapp,
  });
  const server = createServer(app.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, sent, close: async () => { await new Promise((r) => server.close(r)); await app.close(); rmSync(directory, { recursive: true, force: true }); } };
}
const post = (url, json, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(json) });

test('scan page: high rating gets the Google review link, low rating gets nothing', async () => {
  const t = await start();
  try {
    const guest = { name: 'Asha Rao', mobile: '9876543210', visited_before: 'yes' };
    const high = await (await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 5, ...guest, request_id: randomUUID() })).json();
    assert.equal(high.askGoogleReview, true);
    assert.match(high.googleReviewUrl, /writereview/);
    const four = await (await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 4, ...guest, request_id: randomUUID() })).json();
    assert.equal(four.askGoogleReview, true);
    const lowId = randomUUID();
    const low = await (await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 3, comment: 'slow service', ...guest, request_id: lowId })).json();
    assert.equal(low.ok, true);
    assert.equal(low.askGoogleReview, false);
    const again = await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 3, comment: 'slow service', ...guest, request_id: lowId });
    assert.equal(again.status, 201);
    assert.equal((await post(`${t.base}/api/feedback`, { venue: 'nope', rating: 3, request_id: randomUUID() })).status, 400);
    assert.equal((await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 6, request_id: randomUUID() })).status, 400);
  } finally { await t.close(); }
});

test('admin sees only own outlet feedback', async () => {
  const t = await start();
  try {
    const guest = { name: 'Asha Rao', mobile: '9876543210', visited_before: 'yes' };
    await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 2, ...guest, request_id: randomUUID() });
    await post(`${t.base}/api/feedback`, { venue: 'kampai', rating: 5, ...guest, request_id: randomUUID() });
    assert.equal((await fetch(`${t.base}/api/admin/feedback`)).status, 401);
    const login = await post(`${t.base}/api/admin/login`, { username: 'basque', password: 'basque pw' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const data = await (await fetch(`${t.base}/api/admin/feedback`, { headers: { cookie } })).json();
    assert.equal(data.total, 1);
    assert.equal(data.feedback[0].outlet, 'Basque');
    assert.equal((await fetch(`${t.base}/api/admin/feedback?outlet=Kampai`, { headers: { cookie } })).status, 403);
  } finally { await t.close(); }
});

test('WhatsApp webhook rejects bad signatures and runs the full conversation', async () => {
  const t = await start({ whatsapp: true });
  try {
    const body = (id, message) => JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id, from: '919876543210', ...message }] } }] }] });
    const sign = (raw) => 'sha256=' + createHmac('sha256', 'appsecret').update(raw).digest('hex');
    const send = (raw, signature = sign(raw)) => fetch(`${t.base}/api/whatsapp/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, body: raw });
    const bad = body('w0', { type: 'text', text: { body: 'feedback basque' } });
    assert.equal((await send(bad, 'sha256=00')).status, 401);
    assert.equal(t.sent.length, 0);
    assert.equal((await fetch(`${t.base}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=123`)).status, 200);
    assert.equal((await fetch(`${t.base}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=123`)).status, 403);
    const wait = () => new Promise((r) => setTimeout(r, 150));
    await send(body('w1', { type: 'text', text: { body: 'FEEDBACK basque' } })); await wait();
    await send(body('w2', { type: 'interactive', interactive: { list_reply: { id: 'rating:5', title: '5' } } })); await wait();
    await send(body('w3', { type: 'text', text: { body: 'Loved the pasta' } })); await wait();
    assert.equal(t.sent.length, 4);
    assert.match(JSON.stringify(t.sent[3].message), /writereview/);
    const login = await post(`${t.base}/api/admin/login`, { username: 'basque', password: 'basque pw' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const data = await (await fetch(`${t.base}/api/admin/feedback`, { headers: { cookie } })).json();
    assert.equal(data.feedback[0].comment, 'Loved the pasta');
    assert.equal(data.feedback[0].mobile, '9876543210');
  } finally { await t.close(); }
});

test('WhatsApp: low rating gets thanks only; duplicates and stray messages are ignored', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-wa-'));
  const store = createFeedbackStore({ databasePath: join(directory, 'f.db') });
  const msg = (id, extra) => ({ id, from: '919876543210', ...extra });
  try {
    assert.deepEqual(await handleWhatsAppMessage(store, msg('a0', { type: 'text', text: { body: 'hello' } }), env), []);
    const first = await handleWhatsAppMessage(store, msg('a1', { type: 'text', text: { body: 'feedback' } }), env);
    assert.match(JSON.stringify(first), /Which restaurant/);
    assert.deepEqual(await handleWhatsAppMessage(store, msg('a1', { type: 'text', text: { body: 'feedback' } }), env), []);
    await handleWhatsAppMessage(store, msg('a2', { type: 'interactive', interactive: { list_reply: { id: 'venue:basque', title: 'Basque' } } }), env);
    await handleWhatsAppMessage(store, msg('a3', { type: 'text', text: { body: '2' } }), env);
    const done = await handleWhatsAppMessage(store, msg('a4', { type: 'text', text: { body: 'skip' } }), env);
    assert.equal(done.length, 1);
    assert.doesNotMatch(JSON.stringify(done), /google|writereview/i);
  } finally { await store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('WhatsApp bot is off by default: no webhook, no QR number', async () => {
  const t = await start();
  try {
    assert.equal((await fetch(`${t.base}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=x`)).status, 404);
    assert.equal((await post(`${t.base}/api/whatsapp/webhook`, {})).status, 404);
    assert.equal((await (await fetch(`${t.base}/api/feedback-config?venue=basque`)).json()).whatsappNumber, null);
  } finally { await t.close(); }
});

test('scan page: food and service ratings are stored and the lower average decides the review ask', async () => {
  const t = await start();
  try {
    const guest = { name: 'Asha Rao', mobile: '9876543210', visited_before: 'yes' };
    const good = await (await post(`${t.base}/api/feedback`, { venue: 'basque', food_rating: 5, service_rating: 5, ...guest, request_id: randomUUID() })).json();
    assert.equal(good.askGoogleReview, true);
    const mixed = await (await post(`${t.base}/api/feedback`, { venue: 'basque', food_rating: 5, service_rating: 2, ...guest, request_id: randomUUID() })).json();
    assert.equal(mixed.askGoogleReview, false);
    assert.equal((await post(`${t.base}/api/feedback`, { venue: 'basque', food_rating: 5, ...guest, request_id: randomUUID() })).status, 400);
  } finally { await t.close(); }
});

test('scan page: name and visited-before are required, the number is optional', async () => {
  const t = await start();
  try {
    const noName = await (await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 5, visited_before: 'no', request_id: randomUUID() })).json();
    assert.match(noName.error, /name/i);
    const noVisit = await (await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 5, name: 'Asha Rao', request_id: randomUUID() })).json();
    assert.match(noVisit.error, /visited/i);
    const badMobile = await (await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 5, name: 'Asha Rao', mobile: '12345', visited_before: 'yes', request_id: randomUUID() })).json();
    assert.match(badMobile.error, /mobile/i);
    const ok = await post(`${t.base}/api/feedback`, { venue: 'basque', rating: 5, name: 'Asha Rao', visited_before: 'yes', request_id: randomUUID() });
    assert.equal(ok.status, 201);
    assert.equal(typeof (await ok.json()).id, 'string');
  } finally { await t.close(); }
});

test('scan page: the visited-before answer is stored and the Embassy wording differs', async () => {
  const t = await start();
  try {
    assert.equal((await (await fetch(`${t.base}/api/feedback-config?venue=basque`)).json()).visitedQuestion, 'Have you visited us before?');
    assert.equal((await (await fetch(`${t.base}/api/feedback-config?venue=embassy-vk`)).json()).visitedQuestion, 'Have you visited us or any of our other outlets before?');
    const config = await (await fetch(`${t.base}/api/feedback-config?venue=basque`)).json();
    assert.equal(config.image, '/brands/basque-garden.jpg');
    const login = await post(`${t.base}/api/admin/login`, { username: 'basque', password: 'basque pw' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    await post(`${t.base}/api/feedback`, { venue: 'basque', food_rating: 5, service_rating: 4, name: 'Asha Rao', visited_before: 'yes', request_id: randomUUID() });
    await post(`${t.base}/api/feedback`, { venue: 'basque', food_rating: 3, service_rating: 3, name: 'Ravi Shah', visited_before: 'no', request_id: randomUUID() });
    const data = await (await fetch(`${t.base}/api/admin/feedback`, { headers: { cookie } })).json();
    assert.equal(data.total, 2);
    assert.equal(data.byOutlet.Basque, 2);
    assert.equal(data.feedback.filter((item) => item.visited_before === true).length, 1);
    assert.equal(data.feedback.filter((item) => item.visited_before === false).length, 1);
  } finally { await t.close(); }
});

test('discount opt-in: name, number and birthday are saved once and linked to the feedback', async () => {
  const t = await start();
  try {
    const created = await (await post(`${t.base}/api/feedback`, { venue: 'basque', food_rating: 4, service_rating: 4, name: 'Asha Rao', visited_before: 'no', request_id: randomUUID() })).json();
    assert.equal((await post(`${t.base}/api/feedback/incentive`, { id: created.id, name: 'Asha Rao', mobile: '12345', birthday: '1994-02-11' })).status, 400);
    assert.equal((await post(`${t.base}/api/feedback/incentive`, { id: created.id, name: 'Asha Rao', mobile: '9876543210', birthday: '2999-02-11' })).status, 400);
    assert.equal((await post(`${t.base}/api/feedback/incentive`, { id: 'nope', name: 'Asha Rao', mobile: '9876543210', birthday: '1994-02-11' })).status, 404);
    const opted = await post(`${t.base}/api/feedback/incentive`, { id: created.id, name: 'Asha Rao', mobile: '+91 98765 43210', birthday: '1994-02-11' });
    assert.equal(opted.status, 201);
    const again = await post(`${t.base}/api/feedback/incentive`, { id: created.id, name: 'Asha Rao', mobile: '9876543210', birthday: '1994-02-11' });
    assert.equal(again.status, 200);
    assert.equal((await again.json()).alreadyOptedIn, true);
    const login = await post(`${t.base}/api/admin/login`, { username: 'basque', password: 'basque pw' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const data = await (await fetch(`${t.base}/api/admin/feedback`, { headers: { cookie } })).json();
    const item = data.feedback[0];
    assert.equal(item.mobile, '9876543210');
    assert.equal(item.incentive.birthday, '1994-02-11');
    assert.equal(item.incentive.opt_in, true);
  } finally { await t.close(); }
});
