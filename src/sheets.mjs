import { createSign } from 'node:crypto';

let cachedToken = null;
let tokenExpiresAt = 0;

export const SHEET_HEADERS = Object.freeze(['ID', 'Name', 'Mobile', 'Outlet', 'Guests', 'Visit date', 'Timestamp', 'Table', 'Source']);
export const SHEET_VALUE_INPUT_OPTION = 'RAW';

export function shouldWriteSheetHeaders(firstRow = []) {
  return firstRow.length === 0 || (firstRow[0] === 'ID' && firstRow[1] === 'Name');
}

export function leadToSheetRow(item) {
  return [item.id, item.name, item.mobile, item.outlet, item.pax, item.visit_date, item.created_at || new Date().toISOString(), item.table_number, item.lead_source];
}

function webhookValue(value, forceText = false) {
  if (typeof value !== 'string' || value.startsWith("'")) return value;
  return forceText || /^[=+\-@]/.test(value) ? `'${value}` : value;
}

function leadForWebhook(item) {
  return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, webhookValue(value, key === 'table_number')]));
}

export function leadToWebhookRow(item) {
  return leadToSheetRow(leadForWebhook(item));
}

/**
 * Mint or return a cached OAuth2 access token for Google Sheets API v4 using a Service Account.
 */
export async function getGoogleServiceAccountToken({ clientEmail, privateKey }) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && tokenExpiresAt > now + 60) {
    return cachedToken;
  }

  // Normalize private key (handles escaped newlines \n in env strings)
  const normalizedKey = privateKey.includes('\\n')
    ? privateKey.replace(/\\n/g, '\n')
    : privateKey;

  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claimSet = Buffer.from(
    JSON.stringify({
      iss: clientEmail,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    })
  ).toString('base64url');

  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claimSet}`);
  signer.end();
  const signature = signer.sign(normalizedKey, 'base64url');
  const jwt = `${header}.${claimSet}.${signature}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`Google OAuth2 token request failed (${tokenRes.status}): ${errText}`);
  }

  const tokenData = await tokenRes.json();
  cachedToken = tokenData.access_token;
  tokenExpiresAt = now + (tokenData.expires_in || 3600);
  return cachedToken;
}

/**
 * Append row(s) to a Google Sheet using Google Sheets API v4.
 */
export async function appendToGoogleSheet({
  spreadsheetId,
  sheetName = 'Sheet1',
  clientEmail,
  privateKey,
  rows,
  headers = SHEET_HEADERS,
  headerCheck = shouldWriteSheetHeaders,
}) {
  const token = await getGoogleServiceAccountToken({ clientEmail, privateKey });
  const tab = `'${String(sheetName).replace(/'/g, "''")}'`;
  const lastColumn = String.fromCharCode(64 + Math.min(headers.length, 26));
  const range = `${tab}!A:${lastColumn}`;
  const headerRange = `${tab}!A1:${lastColumn}1`;
  const headerBaseUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values/${encodeURIComponent(headerRange)}`;
  const headerReadResponse = await fetch(headerBaseUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!headerReadResponse.ok) {
    const errText = await headerReadResponse.text();
    throw new Error(`Google Sheets header check failed (${headerReadResponse.status}): ${errText}`);
  }
  const headerData = await headerReadResponse.json();
  if (headerCheck(headerData.values?.[0] || [])) {
    const headerResponse = await fetch(`${headerBaseUrl}?valueInputOption=${SHEET_VALUE_INPUT_OPTION}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ range: headerRange, majorDimension: 'ROWS', values: [headers] }),
    });
    if (!headerResponse.ok) {
      const errText = await headerResponse.text();
      throw new Error(`Google Sheets header update failed (${headerResponse.status}): ${errText}`);
    }
  }
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values/${encodeURIComponent(range)}:append?valueInputOption=${SHEET_VALUE_INPUT_OPTION}&insertDataOption=INSERT_ROWS`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      range,
      majorDimension: 'ROWS',
      values: rows,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Google Sheets API append failed (${response.status}): ${errText}`);
  }

  return response.json();
}

