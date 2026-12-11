const { gsap } = window;
const form = document.querySelector('#lead-form');
const nameInput = document.querySelector('#guest-name');
const mobileInput = document.querySelector('#guest-mobile');
const customerCheckButton = document.querySelector('#check-customer');
const customerCheckStatus = document.querySelector('#customer-check-status');
let lastLookupDigits = '';
let lookupTimer = null;
const paxInput = document.querySelector('#guest-pax');
const visitDateInput = document.querySelector('#visit-date');
const tableNumberInput = document.querySelector('#table-number');
const leadSourceSelect = document.querySelector('#lead-source');
const customSourceGroup = document.querySelector('#custom-source-group');
const customSourceInput = document.querySelector('#custom-source');
const submitButton = form.querySelector('button[type="submit"]');
const outletSelect = document.querySelector('#outlet-select');
const checkInView = document.querySelector('#check-in-view');
const successView = document.querySelector('#success-view');
const status = document.querySelector('#form-status');
const reduceTransparency = window.matchMedia('(prefers-reduced-transparency: reduce)');
const themeColor = document.querySelector('meta[name="theme-color"]');
const themes = {
  Kampai: {
    brand: 'kampai',
    location: 'Plate & Pour · Aerocity',
    note: 'Japanese hospitality, in the heart of Delhi.',
    title: 'Come in. Stay a while.',
    copy: 'Leave us your name and number—we’ll make sure every visit feels familiar.',
    action: 'Join Kampai’s guest list',
    color: '#1c1a19',
    image: '/brands/kampai-interior.png',
  },
  Basque: {
    brand: 'basque',
    location: 'Restaurant · Garden · Dehradun',
    note: 'Garden dining beneath the Dehradun sky.',
    title: 'Your evening begins here.',
    copy: 'A name and number is all we need to make your next welcome feel personal.',
    action: 'Join Basque’s guest list',
    color: '#1f4c42',
    image: '/brands/basque-garden.jpg',
  },
  'Embassy — Connaught Place': {
    brand: 'embassy',
    location: 'Connaught Place · Since 1948',
    note: 'A Delhi tradition, welcoming generations.',
    title: 'Some welcomes never go out of style.',
    copy: 'Share your details once, and let The Embassy remember the pleasure of having you.',
    action: 'Join The Embassy guest list',
    color: '#b11226',
    image: '/brands/embassy-cp.jpg',
  },
  'Embassy — Elan Epic': {
    brand: 'embassy',
    location: 'Elan Epic, Gurugram · Since 1948',
    note: 'A Delhi tradition, now in Gurugram.',
    title: 'Modern luxury, timeless taste.',
    copy: 'Share your details once, and let The Embassy remember the pleasure of having you.',
    action: 'Join The Embassy guest list',
    color: '#b11226',
    image: '/brands/embassy-elan.jpg',
  },
  'Embassy — Vasant Kunj': {
    brand: 'embassy',
    location: 'DLF Promenade, Vasant Kunj · Since 1948',
    note: 'Conservatory dining, welcoming generations.',
    title: 'A serene setting for cherished moments.',
    copy: 'Share your details once, and let The Embassy remember the pleasure of having you.',
    action: 'Join The Embassy guest list',
    color: '#b11226',
    image: '/brands/embassy-vk.jpg',
  },
};
let reduceMotion = false;
let checkedCustomer = null;
let checkInProgress = false;
let lastDuplicateWarningKey = '';
const blockedVisitKeys = new Set();
const duplicateMessage = 'This number already has a visit on this date. Please register using a different number for more than 1 guest.';

function indianDate(value) {
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(value));
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function today() {
  return indianDate(new Date());
}

function visitDay(visit) {
  return visit.visit_date || (visit.created_at ? indianDate(visit.created_at) : '');
}

function visitKey() {
  return `${mobileDigits()}:${visitDateInput.value}`;
}

function isSameDayGroupDuplicate() {
  return Number(paxInput.value) > 1 && (blockedVisitKeys.has(visitKey())
    || (checkedCustomer?.mobile === mobileDigits()
      && checkedCustomer.visits.some((visit) => visitDay(visit) === visitDateInput.value)));
}

