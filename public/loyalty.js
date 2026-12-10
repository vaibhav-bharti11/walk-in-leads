const state = {
  rules: null,
  guests: [],
  offers: [],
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
    showLogin();
    throw new Error('Please sign in.');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Something went wrong.');
  return body;
}

function showLogin() {
  $('#login-view').hidden = false;
  $('#desk-view').hidden = true;
}

function showDesk() {
  $('#login-view').hidden = true;
  $('#desk-view').hidden = false;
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

function renderRules() {
  const rules = state.rules;
  if (!rules) return;
  $('#rules-line').textContent = `Earn 1 point for every ${money(rules.rupeesPerPoint)} on the bill. Each point is worth ${money(rules.pointValueRupees)}. Redeem from ${rules.minRedeemPoints} points in steps of ${rules.redeemStepPoints}. Points expire ${rules.expiryMonths} months after they are earned.`;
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
    item.addEventListener('click', () => openGuest(guest.mobile));
    list.append(item);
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
  $('#guest-meta').textContent = `${guest.mobile}${guest.birthday ? ` · Birthday ${guest.birthday}` : ''} · ${guest.visits} visit${guest.visits === 1 ? '' : 's'}${guest.outlets && guest.outlets.length ? ` · ${guest.outlets.map(outletLabel).join(', ')}` : ''}`;
  $('#guest-balance').textContent = `${guest.points} points · worth ${money(guest.points * state.rules.pointValueRupees)}`;
  const visitForm = $('#visit-form');
  visitForm.elements.bill_amount.value = '';
  note(visitForm.querySelector('[data-hint]'), `Every ${money(state.rules.rupeesPerPoint)} on the bill adds 1 point.`);
  const redeemForm = $('#redeem-form');
  redeemForm.elements.points.value = '';
  note(redeemForm.querySelector('[data-hint]'), `Minimum ${state.rules.minRedeemPoints}, in steps of ${state.rules.redeemStepPoints}. 1 point = ${money(state.rules.pointValueRupees)}.`);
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
  const query = state.outlet ? `?outlet=${encodeURIComponent(state.outlet)}` : '';
  const data = await api(`/api/admin/loyalty${query}`);
  state.rules = data.rules;
  state.guests = data.guests;
  state.offers = data.offers;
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
  const select = $('#add-guest-form').elements.outlet;
  select.replaceChildren(...state.allowedOutlets.map((name) => {
    const option = el('option', '', outletLabel(name));
    option.value = name;
    return option;
  }));
  if (state.outlet) select.value = state.outlet;
  showDesk();
}

function currentOutlet(guest) {
  return state.outlet || (guest && guest.outlet) || state.allowedOutlets[0];
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  note($('#login-error'), '');
  try {
    const response = await fetch('/api/admin/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: form.username.value, password: form.password.value }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || 'That password is not correct.');
    }
    form.reset();
    await load();
  } catch (error) {
    note($('#login-error'), error.message, true);
  }
});

$('#sign-out').addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin' });
  showLogin();
});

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

load().catch(() => showLogin());
