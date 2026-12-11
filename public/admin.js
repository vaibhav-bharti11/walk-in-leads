const { gsap } = window;
const loginView = document.querySelector('#login-view');
const dashboardView = document.querySelector('#dashboard-view');
const loginForm = document.querySelector('#login-form');
const loginError = document.querySelector('#login-error');
const outletFilter = document.querySelector('#outlet-filter');
const totalCount = document.querySelector('#total-count');
const tableRows = document.querySelector('#lead-rows');
const mobileCards = document.querySelector('#lead-cards');
const statusToast = document.querySelector('#ledger-status-toast');
const statusText = document.querySelector('#ledger-status-text');
const exportLink = document.querySelector('#export-link');
const sheetLink = document.querySelector('#sheet-link');
const guestSearch = document.querySelector('#guest-search');
const filterPills = document.querySelectorAll('.filter-pill');
const liveDate = document.querySelector('#live-date');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let allCurrentLeads = [];
let dashboardRevealed = false;
let toastTimeout = null;
let customerReportData = [];
let customerReportVersion = 0;
const customerReport = document.querySelector('#customer-report');
const customerVisitFilter = document.querySelector('#customer-visit-filter');
const customerReportRows = document.querySelector('#customer-report-rows');
const customerExactVisits = document.querySelector('#customer-exact-visits');
const customerResultCount = document.querySelector('#customer-report-result-count');

function renderCustomerReport() {
  const query = (guestSearch.value || '').trim().toLowerCase();
  const mode = customerVisitFilter.value;
  const exactVisits = Number(customerExactVisits.value);
  document.querySelector('#customer-exact-visits-group').hidden = mode !== 'exact';
  if (mode === 'exact' && (!Number.isSafeInteger(exactVisits) || exactVisits < 1)) {
    customerReportRows.replaceChildren();
    const message = document.createElement('p');
    message.className = 'bento-subtext';
    message.textContent = 'Enter a positive whole number of visits.';
    customerReportRows.append(message);
    customerResultCount.textContent = '';
    return;
  }
  const customers = customerReportData.filter((customer) => (
    (mode === 'all' || (mode === 'twice' && customer.visit_count === 2)
      || (mode === 'exact' && customer.visit_count === exactVisits)
      || (mode === 'returning' && customer.visit_count >= 2) || (mode === 'chains' && customer.outlets.length >= 2))
    && (!query || customer.name.toLowerCase().includes(query) || customer.mobile.includes(query))
  ));
  customerResultCount.textContent = `${customers.length} ${customers.length === 1 ? 'customer' : 'customers'} match${customers.length === 1 ? 'es' : ''}${mode === 'exact' ? ` exactly ${exactVisits} visits` : ' this filter'}.`;
  customerReportRows.replaceChildren();
  if (!customers.length) {
    const empty = document.createElement('p');
    empty.className = 'bento-subtext';
    empty.textContent = 'No customers match this visit filter.';
    customerReportRows.append(empty);
  }
  for (const customer of customers) {
    const detail = document.createElement('details');
    detail.className = 'customer-report-entry';
    const summary = document.createElement('summary');
    summary.textContent = `${customer.name} · ${formatMobile(customer.mobile)} · ${customer.visit_count} visits · ${customer.outlets.length} outlets`;
    const visits = document.createElement('ul');
    for (const visit of customer.visits) {
      const item = document.createElement('li');
      item.textContent = `${visit.outlet} · ${formatVisitDate(visit.visit_date || visit.created_at?.slice(0, 10))} · ${visit.pax ?? 'Unknown'} guests · Table ${visit.table_number || '—'} · ${visit.lead_source || '—'}`;
      visits.append(item);
    }
    detail.append(summary, visits);
    customerReportRows.append(detail);
  }
}