visitDateInput.value = today();

document.documentElement.classList.toggle('reduce-transparency', reduceTransparency.matches);
reduceTransparency.addEventListener?.('change', (event) => {
  document.documentElement.classList.toggle('reduce-transparency', event.matches);
});

const mm = gsap.matchMedia();
mm.add(
  { all: '(min-width: 0px)', reduceMotion: '(prefers-reduced-motion: reduce)' },
  (context) => {
    reduceMotion = context.conditions.reduceMotion;
    if (!reduceMotion) {
      gsap.from('.guest-header', { autoAlpha: 0, y: -12, duration: 0.55, ease: 'power2.out' });
      gsap.from('.guest-card', { autoAlpha: 0, y: 18, duration: 0.7, ease: 'power2.out' });
    }
  },
);

function renderTheme(value) {
  const theme = themes[value] || themes.Kampai;
  document.body.dataset.brand = theme.brand;
  document.body.dataset.outlet = value;
  const brandImage = document.querySelector('.brand-image');
  if (brandImage && theme.image) {
    brandImage.style.setProperty('background-image', `url("${theme.image}")`, 'important');
  }
  document.querySelector('#brand-location').textContent = theme.location;
  document.querySelector('#brand-note').textContent = theme.note;
  document.querySelector('#welcome-title').textContent = theme.title;
  document.querySelector('#welcome-copy').textContent = theme.copy;
  document.querySelector('#submit-label').textContent = theme.action;
  themeColor.content = theme.color;
}

function setTheme(value) {
  if (reduceMotion) return renderTheme(value);
  const changing = ['.brand-backdrop', '.guest-card__content'];
  gsap.to(changing, {
    autoAlpha: 0,
    duration: 0.18,
    ease: 'power1.in',
    overwrite: true,
    onComplete: () => {
      renderTheme(value);
      gsap.fromTo(changing, { autoAlpha: 0 }, {
        autoAlpha: 1,
        duration: 0.42,
        ease: 'power2.out',
        overwrite: true,
        clearProps: 'opacity,visibility',
      });
    },
  });
}

function mobileDigits() {
  let digits = mobileInput.value.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  return digits;
}

function setCheckStatus(message, { retry = false } = {}) {
  if (!customerCheckStatus) return;
  customerCheckStatus.textContent = message || '';
  customerCheckStatus.hidden = !message;
  customerCheckStatus.classList.toggle('is-busy', Boolean(message) && !retry);
  // The button is only a fallback: it appears when a check could not finish, never otherwise.
  if (customerCheckButton) customerCheckButton.hidden = !retry;
}

function setError(input, message) {
  const target = document.querySelector(`#${input.getAttribute('aria-describedby')}`);
  target.textContent = message;
  input.setAttribute('aria-invalid', message ? 'true' : 'false');
}

function updateCustomSource() {
  const isCustom = leadSourceSelect.value === 'Custom';
  customSourceGroup.hidden = !isCustom;
  customSourceInput.required = isCustom;
  if (!isCustom) {
    customSourceInput.value = '';
    setError(customSourceInput, '');
  }
}

function validate({ showErrors = false } = {}) {
  const nameValid = nameInput.value.trim().replace(/\s+/g, ' ').length >= 2;
  const mobileValid = /^[6-9]\d{9}$/.test(mobileDigits());
  const pax = Number(paxInput.value);
  const paxValid = Number.isInteger(pax) && pax >= 1 && pax <= 50;
  const visitDateValid = /^\d{4}-\d{2}-\d{2}$/.test(visitDateInput.value);
  const tableNumberValid = tableNumberInput.value.trim().length >= 1 && tableNumberInput.value.trim().length <= 20;
  const sourceValid = ['Walk-in', 'District', 'EazyDiner', 'Dineout', 'Custom'].includes(leadSourceSelect.value);
  const customSourceValid = leadSourceSelect.value !== 'Custom'
    || (customSourceInput.value.trim().length >= 2 && customSourceInput.value.trim().length <= 50);
  if (showErrors) {
    setError(nameInput, nameValid ? '' : 'Please enter your name.');
    setError(mobileInput, !mobileValid ? 'Enter a valid 10-digit mobile number.' : isSameDayGroupDuplicate() ? duplicateMessage : '');
    setError(paxInput, paxValid ? '' : 'Enter 1 to 50 guests.');
    setError(visitDateInput, visitDateValid ? '' : 'Choose a visit date.');
    setError(tableNumberInput, tableNumberValid ? '' : 'Enter a table number.');
    setError(leadSourceSelect, sourceValid ? '' : 'Choose a booking source.');
    setError(customSourceInput, customSourceValid ? '' : 'Enter the custom booking source.');
  }
  const valid = nameValid && mobileValid && paxValid && visitDateValid && tableNumberValid && sourceValid && customSourceValid
    && !isSameDayGroupDuplicate() && !checkInProgress;
  submitButton.disabled = !valid || submitButton.classList.contains('is-loading');
  return valid;
}

