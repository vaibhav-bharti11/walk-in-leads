const state = {
  settings: null,
  overview: null,
  canEditDefault: false,
  settingsScope: '',
  guests: [],
  offers: [],
  canDelete: false,
  deletedGuests: [],
  allowedOutlets: [],
  outlet: '',
  selected: null,
};

const $ = (selector) => document.querySelector(selector);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    ...options,
  });
  if (response.status === 401) {
    throw new Error('Sign in to the guest ledger first.');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Something went wrong.');
  return body;
}

function note(node, message, isError = false) {
  if (!node) return;
  node.textContent = message || '';
  node.classList.toggle('is-error', Boolean(isError));
}

function money(value) {
  return `₹${Number(value).toLocaleString('en-IN')}`;
}

function outletLabel(name) {
  return name.replace('Embassy — ', 'Embassy ');
}

function renderSheet() {
  const note = $('#sheet-note');
  const button = $('#sheet-sync');
  if (!note || !state.sheet) return;
  note.textContent = state.sheet.configured
    ? `Loyalty sheet: the "${state.sheet.name}" tab in the group spreadsheet, one row per guest, updated whenever a visit, redemption or offer changes.`
    : 'Loyalty sheet: Google Sheets is not set up on this server, so the tab cannot be written yet.';
  if (button) button.hidden = !state.canEditDefault || !state.sheet.configured;
}

function renderRules() {
  const settings = state.settings;
  if (!settings) return;
  const scope = state.outlet ? outletLabel(state.outlet) : 'all outlets';
  $('#rules-line').textContent = `${scope}: earn 1 point for every ${money(settings.rupeesPerPoint)} on the bill. Each point is worth ${money(settings.pointValueRupees)}. Redeem from ${settings.minRedeemPoints} points in steps of ${settings.redeemStepPoints}. Points expire ${settings.expiryMonths} months after they are earned.`;
  // The range counts sit next to the rules so the desk can read the programme the same way as the ledger.
  const summary = $('#loyalty-range-summary');
  if (summary) {
    const range = typeof window.ledgerRange === 'function' ? window.ledgerRange() : { mode: 'all', label: 'All time' };
    const counts = state.summary || {};
    summary.textContent = range.mode === 'all'
      ? `${counts.enrolled ?? 0} guests in the programme · ${counts.visits ?? 0} visits logged · ${counts.redemptions ?? 0} redemptions.`
      : `${range.label} · ${counts.enrolled ?? 0} enrolled · ${counts.visits ?? 0} visits · ${counts.redemptions ?? 0} redemptions.`;
  }
}

const SETTING_FIELDS = ['rupeesPerPoint', 'pointValueRupees', 'minRedeemPoints', 'redeemStepPoints', 'expiryMonths', 'offerDiscount', 'offerDrink', 'offerMessage'];

function settingsForScope(scope) {
  if (!state.overview) return null;
  if (!scope) return state.overview.default;
  return (state.overview.outlets[scope] || {}).settings || null;
}

function fillSettings(scope) {
  const form = $('#settings-form');
  const settings = settingsForScope(scope);
  if (!settings) return;
  for (const field of SETTING_FIELDS) form.elements[field].value = settings[field];
  const customised = scope ? Boolean((state.overview.outlets[scope] || {}).customised) : false;
  $('#settings-scope-note').textContent = scope
    ? (customised ? 'This outlet has its own settings' : 'Following the shared default')
    : 'Shared default for every outlet';
  note(form.querySelector('[data-note]'), '');
}

function renderSettings() {
  const select = $('#settings-scope');
  const options = [];
  if (state.canEditDefault) options.push({ value: '', label: 'Shared default (all outlets)' });
  for (const name of state.allowedOutlets) options.push({ value: name, label: outletLabel(name) });
  select.replaceChildren(...options.map((option) => {
    const node = el('option', '', option.label);
    node.value = option.value;
    return node;
  }));
  const wanted = options.some((option) => option.value === state.settingsScope)
    ? state.settingsScope
    : (options[0] ? options[0].value : '');
  state.settingsScope = wanted;
  select.value = wanted;
  fillSettings(wanted);
}

function renderPills() {
  const nav = $('#outlet-pills');
  nav.replaceChildren();
  const options = [{ value: '', label: 'All outlets' }, ...state.allowedOutlets.map((name) => ({ value: name, label: outletLabel(name) }))];
  for (const option of options) {
    const button = el('button', option.value === state.outlet ? 'is-active' : '', option.label);
    button.type = 'button';
    button.addEventListener('click', () => {
      state.outlet = option.value;
      state.selected = null;
      $('#guest-card').hidden = true;
      renderPills();
      load();
    });
    nav.append(button);
  }
}