async function loadCustomerReport() {
  const version = ++customerReportVersion;
  customerReportData = [];
  customerReportRows.replaceChildren();
  customerResultCount.textContent = '';
  const summary = document.querySelector('#customer-report-summary');
  summary.textContent = 'Loading customer visits…';
  const outlet = outletFilter.value;
  try {
    const response = await fetch(`/api/admin/customers${outlet ? `?outlet=${encodeURIComponent(outlet)}` : ''}`);
    if (version !== customerReportVersion) return;
    if (response.status === 401) return showLogin();
    const payload = await response.json();
    if (version !== customerReportVersion) return;
    if (!response.ok) throw new Error(payload.error);
    customerReportData = payload.customers;
    const counts = payload.summary;
    summary.textContent = `${counts.unique_customers} unique customers · ${counts.exactly_two} visited exactly twice · ${counts.returning} visited two or more times · ${counts.multiple_outlets} visited multiple outlets. Counts cover your accessible outlets${outlet ? ` for customers who visited ${outlet}` : ''}.`;
    renderCustomerReport();
  } catch {
    if (version === customerReportVersion) summary.textContent = 'Could not load customer visits. Close and reopen to retry.';
  }
}

customerReport.addEventListener('toggle', () => {
  if (customerReport.open) loadCustomerReport();
});
customerVisitFilter.addEventListener('change', renderCustomerReport);
customerExactVisits.addEventListener('input', renderCustomerReport);

// Initialize Live Date & Clock
function updateClock() {
  if (!liveDate) return;
  const now = new Date();
  const dateStr = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(now);
  liveDate.textContent = dateStr;
}
updateClock();

function showToast(message, isError = false, duration = 4000) {
  if (!statusToast || !statusText) return;
  clearTimeout(toastTimeout);
  statusText.textContent = message;
  statusToast.classList.toggle('is-error', isError);
  statusToast.hidden = false;
  if (!reduceMotion && gsap) {
    gsap.fromTo(statusToast, { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, duration: 0.25, ease: 'power2.out' });
  }
  toastTimeout = setTimeout(() => {
    if (!reduceMotion && gsap) {
      gsap.to(statusToast, { autoAlpha: 0, y: -8, duration: 0.25, onComplete: () => { statusToast.hidden = true; } });
    } else {
      statusToast.hidden = true;
    }
  }, duration);
}

let feedbackData = [];
let feedbackVersion = 0;
const feedbackReport = document.querySelector('#feedback-report');
const feedbackRatingFilter = document.querySelector('#feedback-rating-filter');
const feedbackRows = document.querySelector('#feedback-report-rows');

const visitedLabel = (value) => value === true ? 'Yes, visited before' : value === false ? 'No, first visit' : 'Not asked';
const incentiveLabel = (item) => {
  const offer = item.incentive;
  if (!offer?.opt_in) return item.channel === 'whatsapp' ? 'Not offered on WhatsApp' : 'Not opted in';
  const birthday = offer.birthday ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(new Date(offer.birthday + 'T00:00:00Z')) : 'no birthday';
  const sheet = offer.sheet === 'synced' ? 'added to Google Sheet' : offer.sheet === 'not_configured' ? 'Google Sheet not configured' : 'Google Sheet write failed';
  return 'Yes · birthday ' + birthday + ' · ' + sheet;
};

function feedbackEntry(item) {
  const detail = document.createElement('details');
  detail.className = 'customer-report-entry';
  detail.open = true;
  const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(item.created_at));
  const summary = document.createElement('summary');
  summary.textContent = (item.name || 'Anonymous') + ' · ' + item.rating + '/5 · ' + when;
  const facts = document.createElement('dl');
  facts.className = 'feedback-facts';
  const rows = [
    ['Visited before', visitedLabel(item.visited_before)],
    ['Rating', item.food_rating ? item.rating + '/5 overall · food ' + item.food_rating + '/5 · service ' + item.service_rating + '/5' : item.rating + '/5'],
    ['Contact', item.mobile ? formatMobile(item.mobile) : 'No number given'],
    ['Channel', item.channel === 'whatsapp' ? 'WhatsApp' : 'Scan page'],
    ['Offer opt-in', incentiveLabel(item)],
  ];
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    facts.append(dt, dd);
  }
  const comment = document.createElement('p');
  comment.className = 'bento-subtext';
  comment.textContent = item.comment || 'No written comment.';
  detail.append(summary, facts, comment);
  return detail;
}