for (const input of [nameInput, mobileInput, paxInput, visitDateInput, tableNumberInput, customSourceInput]) {
  input.addEventListener('input', () => {
    setError(input, '');
    status.textContent = '';
    validate();
  });
  // Leaving a field only refreshes the button; it never paints errors for the rest of the form.
  // Errors belong to the submit, and a lookup on its own must not show any.
  input.addEventListener('blur', () => validate());
}

leadSourceSelect.addEventListener('change', () => {
  updateCustomSource();
  setError(leadSourceSelect, '');
  validate();
});
leadSourceSelect.addEventListener('blur', () => validate());
updateCustomSource();

const customerDialog = document.querySelector('#customer-match-dialog');
const customerDialogTitle = document.querySelector('#customer-match-title');
const customerDialogCopy = document.querySelector('#customer-match-copy');
const customerMatches = document.querySelector('#customer-matches');
const customerHints = document.querySelector('#customer-hints');
const duplicateDialog = document.querySelector('#duplicate-visit-dialog');
let lookupController;
let lookupVersion = 0;

function clearCustomerLookup() {
  lookupController?.abort();
  lookupVersion += 1;
  checkInProgress = false;
  lastLookupDigits = '';
  setCheckStatus('');
  if (customerCheckButton) customerCheckButton.disabled = false;
  customerHints.hidden = true;
  customerHints.replaceChildren();
  if (customerDialog.open) customerDialog.close();
  if (duplicateDialog.open) duplicateDialog.close();
}

function updateDuplicateWarning() {
  if (!isSameDayGroupDuplicate()) {
    lastDuplicateWarningKey = '';
    if (/^[6-9]\d{9}$/.test(mobileDigits())) setError(mobileInput, '');
    if (duplicateDialog.open) duplicateDialog.close();
    return;
  }
  setError(mobileInput, duplicateMessage);
  if (lastDuplicateWarningKey === visitKey()) return;
  lastDuplicateWarningKey = visitKey();
  if (customerDialog.open) customerDialog.close();
  if (!duplicateDialog.open) duplicateDialog.showModal();
}

function visitDescription(visit) {
  const date = visitDay(visit);
  const formatted = date ? new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric',
  }).format(new Date(`${date}T00:00:00`)) : 'Date unavailable';
  return `${visit.outlet} · ${formatted} · ${visit.pax ?? 'Unknown'} guests`;
}

function autofillCustomer({ name, mobile }) {
  nameInput.value = name;
  mobileInput.value = mobile;
  setError(nameInput, '');
  setError(mobileInput, '');
}