/**
 * Create the tab when the spreadsheet does not have it yet, so the first opt-in can be appended.
 */
export async function ensureSheetTab({ spreadsheetId, sheetName, clientEmail, privateKey }) {
  const token = await getGoogleServiceAccountToken({ clientEmail, privateKey });
  const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title`;
  const meta = await fetch(metaUrl, { headers: { Authorization: `Bearer ${token}` } });
  if (!meta.ok) {
    const errText = await meta.text();
    throw new Error(`Google Sheets read failed (${meta.status}): ${errText}`);
  }
  const titles = ((await meta.json()).sheets || []).map((sheet) => sheet.properties?.title);
  if (titles.includes(sheetName)) return { created: false };
  const response = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ requests: [{ addSheet: { properties: { title: sheetName } } }] }),
    }
  );
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Google Sheets tab creation failed (${response.status}): ${errText}`);
  }
  return { created: true };
}

export const FEEDBACK_OPTIN_HEADERS = Object.freeze(['Name', 'Mobile', 'Birthday', 'Outlet', 'Rating', 'Feedback date', 'Opted in']);

// One new row for every guest who takes the discount opt-in.
export function feedbackOptInToSheetRow(record) {
  const incentive = record.incentive || {};
  return [incentive.name || record.name, incentive.mobile || record.mobile, incentive.birthday, record.outlet, record.rating,
    record.created_at, incentive.at || new Date().toISOString()];
}

export function shouldWriteFeedbackHeaders(firstRow = []) {
  return firstRow.length === 0;
}

/**
 * High-level helper to sync a single lead or batch of leads to Google Sheets.
 */
export async function syncLeadToGoogleSheets({
  lead,
  leads,
  config = {},
}) {
  const {
    googleSheetId = process.env.GOOGLE_SHEET_ID,
    googleServiceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    googlePrivateKey = process.env.GOOGLE_PRIVATE_KEY,
    googleSheetName = process.env.GOOGLE_SHEET_NAME || 'Sheet1',
    googleSheetWebhookUrl = process.env.GOOGLE_SHEET_WEBHOOK_URL,
  } = config;

  // 1. If Google Service Account is configured, use official Google Sheets API v4
  if (googleSheetId && googleServiceAccountEmail && googlePrivateKey) {
    const list = leads || (lead ? [lead] : []);
    if (!list.length) return { count: 0 };

    const rows = list.map(leadToSheetRow);

    await appendToGoogleSheet({
      spreadsheetId: googleSheetId,
      sheetName: googleSheetName,
      clientEmail: googleServiceAccountEmail,
      privateKey: googlePrivateKey,
      rows,
    });

    return { success: true, api: 'google_sheets_v4', count: rows.length };
  }

  // 2. If Google Sheet Webhook / Apps Script is configured
  if (googleSheetWebhookUrl) {
    const list = leads || (lead ? [lead] : []);
    const rows = list.map(leadToWebhookRow);
    const safeLeads = list.map(leadForWebhook);
    const res = await fetch(googleSheetWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: leads ? 'bulk_sync' : 'append_lead',
        leads: safeLeads,
        lead: safeLeads[0],
        headers: SHEET_HEADERS,
        rows,
        timestamp: new Date().toISOString(),
      }),
    });

    if (!res.ok) {
      throw new Error(`Google Sheets webhook failed with HTTP ${res.status}`);
    }
    return { success: true, api: 'webhook', count: list.length };
  }

  return { success: false, notConfigured: true };
}

export const LOYALTY_SHEET_DEFAULT_NAME = 'Loyalty';
export const LOYALTY_HEADERS = Object.freeze([
  'Name', 'Mobile', 'Birthday', 'Outlets visited', 'Visits', 'Points balance', 'Points value (INR)',
  'Last visit date', 'Last visit amount', 'Opted in', 'Offer status', 'Offer sent', 'Due an offer', 'Updated',
]);