function renderFeedbackReport() {
  const mode = feedbackRatingFilter.value;
  const items = feedbackData.filter((item) => mode === 'all' || (mode === 'low' ? item.rating <= 3 : item.rating === Number(mode)));
  feedbackRows.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'bento-subtext';
    empty.textContent = 'No feedback matches this filter.';
    feedbackRows.append(empty);
    return;
  }
  const grouped = new Map();
  for (const item of items) {
    if (!grouped.has(item.outlet)) grouped.set(item.outlet, []);
    grouped.get(item.outlet).push(item);
  }
  for (const [outlet, entries] of grouped) {
    const heading = document.createElement('p');
    heading.className = 'feedback-outlet-heading';
    heading.textContent = outlet + ' · ' + entries.length + ' ' + (entries.length === 1 ? 'response' : 'responses');
    feedbackRows.append(heading);
    for (const entry of entries) feedbackRows.append(feedbackEntry(entry));
  }
}

async function loadFeedbackReport() {
  const version = ++feedbackVersion;
  feedbackData = [];
  feedbackRows.replaceChildren();
  const summary = document.querySelector('#feedback-report-summary');
  summary.textContent = 'Loading feedback…';
  const outlet = outletFilter.value;
  try {
    const response = await fetch('/api/admin/feedback' + (outlet ? '?outlet=' + encodeURIComponent(outlet) : ''));
    if (version !== feedbackVersion) return;
    if (response.status === 401) return showLogin();
    const payload = await response.json();
    if (version !== feedbackVersion) return;
    if (!response.ok) throw new Error(payload.error);
    feedbackData = payload.feedback;
    const perOutlet = Object.entries(payload.byOutlet || {}).filter(([, count]) => count > 0).map(([name, count]) => name + ' ' + count).join(' · ');
    summary.textContent = payload.total
      ? payload.total + ' ' + (payload.total === 1 ? 'response' : 'responses') + ' · average ' + payload.average + '/5' + (perOutlet ? ' · ' + perOutlet : '') + '.'
      : 'No feedback yet.';
    renderFeedbackReport();
  } catch {
    if (version === feedbackVersion) summary.textContent = 'Could not load feedback. Close and reopen to retry.';
  }
}

feedbackReport.addEventListener('toggle', () => {
  if (feedbackReport.open) loadFeedbackReport();
});
feedbackRatingFilter.addEventListener('change', renderFeedbackReport);

function showLogin(message = '') {
  customerReportVersion += 1;
  customerReportData = [];
  customerReportRows.replaceChildren();
  customerReport.open = false;
  feedbackVersion += 1;
  feedbackData = [];
  feedbackRows.replaceChildren();
  feedbackReport.open = false;
  dashboardView.hidden = true;
  loginView.hidden = false;
  loginError.textContent = message;
  outletFilter.value = '';
  if (guestSearch) guestSearch.value = '';
  filterPills.forEach((pill) => {
    pill.hidden = false;
    pill.classList.toggle('is-active', pill.getAttribute('data-outlet') === '');
  });
  document.querySelector('#admin-password').focus();
}

function showDashboard() {
  loginView.hidden = true;
  dashboardView.hidden = false;
  if (!dashboardRevealed && !reduceMotion && gsap) {
    gsap.from('.admin-header, .bento-card, .controls-panel, .table-container, .mobile-cards-grid', {
      autoAlpha: 0,
      y: 16,
      duration: 0.45,
      stagger: 0.05,
      ease: 'power2.out',
      clearProps: 'opacity,visibility,transform',
    });
  }
  dashboardRevealed = true;
}

function formatMobile(mobile) {
  if (!mobile) return '';
  const clean = mobile.replace(/\D/g, '');
  if (clean.length === 10) {
    return `+91 ${clean.slice(0, 5)} ${clean.slice(5)}`;
  }
  if (clean.length === 12 && clean.startsWith('91')) {
    return `+91 ${clean.slice(2, 7)} ${clean.slice(7)}`;
  }
  return mobile;
}

function formatVisitDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(`${value}T00:00:00`));
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;',
  })[character]);
}