async function lookupCustomer() {
  clearCustomerLookup();
  checkedCustomer = null;
  lastDuplicateWarningKey = '';
  if (!/^[6-9]\d{9}$/.test(mobileDigits())) {
    setError(mobileInput, 'Enter a valid 10-digit mobile number.');
    mobileInput.focus();
    return;
  }
  setError(mobileInput, '');
  const version = lookupVersion;
  const digits = mobileDigits();
  lastLookupDigits = digits;
  checkInProgress = true;
  if (customerCheckButton) customerCheckButton.disabled = true;
  setCheckStatus('Checking this number…');
  lookupController = new AbortController();
  try {
    const request = (path, body) => fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: lookupController.signal,
      body: JSON.stringify(body),
    });
    // One request answers for every outlet: the ledger and the bookings together.
    const customerResponse = await request('/api/customers/match', { mobile: mobileDigits() });
    if (!customerResponse.ok) throw new Error('Lookup unavailable');
    const payload = await customerResponse.json();
    const customers = payload.customers || [];
    if (version !== lookupVersion || checkInView.hidden || submitButton.classList.contains('is-loading')) return;
    customerMatches.replaceChildren();

    // The public page is told a name and nothing else, so the card is one line and one button.
    // Visits, bookings and programme membership stay on the staff side, in the dashboard.
    const found = customers
      .map((customer) => customer.name)
      .filter(Boolean)
      .slice(0, 3);
    checkedCustomer = null;
    customerDialogTitle.textContent = found.length ? 'Existing customer' : 'New customer';
    customerDialogCopy.textContent = found.length
      ? 'This number is already on our list. Use the saved name, or enter the guest’s own details.'
      : 'No previous visit was found. If this guest has a reservation, use it to autofill the form.';
    if (!found.length) {
      const section = document.createElement('section');
      section.className = 'customer-match';
      const heading = document.createElement('h3'); heading.textContent = 'No previous customer record';
      const copy = document.createElement('p'); copy.textContent = 'This number will create a new customer record when the visit is saved.';
      section.append(heading, copy); customerMatches.append(section);
    }
    for (const name of found) {
      const section = document.createElement('section');
      section.className = 'customer-match';
      const heading = document.createElement('h3');
      heading.textContent = name;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'primary-action liquid-button';
      button.textContent = 'Use this name';
      button.addEventListener('click', () => {
        autofillCustomer({ name, mobile: mobileDigits() });
        validate();
        customerDialog.close();
        paxInput.focus();
      });
      section.append(heading, button);
      customerMatches.append(section);
    }
    setCheckStatus('');
    if (!customerDialog.open) customerDialog.showModal();
  } catch (error) {
    if (error.name !== 'AbortError' && version === lookupVersion) {
      customerHints.textContent = 'Previous visits could not be checked. You can still enter details and save this visit.';
      customerHints.hidden = false;
      setCheckStatus('Could not check this number.', { retry: true });
    }
  } finally {
    if (version === lookupVersion) {
      checkInProgress = false;
      if (customerCheckButton) customerCheckButton.disabled = false;
      validate();
      // A lookup never leaves validation messages behind, whatever the rest of the form holds.
      for (const field of [nameInput, paxInput, visitDateInput, tableNumberInput, customSourceInput]) setError(field, '');
    }
  }
}

customerCheckButton.addEventListener('click', lookupCustomer);

// The check runs itself once a whole number is in: typed, pasted, or pasted with +91 in front.
// It fires once per number, not on every keystroke, and any edit after a result clears that result.
mobileInput.addEventListener('input', () => {
  const digits = mobileDigits();
  clearTimeout(lookupTimer);
  if (digits.length === 10) {
    if (digits === lastLookupDigits) return;
    lookupTimer = setTimeout(() => {
      if (mobileDigits() === digits && !checkInProgress) lookupCustomer();
    }, 400);
    return;
  }
  if (!lastLookupDigits) return;
  // Fewer than ten digits now: whatever is on screen belongs to a number that is no longer there.
  lastLookupDigits = '';
  lookupVersion += 1;
  lookupController?.abort();
  if (customerDialog.open) customerDialog.close();
  customerMatches.replaceChildren();
  customerHints.hidden = true;
  setCheckStatus('');
});

mobileInput.addEventListener('input', () => {
  clearCustomerLookup();
  checkedCustomer = null;
  lastDuplicateWarningKey = '';
  validate();
});
for (const input of [paxInput, visitDateInput]) input.addEventListener('input', updateDuplicateWarning);
document.querySelector('#dismiss-customer-match').addEventListener('click', () => customerDialog.close());
document.querySelector('#dismiss-duplicate-visit').addEventListener('click', () => {
  duplicateDialog.close();
  mobileInput.focus();
});