function renderGuestList() {
  const list = $('#guest-list');
  list.replaceChildren();
  const term = $('#search-input').value.trim().toLowerCase();
  const guests = state.guests.filter((guest) => !term
    || guest.name.toLowerCase().includes(term)
    || guest.mobile.includes(term.replace(/\D/g, '')));
  $('#guest-empty').hidden = guests.length > 0;
  for (const guest of guests) {
    const item = el('li');
    const who = el('div', 'who');
    who.append(el('strong', '', guest.name), el('small', '', `${guest.mobile} · ${guest.visits} visit${guest.visits === 1 ? '' : 's'} · ${guest.outlets.map(outletLabel).join(', ')}`));
    item.append(who, el('span', 'pts', `${guest.points} pts`));
    if (state.canDelete) {
      const remove = el('button', 'feedback-delete', 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', async (event) => {
        event.stopPropagation();
        if (!window.confirm(`Remove ${guest.name || guest.mobile} from the programme? Their record, points and history are kept and can be restored.`)) return;
        try {
          await api('/api/admin/loyalty/guest/delete', { method: 'POST', body: JSON.stringify({ mobile: guest.mobile }) });
          await load();
        } catch (error) {
          window.alert(error.message);
        }
      });
      item.append(remove);
    }
    item.addEventListener('click', () => openGuest(guest.mobile));
    list.append(item);
  }
  renderDeletedGuests();
}

// Removed guests stay visible to the super admin, with a way back.
function renderDeletedGuests() {
  const list = $('#guest-list');
  if (!list || !list.parentElement) return;
  let host = $('#deleted-guests');
  if (!host) {
    host = el('div', 'feedback-deleted');
    host.id = 'deleted-guests';
    list.insertAdjacentElement('afterend', host);
  }
  host.replaceChildren();
  host.hidden = !state.canDelete || !state.deletedGuests.length;
  if (host.hidden) return;
  host.append(el('p', 'feedback-deleted-head', `Removed guests · ${state.deletedGuests.length}`));
  for (const guest of state.deletedGuests) {
    const row = el('div', 'feedback-deleted-row');
    const when = guest.deleted_at
      ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(guest.deleted_at))
      : '';
    const text = el('span', 'feedback-deleted-text', `${guest.name || 'Guest'} · ${guest.mobile} · ${guest.outlet ? outletLabel(guest.outlet) : 'any outlet'} · removed ${when}${guest.delete_reason ? ` · ${guest.delete_reason}` : ''}`);
    const restore = el('button', 'feedback-restore', 'Restore');
    restore.type = 'button';
    restore.addEventListener('click', async () => {
      try {
        await api('/api/admin/loyalty/guest/restore', { method: 'POST', body: JSON.stringify({ mobile: guest.mobile }) });
        await load();
      } catch (error) {
        window.alert(error.message);
      }
    });
    row.append(text, restore);
    host.append(row);
  }
}

function renderOffers() {
  const list = $('#offer-list');
  list.replaceChildren();
  $('#offer-count').textContent = String(state.offers.length);
  $('#offer-empty').hidden = state.offers.length > 0;
  for (const offer of state.offers) {
    const item = el('li');
    item.append(el('p', 'offer-text', offer.message));
    const actions = el('div', 'offer-actions');
    const link = el('a', 'solid-btn', 'Open WhatsApp');
    link.href = `https://wa.me/91${offer.mobile}?text=${encodeURIComponent(offer.message)}`;
    link.target = '_blank';
    link.rel = 'noopener';
    const done = el('button', 'ghost-btn', 'Mark sent');
    done.type = 'button';
    done.addEventListener('click', async () => {
      done.disabled = true;
      try {
        await api('/api/admin/loyalty/offer', { method: 'POST', body: JSON.stringify({ id: offer.id }) });
        await load();
      } catch (error) {
        done.disabled = false;
        window.alert(error.message);
      }
    });
    actions.append(link, done);
    item.append(actions);
    list.append(item);
  }
}