function getInitials(name) {
  if (!name) return 'AH';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function getOutletBadgeClass(outlet) {
  if (!outlet) return 'badge-neutral';
  const lower = outlet.toLowerCase();
  if (lower.includes('kampai')) return 'badge-kampai';
  if (lower.includes('basque')) return 'badge-basque';
  if (lower.includes('embassy')) return 'badge-embassy';
  return 'badge-neutral';
}

function renderAllViews(leads) {
  const query = (guestSearch?.value || '').trim().toLowerCase();
  const filtered = query
    ? leads.filter((l) => (l.name || '').toLowerCase().includes(query) || (l.mobile || '').includes(query))
    : leads;

  // 1. Render Desktop Table
  tableRows.replaceChildren();
  if (!filtered.length) {
    const row = tableRows.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 8;
    cell.className = 'empty-cell';
    cell.innerHTML = `
      <div class="empty-state-box">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 14.14 14.14"/></svg>
        <p class="empty-title">No guests found</p>
        <p class="empty-desc">${query ? 'No records match your search filter.' : 'New guest check-ins will appear here in real time.'}</p>
      </div>
    `;
  } else {
    const dateTime = new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });

    for (const lead of filtered) {
      const row = tableRows.insertRow();
      const badgeClass = getOutletBadgeClass(lead.outlet);
      const initials = getInitials(lead.name);
      const cleanPhone = lead.mobile ? lead.mobile.replace(/\D/g, '') : '';
      const phoneDigits = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;

      row.innerHTML = `
        <td class="guest-cell">
          <div class="guest-avatar" aria-hidden="true">${escapeHtml(initials)}</div>
          <div class="guest-info">
            <strong class="guest-name">${escapeHtml(lead.name)}</strong>
          </div>
        </td>
        <td class="phone-cell">
          <a class="phone-link" href="tel:+${phoneDigits}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
            <span>${formatMobile(lead.mobile)}</span>
          </a>
        </td>
        <td class="outlet-cell">
          <span class="outlet-badge ${badgeClass}">
            <span class="badge-dot" aria-hidden="true"></span>
            <span>${escapeHtml(lead.outlet)}</span>
          </span>
        </td>
        <td class="pax-cell">${lead.pax ?? '—'}</td>
        <td class="visit-date-cell"><time datetime="${lead.visit_date || ''}">${formatVisitDate(lead.visit_date)}</time></td>
        <td class="table-number-cell">${escapeHtml(lead.table_number || '—')}</td>
        <td class="source-cell">${escapeHtml(lead.lead_source || '—')}</td>
        <td class="time-cell">
          <time datetime="${lead.created_at}">${dateTime.format(new Date(lead.created_at))}</time>
        </td>
      `;
    }
  }

  // 2. Render Mobile Cards
  mobileCards.replaceChildren();
  if (!filtered.length) {
    mobileCards.innerHTML = `
      <div class="empty-state-box empty-state-mobile">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 14.14 14.14"/></svg>
        <p class="empty-title">No guests found</p>
        <p class="empty-desc">${query ? 'No records match your search.' : 'Welcomes will appear here as guests check in.'}</p>
      </div>
    `;
  } else {
    const dateTime = new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });

    for (const lead of filtered) {
      const badgeClass = getOutletBadgeClass(lead.outlet);
      const initials = getInitials(lead.name);
      const cleanPhone = lead.mobile ? lead.mobile.replace(/\D/g, '') : '';
      const phoneDigits = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;

      const card = document.createElement('div');
      card.className = 'guest-card-mobile';
      card.innerHTML = `
        <div class="card-mobile-header">
          <div class="guest-cell">
            <div class="guest-avatar" aria-hidden="true">${escapeHtml(initials)}</div>
            <div class="guest-info">
              <strong class="guest-name">${escapeHtml(lead.name)}</strong>
              <time class="card-time" datetime="${lead.created_at}">${dateTime.format(new Date(lead.created_at))}</time>
            </div>
          </div>
          <span class="outlet-badge ${badgeClass}">
            <span class="badge-dot" aria-hidden="true"></span>
            <span>${escapeHtml(lead.outlet.replace('Embassy — ', ''))}</span>
          </span>
        </div>
        <div class="card-mobile-body">
          <a class="card-phone-btn" href="tel:+${phoneDigits}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
            <span>${formatMobile(lead.mobile)}</span>
          </a>
          <a class="card-wa-btn" href="https://wa.me/${phoneDigits}" target="_blank" rel="noopener noreferrer" title="WhatsApp Guest">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
          </a>
        </div>
        <p class="card-visit-meta">${lead.pax ?? '—'} guests · ${formatVisitDate(lead.visit_date)} · Table ${escapeHtml(lead.table_number || '—')}</p>
        <p class="card-source-meta">Source: ${escapeHtml(lead.lead_source || '—')}</p>
      `;
      mobileCards.appendChild(card);
    }
  }

  if (typeof window.renderLedgerDateView === 'function') window.renderLedgerDateView(filtered);
}

