// The central snapshot contract, v1 (see CENTRAL-SNAPSHOT.md).
// This app owns walk-ins, reservations and guest ratings; every other key stays null.
// Counts and averages only: no name, phone number or free text ever leaves this module.

export const CONTRACT_VERSION = 1;

export const METRIC_KEYS = Object.freeze([
  // the seven numbers the owner asked for
  'attendance_pct', 'staff_present', 'walkins', 'reservations', 'sales', 'rating', 'service_report_completion',
  // extras the dashboard already displays
  'walkin_guests', 'repeat_guests', 'feedback_responses', 'avg_food', 'avg_service', 'customer_numbers_collected',
  'staff_total', 'staff_absent', 'staff_late', 'staff_half_day',
  'reports_scheduled', 'reports_submitted', 'reports_missed', 'reports_awaiting',
]);

export function emptyMetrics() {
  return Object.fromEntries(METRIC_KEYS.map((key) => [key, null]));
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * This app's own outlet names, mapped to the six the contract allows. A name outside the list is
 * passed through unchanged so the collector skips it and counts it, rather than folding it into
 * another restaurant.
 */
const CONTRACT_OUTLETS = {
  kampai: 'Kampai',
  basque: 'Basque',
  'embassy - elan epic': 'Embassy Elan',
  'embassy - vasant kunj': 'Embassy Vasant Kunj',
  'embassy - connaught place': 'Embassy Restaurant',
};
export const contractOutlet = (name) => {
  const key = String(name || '').replace(/[\u2014\u2013]/g, '-').replace(/\s*-\s*/g, ' - ').replace(/\s+/g, ' ').trim().toLowerCase();
  return CONTRACT_OUTLETS[key] ?? String(name || '').trim();
};
const istDayOf = (value) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
    : '';
};

/**
 * @param {object} input
 * @param {Array} input.leads       guest records: { mobile, outlet, pax, visit_date, created_at }
 * @param {Array} input.feedback    completed feedback: { outlet, rating, created_at }
 * @param {Array} input.reservations bookings: { outlet, date, status }
 */
export function buildSnapshotDays({ leads = [], feedback = [], reservations = [], from, to }) {
  const firstVisit = new Map();
  for (const lead of leads) {
    const date = lead.visit_date || istDayOf(lead.created_at);
    if (!date) continue;
    const current = firstVisit.get(lead.mobile);
    if (!current || date < current) firstVisit.set(lead.mobile, date);
  }

  const days = new Map();
  const day = (date, outlet) => {
    const key = `${date}|${outlet}`;
    if (!days.has(key)) days.set(key, { date, outlet, metrics: emptyMetrics() });
    return days.get(key);
  };

  for (const lead of leads) {
    const date = lead.visit_date || istDayOf(lead.created_at);
    const outlet = contractOutlet(lead.outlet);
    if (!date || date < from || date > to || !outlet) continue;
    const entry = day(date, outlet).metrics;
    entry.walkins = (entry.walkins ?? 0) + 1;
    entry.walkin_guests = (entry.walkin_guests ?? 0) + (Number(lead.pax) || 1);
    const seen = firstVisit.get(lead.mobile);
    // A day with leads knows its repeat count, so it is a number, not null.
    entry.repeat_guests = (entry.repeat_guests ?? 0) + (seen && seen < date ? 1 : 0);
  }

  for (const booking of reservations) {
    const date = booking.date;
    const outlet = contractOutlet(booking.outlet);
    if (!date || date < from || date > to || !outlet) continue;
    if (String(booking.status || '').toLowerCase() === 'cancelled') continue;
    const entry = day(date, outlet).metrics;
    entry.reservations = (entry.reservations ?? 0) + 1;
  }

  const ratings = new Map();
  for (const item of feedback) {
    const date = istDayOf(item.created_at);
    const outlet = contractOutlet(item.outlet);
    if (!date || date < from || date > to || !outlet) continue;
    const value = Number(item.rating);
    if (!Number.isFinite(value)) continue;
    const key = `${date}|${outlet}`;
    const current = ratings.get(key) ?? { sum: 0, count: 0, foodSum: 0, foodCount: 0, serviceSum: 0, serviceCount: 0 };
    const food = Number(item.food_rating);
    const service = Number(item.service_rating);
    ratings.set(key, {
      sum: current.sum + value,
      count: current.count + 1,
      foodSum: current.foodSum + (Number.isFinite(food) ? food : 0),
      foodCount: current.foodCount + (Number.isFinite(food) ? 1 : 0),
      serviceSum: current.serviceSum + (Number.isFinite(service) ? service : 0),
      serviceCount: current.serviceCount + (Number.isFinite(service) ? 1 : 0),
    });
  }
  for (const [key, agg] of ratings) {
    const [date, outlet] = key.split('|');
    const entry = day(date, outlet).metrics;
    entry.rating = round1(agg.sum / agg.count);
    entry.feedback_responses = agg.count;
    // Only days where guests actually answered the two questions carry these.
    if (agg.foodCount) entry.avg_food = round1(agg.foodSum / agg.foodCount);
    if (agg.serviceCount) entry.avg_service = round1(agg.serviceSum / agg.serviceCount);
  }

  // Distinct phone numbers captured that day, per outlet.
  const numbersByDay = new Map();
  for (const lead of leads) {
    const date = lead.visit_date || istDayOf(lead.created_at);
    const outlet = contractOutlet(lead.outlet);
    if (!date || date < from || date > to || !outlet || !lead.mobile) continue;
    const key = `${date}|${outlet}`;
    if (!numbersByDay.has(key)) numbersByDay.set(key, new Set());
    numbersByDay.get(key).add(String(lead.mobile));
  }
  for (const [key, set] of numbersByDay) {
    const [date, outlet] = key.split('|');
    day(date, outlet).metrics.customer_numbers_collected = set.size;
  }

  const sorted = [...days.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.outlet.localeCompare(b.outlet));

  // The window total is the only exact "distinct numbers in the range": a guest who came on three
  // days counts once here and three times if the daily numbers are added up.
  const perOutlet = new Map();
  for (const lead of leads) {
    const date = lead.visit_date || istDayOf(lead.created_at);
    const outlet = contractOutlet(lead.outlet);
    if (!date || date < from || date > to || !outlet || !lead.mobile) continue;
    if (!perOutlet.has(outlet)) perOutlet.set(outlet, new Set());
    perOutlet.get(outlet).add(String(lead.mobile));
  }
  const totals = [...perOutlet.entries()]
    .map(([outlet, set]) => ({ outlet, metrics: { ...emptyMetrics(), customer_numbers_collected: set.size } }))
    .sort((a, b) => a.outlet.localeCompare(b.outlet));

  return { days: sorted, totals };
}