function renderDetail(detail) {
  state.selected = detail;
  const { guest, events } = detail;
  $('#guest-card').hidden = false;
  $('#guest-name').textContent = guest.name;
  if (detail.enrolledFromLedger) {
    note($('#card-note'), `${guest.name} was in the guest ledger, so they were added to the programme just now. No points yet.`);
  } else {
    note($('#card-note'), '');
  }
  $('#guest-meta').textContent = `${guest.mobile}${guest.birthday ? ` · Birthday ${guest.birthday}` : ''} · ${guest.visits} visit${guest.visits === 1 ? '' : 's'}${guest.outlets && guest.outlets.length ? ` · ${guest.outlets.map(outletLabel).join(', ')}` : ''}`;
  $('#guest-balance').textContent = `${guest.points} points · worth ${money(guest.points * (state.settings ? state.settings.pointValueRupees : 1))}`;
  const visitForm = $('#visit-form');
  visitForm.elements.bill_amount.value = '';
  const settings = state.settings || {};
  note(visitForm.querySelector('[data-hint]'), `Every ${money(settings.rupeesPerPoint)} on the bill adds 1 point.`);
  const redeemForm = $('#redeem-form');
  redeemForm.elements.points.value = '';
  note(redeemForm.querySelector('[data-hint]'), `Minimum ${settings.minRedeemPoints}, in steps of ${settings.redeemStepPoints}. 1 point = ${money(settings.pointValueRupees)}.`);
  const list = $('#event-list');
  list.replaceChildren();
  if (!events.length) list.append(el('li', '', 'No visits logged yet.'));
  for (const event of events) {
    const item = el('li');
    const when = new Date(event.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
    if (event.kind === 'visit') {
      const points = event.points > 0 ? `+${event.points} points` : 'no points';
      item.append(el('span', 'ev-points', `${points} · ${event.outlet}${event.bill_amount ? ` · ${money(event.bill_amount)}` : ''}`));
    } else {
      item.append(el('span', 'ev-points', `−${Math.abs(event.points)} points redeemed · ${event.outlet} · code ${event.code || '—'}`));
    }
    item.append(el('div', 'ev-meta', when));
    list.append(item);
  }
}

async function openGuest(mobile) {
  try {
    const detail = await api(`/api/admin/loyalty/guest?mobile=${encodeURIComponent(mobile)}`);
    renderDetail(detail);
    $('#guest-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    window.alert(error.message);
  }
}

async function load() {
  const params = [];
  if (state.outlet) params.push(`outlet=${encodeURIComponent(state.outlet)}`);
  const range = typeof window.ledgerRange === 'function' ? window.ledgerRange() : { from: '', to: '' };
  if (range.from) params.push(`from=${encodeURIComponent(range.from)}`);
  if (range.to) params.push(`to=${encodeURIComponent(range.to)}`);
  const query = params.length ? `?${params.join('&')}` : '';
  const data = await api(`/api/admin/loyalty${query}`);
  state.settings = data.settings;
  state.overview = data.overview;
  state.canEditDefault = data.canEditDefault;
  state.sheet = data.sheet;
  state.summary = data.summary;
  state.guests = data.guests;
  state.offers = data.offers;
  state.canDelete = Boolean(data.canDelete);
  state.deletedGuests = data.deletedGuests || [];
  state.allowedOutlets = data.allowedOutlets;
  if (state.selected) {
    const still = data.guests.find((guest) => guest.mobile === state.selected.guest.mobile);
    if (still) await openGuest(still.mobile);
    else $('#guest-card').hidden = true;
  }
  renderRules();
  renderPills();
  renderGuestList();
  renderOffers();
  renderSettings();
  renderSheet();
  const select = $('#add-guest-form').elements.outlet;
  select.replaceChildren(...state.allowedOutlets.map((name) => {
    const option = el('option', '', outletLabel(name));
    option.value = name;
    return option;
  }));
  if (state.outlet) select.value = state.outlet;
}

function currentOutlet(guest) {
  return state.outlet || (guest && guest.outlet) || state.allowedOutlets[0];
}

$('#search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  renderGuestList();
  const term = $('#search-input').value.replace(/\D/g, '');
  if (term.length === 10) openGuest(term);
});

$('#search-input').addEventListener('input', renderGuestList);

$('#add-guest-toggle').addEventListener('click', () => {
  const form = $('#add-guest-form');
  form.hidden = !form.hidden;
  note(form.querySelector('[data-note]'), '');
});

$('#add-guest-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const target = form.querySelector('[data-note]');
  note(target, '');
  try {
    const detail = await api('/api/admin/loyalty/guest', {
      method: 'POST',
      body: JSON.stringify({
        name: form.elements.name.value,
        mobile: form.elements.mobile.value,
        birthday: form.elements.birthday.value,
        outlet: form.elements.outlet.value,
      }),
    });
    form.reset();
    form.hidden = true;
    await load();
    renderDetail(detail);
  } catch (error) {
    note(target, error.message, true);
  }
});

$('#close-guest').addEventListener('click', () => {
  $('#guest-card').hidden = true;
  state.selected = null;
});