// Optional ?outlet=<exact outlet name>: preselects the in-page filter once. Login and per-group scoping are unchanged.
let pendingOutlet = typeof window.location?.search === 'string' ? new URLSearchParams(window.location.search).get('outlet') : null;
if (pendingOutlet && ![...(outletFilter.options || [])].some((o) => o.value === pendingOutlet)) pendingOutlet = null;

function selectOutletPill(value) {
  outletFilter.value = value;
  filterPills.forEach((pill) => pill.classList.toggle('is-active', pill.getAttribute('data-outlet') === value));
}

async function loadLeads() {
  let appliedPending = false;
  if (pendingOutlet) {
    selectOutletPill(pendingOutlet);
    pendingOutlet = null;
    appliedPending = true;
  }
  const outlet = outletFilter.value;
  exportLink.href = `/api/admin/export${outlet ? `?outlet=${encodeURIComponent(outlet)}` : ''}`;
  try {
    const response = await fetch(`/api/admin/leads${outlet ? `?outlet=${encodeURIComponent(outlet)}` : ''}`);
    if (response.status === 401) {
      if (appliedPending) pendingOutlet = outlet;
      return showLogin();
    }
    if (response.status === 403 && appliedPending) {
      selectOutletPill('');
      return loadLeads();
    }
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error);
    const allowedOutlets = payload.allowedOutlets || [];
    filterPills.forEach((pill) => {
      const value = pill.getAttribute('data-outlet');
      pill.hidden = Boolean(value) && !allowedOutlets.includes(value);
    });
    if (sheetLink) sheetLink.hidden = payload.scope !== 'all';
    showDashboard();
    allCurrentLeads = payload.leads || [];
    totalCount.textContent = new Intl.NumberFormat('en-IN').format(payload.total);
    renderAllViews(allCurrentLeads);
    if (customerReport.open) loadCustomerReport();
    if (feedbackReport.open) loadFeedbackReport();
  } catch (err) {
    showToast('Failed to load guest ledger. Please retry.', true);
  }
}
document.addEventListener('reservations-changed', loadLeads);

// Filter pill click listener
filterPills.forEach((pill) => {
  pill.addEventListener('click', () => {
    filterPills.forEach((p) => p.classList.remove('is-active'));
    pill.classList.add('is-active');
    const selectedOutlet = pill.getAttribute('data-outlet');
    outletFilter.value = selectedOutlet;
    loadLeads();
  });
});

if (guestSearch) {
  guestSearch.addEventListener('input', () => {
    renderAllViews(allCurrentLeads);
    if (customerReport.open) renderCustomerReport();
  });
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.textContent = '';
  const button = loginForm.querySelector('button');
  button.disabled = true;
  try {
    const response = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: document.querySelector('#admin-username').value,
        password: document.querySelector('#admin-password').value,
      }),
    });
    if (!response.ok) {
      const payload = await response.json();
      throw new Error(payload.error);
    }
    loginForm.reset();
    await loadLeads();
  } catch (error) {
    loginError.textContent = error.message || 'Sign-in failed. Check password.';
  } finally {
    button.disabled = false;
  }
});

