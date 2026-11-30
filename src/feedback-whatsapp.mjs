import { createHmac, timingSafeEqual } from 'node:crypto';
import { VENUES } from './reservations.mjs';
import { googleMinRating, googleReviewUrl, normalizeMobile } from './feedback.mjs';

const GRAPH = 'https://graph.facebook.com/v21.0';

export function verifySignature(rawBody, header, appSecret) {
  if (!appSecret || !header?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const given = header.slice(7);
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

// Venue keyword in the first message, e.g. "FEEDBACK basque" from the QR / wa.me link.
export function venueFromText(text) {
  const t = String(text || '').toLowerCase();
  if (/embassy.*(vk|vasant)|vasant/.test(t) || /\bembassy-vk\b/.test(t)) return 'embassy-vk';
  if (/embassy.*elan|elan/.test(t) || /\bembassy-elan\b/.test(t)) return 'embassy-elan';
  if (t.includes('basque')) return 'basque';
  if (t.includes('kampai')) return 'kampai';
  return null;
}

export function createWhatsAppSender({ token = process.env.WHATSAPP_TOKEN, phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID, fetchImpl = fetch } = {}) {
  return async function send(to, message) {
    if (!token || !phoneNumberId) throw new Error('WhatsApp is not configured.');
    const response = await fetchImpl(`${GRAPH}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, ...message }),
    });
    if (!response.ok) throw new Error(`WhatsApp send failed (${response.status}).`);
  };
}

const text = (body) => ({ type: 'text', text: { body, preview_url: true } });
const venueList = () => ({ type: 'interactive', interactive: { type: 'list', body: { text: 'Which restaurant did you visit?' },
  action: { button: 'Choose', sections: [{ title: 'Restaurants', rows: Object.entries(VENUES).map(([id, v]) => ({ id: `venue:${id}`, title: v.name.slice(0, 24) })) }] } } });
const ratingList = (outlet) => ({ type: 'interactive', interactive: { type: 'list', body: { text: `Thank you for visiting ${outlet}. How was your experience?` },
  action: { button: 'Rate', sections: [{ title: 'Rating', rows: [
    { id: 'rating:5', title: '5 - Excellent' }, { id: 'rating:4', title: '4 - Good' }, { id: 'rating:3', title: '3 - Okay' },
    { id: 'rating:2', title: '2 - Poor' }, { id: 'rating:1', title: '1 - Very poor' }] }] } } });

// Reply content a guest id is allowed to see. Ratings below the threshold get a plain thank-you, no review ask.
export function closingMessages(record, env = process.env) {
  const url = record.rating >= googleMinRating() ? googleReviewUrl(record.venue, env) : null;
  const out = [text(`Thank you for your feedback. We hope to see you again at ${record.outlet}.`)];
  if (url) out.push(text(`If you enjoyed your visit, we would be grateful if you shared a Google review: ${url}`));
  return out;
}

function incoming(message) {
  if (message.type === 'interactive') {
    const id = message.interactive?.list_reply?.id || message.interactive?.button_reply?.id || '';
    return { id, text: message.interactive?.list_reply?.title || '' };
  }
  if (message.type === 'text') return { id: '', text: message.text?.body || '' };
  return { id: '', text: '' };
}

// Handles one inbound WhatsApp message and returns the messages to send back.
export async function handleWhatsAppMessage(store, message, env = process.env) {
  const mobile = normalizeMobile(message.from);
  if (!mobile) return [];
  if (await store.hasWhatsAppMessage(message.id)) return [];
  await store.markWhatsAppMessage(message.id);
  const { id, text: body } = incoming(message);
  const trigger = /feedback|review|rate/i.test(body) || venueFromText(body);
  let record = await store.activeWhatsApp(mobile);

  if (!record) {
    if (!trigger) return [];
    const venue = venueFromText(body);
    record = await store.startWhatsApp(mobile, venue);
    return [venue ? ratingList(record.outlet) : venueList()];
  }
  if (record.status === 'awaiting_venue') {
    const venue = id.startsWith('venue:') ? id.slice(6) : venueFromText(body);
    if (!venue || !Object.hasOwn(VENUES, venue)) return [venueList()];
    Object.assign(record, { venue, outlet: VENUES[venue].name, status: 'awaiting_rating' });
    await store.save(record);
    return [ratingList(record.outlet)];
  }
  if (record.status === 'awaiting_rating') {
    const rating = id.startsWith('rating:') ? Number(id.slice(7)) : Number(/^[1-5]$/.test(body.trim()) ? body.trim() : 0);
    if (!(rating >= 1 && rating <= 5)) return [ratingList(record.outlet)];
    Object.assign(record, { rating, status: 'awaiting_comment' });
    await store.save(record);
    return [text('Thank you. Anything you would like to add? Send a message, or reply SKIP.')];
  }
  if (record.status === 'awaiting_comment') {
    record.comment = /^\s*skip\s*$/i.test(body) ? '' : body.trim().slice(0, 1000);
    record.status = 'complete';
    await store.save(record);
    return closingMessages(record, env);
  }
  return [];
}

export async function handleWebhook(store, payload, send, env = process.env) {
  for (const entry of payload?.entry || []) for (const change of entry.changes || []) {
    for (const message of change.value?.messages || []) {
      const replies = await handleWhatsAppMessage(store, message, env);
      for (const reply of replies) await send(message.from, reply);
    }
  }
}
