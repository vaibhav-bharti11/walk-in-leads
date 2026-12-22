// The central snapshot contract, v2 (see CENTRAL-SNAPSHOT.md).
// This app owns walk-ins, reservations, guest ratings and the loyalty roster; every other key stays
// null. Counts and averages only: no name, phone number, birth date or free text ever leaves here.

export const CONTRACT_VERSION = 2;

export const METRIC_KEYS = Object.freeze([
  // the seven numbers the owner asked for
  'attendance_pct', 'staff_present', 'walkins', 'reservations', 'sales', 'rating', 'service_report_completion',
  // extras the dashboard already displays
  'walkin_guests', 'repeat_guests', 'repeat_customers', 'feedback_responses', 'avg_food', 'avg_service',
  'customer_numbers_collected', 'customers_named',
  'loyalty_members_total', 'loyalty_members_new', 'loyalty_members_complete', 'loyalty_points_issued',
  'loyalty_points_redeemed', 'loyalty_redemptions', 'loyalty_repeat_visits',
  // where the guests came from: one bucket per source, so the split always adds up to walkins
  'source_walkin', 'source_eazydiner', 'source_district', 'source_dineout', 'source_swiggy', 'source_zomato',
  'source_calls', 'source_other', 'source_unknown',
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

/** Each source bucket owns one metric key, so the nine buckets always add up to that day's walkins. */
const SOURCE_METRICS = Object.freeze({
  walkin: 'source_walkin',
  eazydiner: 'source_eazydiner',
  district: 'source_district',
  dineout: 'source_dineout',
  swiggy: 'source_swiggy',
  zomato: 'source_zomato',
  calls: 'source_calls',
  other: 'source_other',
  unknown: 'source_unknown',
});

/**
 * The booking source the staff member picked, or the custom label they typed. Labels the app has no
 * option for (Swiggy, Zomato, a phone booking) are recognised by name so they do not all collapse
 * into "other"; a blank label is `unknown`, never `other`, because the two mean different things.
 */
export function sourceBucket(label) {
  const raw = String(label ?? '').trim().toLowerCase();
  if (!raw) return 'unknown';
  if (raw === 'walk-in' || raw === 'walkin' || raw === 'walk in') return 'walkin';
  if (raw === 'eazydiner' || raw === 'eazy diner') return 'eazydiner';
  if (raw === 'district') return 'district';
  if (raw === 'dineout' || raw === 'dine out') return 'dineout';
  if (raw.includes('swiggy')) return 'swiggy';
  if (raw.includes('zomato')) return 'zomato';
  if (raw.includes('call') || raw.includes('phone') || raw.includes('telephone')) return 'calls';
  return 'other';
}

/**
 * @param {object} input
 * @param {Array} input.leads       guest records: { name, mobile, outlet, pax, visit_date, lead_source, created_at }
 * @param {Array} input.feedback    completed feedback: { outlet, rating, food_rating, service_rating, created_at }
 * @param {Array} input.reservations bookings: { outlet, date, status }
 * @param {object} input.loyalty    roster: guests { id, outlet, created_at, has_birthday, has_name }, events { guest_id, outlet, kind, points, created_at }
 */
export function buildSnapshotDays({ leads = [], feedback = [], reservations = [], loyalty = { guests: [], events: [] }, from, to }) {
  // The loyalty ledger answers even when it is empty, so its counts are numbers, never null.
  const loyaltyRead = Array.isArray(loyalty?.guests);

  // Earliest visit per guest across all time: a check-in is a repeat when it is not their first.
  const firstVisit = new Map();
  for (const lead of leads) {
    const date = lead.visit_date || istDayOf(lead.created_at);
    if (!date) continue;
    const current = firstVisit.get(lead.mobile);
    if (!current || date < current) firstVisit.set(lead.mobile, date);
  }

  const days = new Map();
  const totals = new Map();
  // The company line. Distinct and repeat guests cannot be recovered by adding the outlet rows: a
  // guest who visits two outlets is one customer company-wide and one at each outlet.
  const group = {
    metrics: emptyMetrics(),
    numbers: new Set(),
    visits: new Map(),
    rated: { sum: 0, count: 0, foodSum: 0, foodCount: 0, serviceSum: 0, serviceCount: 0 },
  };
  const day = (date, outlet) => {
    const key = `${date}|${outlet}`;
    if (!days.has(key)) days.set(key, { date, outlet, metrics: emptyMetrics() });
    return days.get(key);
  };
  const total = (outlet) => {
    if (!totals.has(outlet)) {
      totals.set(outlet, {
        outlet,
        metrics: emptyMetrics(),
        numbers: new Set(),
        visits: new Map(),
        rated: { sum: 0, count: 0, foodSum: 0, foodCount: 0, serviceSum: 0, serviceCount: 0 },
      });
    }
    return totals.get(outlet);
  };
  const add = (metrics, key, by = 1) => { metrics[key] = (metrics[key] ?? 0) + by; };

  for (const lead of leads) {
    const date = lead.visit_date || istDayOf(lead.created_at);
    const outlet = contractOutlet(lead.outlet);
    if (!date || date < from || date > to || !outlet) continue;
    const today = day(date, outlet).metrics;
    const record = total(outlet);
    const window = record.metrics;
    add(today, 'walkins');
    add(today, 'walkin_guests', Number(lead.pax) || 1);
    add(window, 'walkins');
    add(window, 'walkin_guests', Number(lead.pax) || 1);
    add(group.metrics, 'walkins');
    add(group.metrics, 'walkin_guests', Number(lead.pax) || 1);
    const seen = firstVisit.get(lead.mobile);
    // A day with leads knows its repeat count, so it is a number, not null.
    const repeat = seen && seen < date ? 1 : 0;
    add(today, 'repeat_guests', repeat);
    add(window, 'repeat_guests', repeat);
    add(group.metrics, 'repeat_guests', repeat);
    // How many guests gave a name that day. The name itself never leaves the app.
    if (String(lead.name || '').trim()) {
      add(today, 'customers_named');
      add(window, 'customers_named');
      add(group.metrics, 'customers_named');
    }
    const bucket = SOURCE_METRICS[sourceBucket(lead.lead_source)];
    add(today, bucket);
    add(window, bucket);
    add(group.metrics, bucket);
    if (lead.mobile) {
      const number = String(lead.mobile);
      record.numbers.add(number);
      record.visits.set(number, (record.visits.get(number) || 0) + 1);
      group.numbers.add(number);
      group.visits.set(number, (group.visits.get(number) || 0) + 1);
    }
  }

  for (const booking of reservations) {
    const date = booking.date;
    const outlet = contractOutlet(booking.outlet);
    if (!date || date < from || date > to || !outlet) continue;
    if (String(booking.status || '').toLowerCase() === 'cancelled') continue;
    add(day(date, outlet).metrics, 'reservations');
    add(total(outlet).metrics, 'reservations');
    add(group.metrics, 'reservations');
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
    const rated = total(outlet).rated;
    rated.sum += value;
    rated.count += 1;
    if (Number.isFinite(food)) { rated.foodSum += food; rated.foodCount += 1; }
    if (Number.isFinite(service)) { rated.serviceSum += service; rated.serviceCount += 1; }
    group.rated.sum += value;
    group.rated.count += 1;
    if (Number.isFinite(food)) { group.rated.foodSum += food; group.rated.foodCount += 1; }
    if (Number.isFinite(service)) { group.rated.serviceSum += service; group.rated.serviceCount += 1; }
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

  // Loyalty, counts only. Members enrolled per day and running, and what the points ledger did.
  const loyaltyGuests = Array.isArray(loyalty?.guests) ? loyalty.guests : [];
  const loyaltyEvents = Array.isArray(loyalty?.events) ? loyalty.events : [];
  const guestOutlet = new Map();
  const enrolledByOutlet = new Map();
  // A member counts under the owner's rule only when the roster holds a name, a phone number and a
  // birth date. The roster is what the app stores, so all three are known without reading them.
  const completeByOutlet = new Map();
  const isComplete = (guest) => {
    const hasBirthday = guest.has_birthday === undefined ? Boolean(String(guest.birthday ?? '').trim()) : Boolean(guest.has_birthday);
    const hasName = guest.has_name === undefined ? Boolean(String(guest.name ?? '').trim()) : Boolean(guest.has_name);
    return hasBirthday && hasName;
  };
  for (const guest of loyaltyGuests) {
    const date = istDayOf(guest.created_at);
    const outlet = contractOutlet(guest.outlet);
    guestOutlet.set(guest.id, outlet);
    if (!date || !outlet) continue;
    if (!enrolledByOutlet.has(outlet)) enrolledByOutlet.set(outlet, []);
    enrolledByOutlet.get(outlet).push(date);
    if (isComplete(guest)) {
      if (!completeByOutlet.has(outlet)) completeByOutlet.set(outlet, []);
      completeByOutlet.get(outlet).push(date);
    }
    if (date >= from && date <= to) {
      add(day(date, outlet).metrics, 'loyalty_members_new');
      add(total(outlet).metrics, 'loyalty_members_new');
      add(group.metrics, 'loyalty_members_new');
    }
  }
  const firstVisitDay = new Map();
  for (const event of loyaltyEvents) {
    if (event.kind !== 'visit') continue;
    const date = istDayOf(event.created_at);
    if (!date) continue;
    const current = firstVisitDay.get(event.guest_id);
    if (!current || date < current) firstVisitDay.set(event.guest_id, date);
  }
  for (const event of loyaltyEvents) {
    const date = istDayOf(event.created_at);
    const outlet = contractOutlet(event.outlet) || guestOutlet.get(event.guest_id);
    if (!date || date < from || date > to || !outlet) continue;
    const metrics = day(date, outlet).metrics;
    const window = total(outlet).metrics;
    if (event.kind === 'visit') {
      const points = Math.max(0, Number(event.points) || 0);
      add(metrics, 'loyalty_points_issued', points);
      add(window, 'loyalty_points_issued', points);
      add(group.metrics, 'loyalty_points_issued', points);
      const first = firstVisitDay.get(event.guest_id);
      if (first && first < date) {
        add(metrics, 'loyalty_repeat_visits');
        add(window, 'loyalty_repeat_visits');
        add(group.metrics, 'loyalty_repeat_visits');
      }
    } else if (event.kind === 'redeem') {
      const points = Math.abs(Number(event.points) || 0);
      add(metrics, 'loyalty_redemptions');
      add(metrics, 'loyalty_points_redeemed', points);
      add(window, 'loyalty_redemptions');
      add(window, 'loyalty_points_redeemed', points);
      add(group.metrics, 'loyalty_redemptions');
      add(group.metrics, 'loyalty_points_redeemed', points);
    }
  }
  // Running member total per outlet: everyone enrolled on or before that day, and of those, everyone
  // the owner's rule counts as a full member.
  const runningCount = (byOutlet, outlet, date) => {
    const enrolled = byOutlet.get(outlet);
    if (!enrolled) return 0;
    return enrolled.filter((day) => day <= date).length;
  };
  for (const entry of days.values()) {
    if (enrolledByOutlet.has(entry.outlet)) entry.metrics.loyalty_members_total = runningCount(enrolledByOutlet, entry.outlet, entry.date);
    entry.metrics.loyalty_members_complete = runningCount(completeByOutlet, entry.outlet, entry.date);
    // On a day the app has check-ins for, it enumerated every one of them, so a source bucket with
    // no check-ins is a zero it counted, not a figure it does not report: the split sums to walkins.
    if (entry.metrics.walkins !== null) {
      for (const key of Object.values(SOURCE_METRICS)) entry.metrics[key] = entry.metrics[key] ?? 0;
    }
  }

  // Running distinct numbers per outlet: everyone captured on or before the end of the window. This
  // is "guests on file", so an outlet with no visits in the window still carries its figure.
  const runningByOutlet = new Map();
  for (const lead of leads) {
    const date = lead.visit_date || istDayOf(lead.created_at);
    const outlet = contractOutlet(lead.outlet);
    if (!date || date > to || !outlet || !lead.mobile) continue;
    if (!runningByOutlet.has(outlet)) runningByOutlet.set(outlet, new Set());
    runningByOutlet.get(outlet).add(String(lead.mobile));
  }
  for (const [outlet, set] of runningByOutlet) total(outlet).metrics.customer_numbers_collected_running = set.size;

  // The window figures: the only exact "distinct guests in the range", because a guest who came on
  // three days counts once here and three times if the daily rows are added up.
  for (const [outlet, record] of totals) {
    const metrics = record.metrics;
    metrics.customer_numbers_collected = record.numbers.size;
    metrics.customer_numbers_collected_running = metrics.customer_numbers_collected_running ?? 0;
    metrics.repeat_customers = [...record.visits.values()].filter((count) => count >= 2).length;
    for (const key of ['walkins', 'walkin_guests', 'repeat_guests', 'customers_named', 'reservations',
      ...Object.values(SOURCE_METRICS), 'loyalty_members_new', 'loyalty_points_issued',
      'loyalty_points_redeemed', 'loyalty_redemptions', 'loyalty_repeat_visits']) {
      metrics[key] = metrics[key] ?? 0;
    }
    metrics.feedback_responses = record.rated.count;
    if (record.rated.count) metrics.rating = round1(record.rated.sum / record.rated.count);
    if (record.rated.foodCount) metrics.avg_food = round1(record.rated.foodSum / record.rated.foodCount);
    if (record.rated.serviceCount) metrics.avg_service = round1(record.rated.serviceSum / record.rated.serviceCount);
    if (loyaltyRead) {
      metrics.loyalty_members_total = runningCount(enrolledByOutlet, outlet, to);
      metrics.loyalty_members_complete = runningCount(completeByOutlet, outlet, to);
    }
  }

  // The company line, on the same rules as an outlet row.
  group.metrics.customer_numbers_collected = group.numbers.size;
  group.metrics.repeat_customers = [...group.visits.values()].filter((count) => count >= 2).length;
  for (const key of ['walkins', 'walkin_guests', 'repeat_guests', 'customers_named', 'reservations',
    ...Object.values(SOURCE_METRICS), 'loyalty_members_new', 'loyalty_points_issued',
    'loyalty_points_redeemed', 'loyalty_redemptions', 'loyalty_repeat_visits']) {
    group.metrics[key] = group.metrics[key] ?? 0;
  }
  group.metrics.feedback_responses = group.rated.count;
  if (group.rated.count) group.metrics.rating = round1(group.rated.sum / group.rated.count);
  if (group.rated.foodCount) group.metrics.avg_food = round1(group.rated.foodSum / group.rated.foodCount);
  if (group.rated.serviceCount) group.metrics.avg_service = round1(group.rated.serviceSum / group.rated.serviceCount);
  if (loyaltyRead) {
    group.metrics.loyalty_members_total = loyaltyGuests.length;
    group.metrics.loyalty_members_complete = [...completeByOutlet.values()].reduce((total, dates) => total + dates.length, 0);
  }
  // Every guest number on file company-wide, up to the end of the window.
  const onFile = new Set();
  for (const lead of leads) {
    const date = lead.visit_date || istDayOf(lead.created_at);
    if (!date || date > to || !lead.mobile) continue;
    onFile.add(String(lead.mobile));
  }
  group.metrics.customer_numbers_collected_running = onFile.size;

  const sortedDays = [...days.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.outlet.localeCompare(b.outlet));
  const sortedTotals = [...totals.values()]
    .map(({ outlet, metrics }) => ({ outlet, metrics }))
    .sort((a, b) => a.outlet.localeCompare(b.outlet));

  return { days: sortedDays, totals: sortedTotals, group: { outlet: 'All', metrics: group.metrics } };
}