const sheetsSyncBtn = document.querySelector('#sheets-sync-btn');
if (sheetsSyncBtn) {
  sheetsSyncBtn.addEventListener('click', async () => {
    sheetsSyncBtn.disabled = true;
    sheetsSyncBtn.classList.add('is-syncing');
    showToast('Connecting with Google Sheets API v4…');
    try {
      const response = await fetch('/api/admin/google-sheets/sync', { method: 'POST' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      showToast(`✓ Synced ${payload.syncedCount} guests to Google Sheet successfully!`);
    } catch (err) {
      showToast(`Sync failed: ${err.message}`, true, 6000);
    } finally {
      sheetsSyncBtn.disabled = false;
      sheetsSyncBtn.classList.remove('is-syncing');
    }
  });
}

document.querySelector('#sign-out').addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST' });
  showLogin('You have securely signed out.');
});

loadLeads();

// Guest ledger: a collapse control so the page does not end in an endless table.
(() => {
  const head = document.querySelector('#ledger-section-head');
  if (!head || typeof head.append !== 'function') return;
  const probe = document.createElement('button');
  if (typeof probe.setAttribute !== 'function' || typeof probe.addEventListener !== 'function') return;
  if (head.querySelector && head.querySelector('#ledger-toggle')) return;
  const blocks = [
    document.querySelector('.controls-panel'),
    document.querySelector('.table-container.desktop-only'),
    document.querySelector('#lead-cards'),
    document.querySelector('#ledger-date-view'),
  ].filter(Boolean);
  const note = head.querySelector?.('span');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'ledger-toggle';
  btn.className = 'ledger-toggle';
  btn.setAttribute('aria-controls', 'lead-rows');
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg><span class="ledger-toggle-label"></span>';
  head.append(btn);
  const label = btn.querySelector?.('.ledger-toggle-label');
  const KEY = 'avantika-ledger-collapsed';
  const rows = () => document.querySelectorAll('#lead-rows tr').length;

  function apply() {
    let collapsed = false;
    try { collapsed = localStorage.getItem(KEY) === '1'; } catch { collapsed = false; }
    for (const block of blocks) { if (collapsed) block.hidden = true; }
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.classList.toggle('is-collapsed', collapsed);
    const n = rows();
    if (label) label.textContent = collapsed ? `Show ${n} guest${n === 1 ? '' : 's'}` : 'Collapse';
    if (note) note.hidden = collapsed;
    // When open, the ledger view (list or by date) owns which blocks show.
    if (!collapsed) {
      if (typeof window.applyLedgerView === 'function') window.applyLedgerView();
      else for (const block of blocks) block.hidden = false;
    }
  }

  btn.addEventListener('click', () => {
    let collapsed = false;
    try { collapsed = localStorage.getItem(KEY) === '1'; } catch { collapsed = false; }
    try { localStorage.setItem(KEY, collapsed ? '0' : '1'); } catch { /* storage blocked */ }
    apply();
  });

  const table = document.querySelector('#lead-rows');
  if (table) new MutationObserver(apply).observe(table, { childList: true });
  const cards = document.querySelector('#lead-cards');
  if (cards) new MutationObserver(apply).observe(cards, { childList: true });
  apply();
})();