const importButton = $('#import-leads');
if (importButton) {
  importButton.addEventListener('click', async () => {
    importButton.disabled = true;
    const label = importButton.textContent;
    importButton.textContent = 'Adding…';
    try {
      const result = await api('/api/admin/loyalty/import', { method: 'POST', body: JSON.stringify({}) });
      importButton.textContent = label;
      window.alert(`${result.added} guest${result.added === 1 ? '' : 's'} added from the guest ledger. ${result.known} were already in the programme.`);
      await load();
    } catch (error) {
      importButton.textContent = label;
      window.alert(error.message);
    } finally {
      importButton.disabled = false;
    }
  });
}

document.addEventListener('range-changed', () => { if (document.querySelector('#loyalty-report')?.open) refresh(); });

$('#visit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const target = $('#card-note');
  note(target, '');
  try {
    const result = await api('/api/admin/loyalty/visit', {
      method: 'POST',
      body: JSON.stringify({
        mobile: state.selected.guest.mobile,
        outlet: currentOutlet(state.selected.guest),
        bill_amount: form.elements.bill_amount.value,
      }),
    });
    note(target, result.awarded > 0 ? `Visit logged. ${result.awarded} points added, balance ${result.guest.points}.` : 'Visit logged. No points because no bill amount was entered.');
    await load();
  } catch (error) {
    note(target, error.message, true);
  }
});

$('#redeem-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const target = $('#card-note');
  note(target, '');
  try {
    const result = await api('/api/admin/loyalty/redeem', {
      method: 'POST',
      body: JSON.stringify({
        mobile: state.selected.guest.mobile,
        outlet: currentOutlet(state.selected.guest),
        points: form.elements.points.value,
      }),
    });
    const banner = $('#code-banner');
    banner.hidden = false;
    banner.replaceChildren(
      el('span', '', `Give this code at the table: `),
      el('strong', '', result.code),
      el('span', '', ` · ${result.redeemed} points = ${money(result.valueRupees)} off. Balance now ${result.guest.points}.`),
    );
    await load();
  } catch (error) {
    note(target, error.message, true);
  }
});

const sheetButton = $('#sheet-sync');
if (sheetButton) {
  sheetButton.addEventListener('click', async () => {
    const status = $('#sheet-status');
    sheetButton.disabled = true;
    note(status, 'Writing the loyalty sheet…');
    try {
      const result = await api('/api/admin/loyalty/sheet', { method: 'POST', body: JSON.stringify({}) });
      note(status, `Sheet updated: ${result.updated} rows refreshed, ${result.appended} new guests added.`);
    } catch (error) {
      note(status, error.message, true);
    } finally {
      sheetButton.disabled = false;
    }
  });
}

$('#settings-scope').addEventListener('change', (event) => {
  state.settingsScope = event.target.value;
  fillSettings(state.settingsScope);
});

$('#settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const target = form.querySelector('[data-note]');
  note(target, '');
  const payload = { scope: state.settingsScope };
  for (const field of SETTING_FIELDS) payload[field] = form.elements[field].value;
  try {
    const saved = await api('/api/admin/loyalty/settings', { method: 'POST', body: JSON.stringify(payload) });
    state.overview = saved.overview;
    if (state.settingsScope === '') state.settings = saved.overview.default;
    else state.settings = settingsForScope(state.settingsScope);
    renderRules();
    fillSettings(state.settingsScope);
    note(target, 'Saved. The desk and every new WhatsApp offer now follow this.');
    await load();
  } catch (error) {
    note(target, error.message, true);
  }
});

let lastVisible = false;

function syncOutletFromLedger() {
  const ledgerFilter = document.querySelector('#outlet-filter');
  if (ledgerFilter && ledgerFilter.value && state.allowedOutlets.includes(ledgerFilter.value)) {
    state.outlet = ledgerFilter.value;
  }
}

async function refresh() {
  syncOutletFromLedger();
  try {
    await load();
  } catch (error) {
    // Signed out or offline; the CRM owns the sign-in.
  }
}

function watchDashboard() {
  const dashboard = document.querySelector('#dashboard-view');
  const visible = Boolean(dashboard && !dashboard.hidden);
  if (visible && !lastVisible) refresh();
  lastVisible = visible;
}

setInterval(watchDashboard, 1000);

const section = document.querySelector('#loyalty-report');
if (section) section.addEventListener('toggle', () => { if (section.open) refresh(); });

const navLink = document.querySelector('#loyalty-nav-link');
if (navLink && section) {
  navLink.addEventListener('click', (event) => {
    event.preventDefault();
    section.open = true;
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    refresh();
  });
}