const feedbackVenues = { 'Kampai': 'kampai', 'Basque': 'basque', 'Embassy — Elan Epic': 'embassy-elan', 'Embassy — Vasant Kunj': 'embassy-vk' };
function updateFeedbackLink() {
  const link = document.querySelector('#feedback-qr-link');
  const venue = feedbackVenues[outletSelect.value];
  link.hidden = !venue;
  if (venue) link.href = `/feedback-qr?venue=${venue}`;
}
outletSelect.addEventListener('change', () => { setTheme(outletSelect.value); updateFeedbackLink(); });
// Optional ?outlet=<exact outlet name> preselects an outlet. Unknown or missing values change nothing.
{
  const requested = new URLSearchParams(window.location.search || '').get('outlet');
  if (requested && [...outletSelect.options].some((o) => o.value === requested)) outletSelect.value = requested;
}
renderTheme(outletSelect.value);
updateFeedbackLink();

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submitButton.classList.contains('is-loading')) return;
  if (!validate({ showErrors: true })) return;
  const selectedOutlet = outletSelect.value;
  const submittedVisitKey = visitKey();

  clearCustomerLookup();

  submitButton.disabled = true;
  submitButton.classList.add('is-loading');
  status.textContent = 'Adding you to the guest list…';

  try {
    const response = await fetch('/api/leads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: nameInput.value,
        mobile: mobileInput.value,
        outlet: selectedOutlet,
        pax: paxInput.value,
        visit_date: visitDateInput.value,
        table_number: tableNumberInput.value,
        lead_source: leadSourceSelect.value,
        custom_source: customSourceInput.value,
      }),
    });
    const payload = await response.json();
    if (!response.ok) {
      if (payload.code === 'same_day_group_duplicate') {
        blockedVisitKeys.add(submittedVisitKey);
        if (visitKey() === submittedVisitKey) {
          lastDuplicateWarningKey = '';
          updateDuplicateWarning();
          throw new Error(payload.error);
        }
        throw new Error('The previous entry was not saved because its number already had a visit on that date. Check the current details and try again.');
      }
      if (payload.field === 'name') setError(nameInput, payload.error);
      if (payload.field === 'mobile') setError(mobileInput, payload.error);
      if (payload.field === 'pax') setError(paxInput, payload.error);
      if (payload.field === 'visit_date') setError(visitDateInput, payload.error);
      if (payload.field === 'table_number') setError(tableNumberInput, payload.error);
      if (payload.field === 'lead_source') setError(leadSourceSelect, payload.error);
      if (payload.field === 'custom_source') setError(customSourceInput, payload.error);
      throw new Error(payload.error);
    }

    document.querySelector('#success-outlet').textContent = selectedOutlet;
    status.textContent = '';
    if (reduceMotion) {
      checkInView.hidden = true;
      successView.hidden = false;
    } else {
      gsap.to(checkInView, {
        autoAlpha: 0,
        y: -12,
        duration: 0.24,
        ease: 'power1.in',
        onComplete: () => {
          checkInView.hidden = true;
          successView.hidden = false;
          gsap.fromTo(successView, { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: 0.45, ease: 'power2.out' });
        },
      });
    }
  } catch (error) {
    status.textContent = error.message === 'Failed to fetch'
      ? 'We couldn’t save this check-in. Please try once more.'
      : error.message;
    validate();
  } finally {
    submitButton.classList.remove('is-loading');
    validate();
  }
});

document.querySelector('#next-guest').addEventListener('click', () => {
  clearCustomerLookup();
  checkedCustomer = null;
  lastDuplicateWarningKey = '';
  blockedVisitKeys.clear();
  form.reset();
  nameInput.value = '';
  mobileInput.value = '';
  paxInput.value = '';
  visitDateInput.value = today();
  tableNumberInput.value = '';
  leadSourceSelect.value = 'Walk-in';
  customSourceInput.value = '';
  updateCustomSource();
  checkInView.hidden = false;
  successView.hidden = true;
  gsap.set([checkInView, successView], { clearProps: 'all' });
  validate();
  mobileInput.focus();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js'));
}
