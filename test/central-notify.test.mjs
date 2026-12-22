import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createApp } from '../src/server.mjs';

async function startTestApp(env) {
  const directory = mkdtempSync(join(tmpdir(), 'walkin-notify-'));
  Object.assign(process.env, env);
  const app = createApp({
    databasePath: join(directory, 'leads.db'),
    adminPassword: 'correct horse battery staple',
    companyPasswords: { kampai: 'a', basque: 'b', embassy: 'c' },
    sessionSecret: 'test-session-secret-that-is-long-enough',
    dashboardToken: 'test-dashboard-integration-token',
    secureCookies: false,
  });
  const server = createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await app.close();
      rmSync(directory, { recursive: true, force: true });
      for (const key of Object.keys(env)) delete process.env[key];
    },
  };
}

test('a check-in notifies the collector with that day and its windows', async () => {
  const received = [];
  const collector = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      received.push({ auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((resolve) => collector.listen(0, '127.0.0.1', resolve));
  const notifyUrl = `http://127.0.0.1:${collector.address().port}/central-notify`;

  const app = await startTestApp({ CENTRAL_NOTIFY_URL: notifyUrl, CENTRAL_NOTIFY_TOKEN: 'notify-token' });
  try {
    const response = await fetch(`${app.baseUrl}/api/leads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Guest', mobile: '9876543210', outlet: 'Kampai', pax: 4, visit_date: '2026-12-20', table_number: '8', lead_source: 'Walk-in' }),
    });
    assert.equal(response.status, 201);
    for (let i = 0; i < 40 && received.length === 0; i += 1) await new Promise((r) => setTimeout(r, 50));
    assert.equal(received.length, 1);
    assert.equal(received[0].auth, 'Bearer notify-token');
    const body = received[0].body;
    assert.equal(body.system, 'walk-in-leads');
    assert.equal(body.contract, 1);
    // today, 7 days, 30 days and month to date
    assert.equal(body.windows.length, 4);
    const day = body.windows[0];
    assert.equal(day.to, '2026-12-20');
    const kampai = day.days.find((d) => d.outlet === 'Kampai');
    assert.equal(kampai.metrics.walkins, 1);
    assert.equal(kampai.metrics.walkin_guests, 4);
    assert.equal(day.totals.find((t) => t.outlet === 'Kampai').metrics.customer_numbers_collected, 1);
    assert.doesNotMatch(JSON.stringify(body), /9876543210/);
  } finally {
    await app.close();
    await new Promise((resolve) => collector.close(resolve));
  }
});

test('with no collector configured a check-in still succeeds', async () => {
  const app = await startTestApp({});
  try {
    const response = await fetch(`${app.baseUrl}/api/leads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Guest', mobile: '9876543211', outlet: 'Basque', pax: 2, visit_date: '2026-12-20', table_number: '3', lead_source: 'Walk-in' }),
    });
    assert.equal(response.status, 201);
  } finally {
    await app.close();
  }
});