// Guest ledger: a date-wise view. Days grouped newest first, each opening to that day's guests.
(() => {
  const host = document.querySelector('#ledger-date-view');
  const toggle = document.querySelector('#date-view-toggle');
  if (!host || !toggle || typeof host.replaceChildren !== 'function') return;
  if (typeof toggle.setAttribute !== 'function') return;
  const table = document.querySelector('.table-container.desktop-only');
  const cards = document.querySelector('#lead-cards');
  const KEY = 'avantika-ledger-view';
  const weekdayFmt = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'Asia/Kolkata' });
  const dateFmt = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const timeFmt = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });

  const dayOf = (lead) => String(lead.visit_date || lead.created_at || '').slice(0, 10);
  const readView = () => { try { return localStorage.getItem(KEY) === 'date' ? 'date' : 'list'; } catch { return 'list'; } };
  const writeView = (v) => { try { localStorage.setItem(KEY, v); } catch { /* storage blocked */ } };

  function labelFor(day) {
    const d = new Date(`${day}T00:00:00+05:30`);
    return Number.isNaN(d.getTime()) ? day : `${weekdayFmt.format(d)} · ${dateFmt.format(d)}`;
  }

  function apply() {
    const view = readView();
    const isDate = view === 'date';
    host.hidden = !isDate;
    if (table) table.hidden = isDate;
    if (cards) cards.hidden = isDate;
    toggle.setAttribute('aria-pressed', String(isDate));
    toggle.classList.toggle('is-active', isDate);
    const label = toggle.querySelector('span');
    if (label) label.textContent = isDate ? 'List view' : 'By date';
  }

  window.applyLedgerView = apply;

  window.renderLedgerDateView = (leads) => {
    if (readView() !== 'date') { apply(); return; }
    const groups = new Map();
    for (const lead of leads || []) {
      const day = dayOf(lead);
      if (!day) continue;
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day).push(lead);
    }
    const days = [...groups.keys()].sort().reverse();
    host.replaceChildren();
    if (!days.length) {
      const empty = document.createElement('p');
      empty.className = 'date-view-empty';
      empty.textContent = 'No guests in this range yet.';
      host.append(empty);
      apply();
      return;
    }
    days.forEach((day, index) => {
      const guests = groups.get(day);
      const details = document.createElement('details');
      details.className = 'day-group';
      details.open = index === 0;

      const summary = document.createElement('summary');
      summary.className = 'day-group-head';
      const when = document.createElement('span');
      when.className = 'day-group-date';
      when.textContent = labelFor(day);
      const count = document.createElement('span');
      count.className = 'day-group-count';
      count.textContent = `${guests.length} guest${guests.length === 1 ? '' : 's'}`;
      const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      chevron.setAttribute('viewBox', '0 0 24 24');
      chevron.setAttribute('aria-hidden', 'true');
      chevron.setAttribute('class', 'day-group-chevron');
      chevron.innerHTML = '<path d="m6 9 6 6 6-6"/>';
      summary.append(when, count, chevron);

      const body = document.createElement('div');
      body.className = 'day-group-body';
      for (const lead of guests) {
        const row = document.createElement('div');
        row.className = 'day-guest';
        const who = document.createElement('div');
        who.className = 'day-guest-who';
        const name = document.createElement('strong');
        name.textContent = lead.name || 'Guest';
        const meta = document.createElement('span');
        meta.className = 'day-guest-meta';
        const outlet = String(lead.outlet || '').replace('Embassy — ', '');
        const bits = [outlet, `${lead.pax ?? '—'} guests`];
        if (lead.table_number) bits.push(`Table ${lead.table_number}`);
        if (lead.lead_source) bits.push(lead.lead_source);
        meta.textContent = bits.filter(Boolean).join(' · ');
        who.append(name, meta);
        const right = document.createElement('div');
        right.className = 'day-guest-right';
        const time = document.createElement('time');
        time.className = 'day-guest-time';
        const at = lead.created_at ? new Date(lead.created_at) : null;
        time.textContent = at && !Number.isNaN(at.getTime()) ? timeFmt.format(at) : '—';
        if (at && !Number.isNaN(at.getTime())) time.setAttribute('datetime', lead.created_at);
        const phone = document.createElement('a');
        phone.className = 'day-guest-phone';
        const digits = String(lead.mobile || '').replace(/\D/g, '');
        phone.href = `tel:+${digits.length === 10 ? `91${digits}` : digits}`;
        phone.textContent = digits.length === 10 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : (digits || '—');
        right.append(time, phone);
        row.append(who, right);
        body.append(row);
      }
      details.append(summary, body);
      host.append(details);
    });
    apply();
  };

  toggle.addEventListener('click', () => {
    writeView(readView() === 'date' ? 'list' : 'date');
    apply();
    if (typeof window.renderLedgerDateView === 'function') {
      window.renderLedgerDateView(typeof allCurrentLeads !== 'undefined' ? allCurrentLeads : []);
    }
  });

  apply();
})();