export function loyaltyToSheetRow(guest) {
  return [
    guest.name,
    guest.mobile,
    guest.birthday || '',
    (guest.outlets || []).join(', '),
    guest.visits || 0,
    guest.points || 0,
    (guest.points || 0) * (guest.pointValueRupees || 1),
    guest.last_visit_at || '',
    guest.last_visit_amount === null || guest.last_visit_amount === undefined ? '' : guest.last_visit_amount,
    guest.opted_in_at || '',
    guest.offer_status || 'none',
    guest.offer_sent_at || '',
    guest.due_offer ? 'Yes' : 'No',
    new Date().toISOString(),
  ];
}

export function shouldWriteLoyaltyHeaders(firstRow = []) {
  return firstRow.length === 0 || firstRow[0] === 'Name';
}

function columnLetter(count) {
  let letters = '';
  let n = count;
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Write the loyalty tab: existing guests are updated in place by mobile number, new guests are appended.
 * Only the named tab is touched, so the sheet's other tabs are never overwritten.
 */
export async function syncLoyaltyRows({
  spreadsheetId,
  sheetName = LOYALTY_SHEET_DEFAULT_NAME,
  clientEmail,
  privateKey,
  token,
  guests = [],
  headers = LOYALTY_HEADERS,
}) {
  if (!guests.length) return { updated: 0, appended: 0 };
  const accessToken = token || await getGoogleServiceAccountToken({ clientEmail, privateKey });
  const tab = `'${String(sheetName).replace(/'/g, "''")}'`;
  const lastColumn = columnLetter(headers.length);
  const auth = { Authorization: `Bearer ${accessToken}` };
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`;

  // Header row: write it only when the tab is empty or already ours.
  const headerRange = `${tab}!A1:${lastColumn}1`;
  const headerRead = await fetch(`${base}/values/${encodeURIComponent(headerRange)}`, { headers: auth });
  if (!headerRead.ok) throw new Error(`Google Sheets header check failed (${headerRead.status}): ${await headerRead.text()}`);
  const headerValues = (await headerRead.json()).values?.[0] || [];
  if (shouldWriteLoyaltyHeaders(headerValues)) {
    const response = await fetch(`${base}/values/${encodeURIComponent(headerRange)}?valueInputOption=${SHEET_VALUE_INPUT_OPTION}`, {
      method: 'PUT',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ range: headerRange, majorDimension: 'ROWS', values: [headers] }),
    });
    if (!response.ok) throw new Error(`Google Sheets header update failed (${response.status}): ${await response.text()}`);
  }

  // Which mobile numbers already have a row, so we update instead of duplicating.
  const mobileRange = `${tab}!B2:B`;
  const mobileRead = await fetch(`${base}/values/${encodeURIComponent(mobileRange)}`, { headers: auth });
  if (!mobileRead.ok) throw new Error(`Google Sheets read failed (${mobileRead.status}): ${await mobileRead.text()}`);
  const existing = (await mobileRead.json()).values || [];
  const rowByMobile = new Map();
  existing.forEach((cells, index) => {
    const mobile = String(cells?.[0] || '').trim();
    if (mobile) rowByMobile.set(mobile, index + 2);
  });

  const updates = [];
  const appends = [];
  for (const guest of guests) {
    const row = loyaltyToSheetRow(guest);
    const rowNumber = rowByMobile.get(String(guest.mobile));
    if (rowNumber) updates.push({ range: `${tab}!A${rowNumber}:${lastColumn}${rowNumber}`, values: [row] });
    else appends.push(row);
  }

  if (updates.length) {
    const response = await fetch(`${base}/values:batchUpdate`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ valueInputOption: SHEET_VALUE_INPUT_OPTION, data: updates }),
    });
    if (!response.ok) throw new Error(`Google Sheets loyalty update failed (${response.status}): ${await response.text()}`);
  }

  if (appends.length) {
    const range = `${tab}!A:${lastColumn}`;
    const response = await fetch(`${base}/values/${encodeURIComponent(range)}:append?valueInputOption=${SHEET_VALUE_INPUT_OPTION}&insertDataOption=INSERT_ROWS`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ range, majorDimension: 'ROWS', values: appends }),
    });
    if (!response.ok) throw new Error(`Google Sheets loyalty append failed (${response.status}): ${await response.text()}`);
  }

  return { updated: updates.length, appended: appends.length };
}
