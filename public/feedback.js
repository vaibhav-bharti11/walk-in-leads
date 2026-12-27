const form = document.querySelector('#feedback-form');
const result = document.querySelector('#feedback-result');
const incentive = document.querySelector('#feedback-incentive');
const incentiveQuestion = incentive.querySelector('.incentive-question');
const incentiveTitle = document.querySelector('#incentive-title');
const incentiveChoices = document.querySelector('#incentive-choices');
const incentiveForm = document.querySelector('#incentive-form');
const incentiveResult = document.querySelector('#incentive-result');
const params = new URLSearchParams(location.search);
const venue = params.get('venue') || '';
const source = params.get('source') === 'qr' ? 'qr' : 'web';
const requestId = crypto.randomUUID();
let feedbackId = '';

document.body.dataset.venue = venue;
fetch(`/api/feedback-config?venue=${encodeURIComponent(venue)}`).then((r) => r.ok ? r.json() : null).then((config) => {
  if (!config) { form.hidden = true; result.classList.add('is-visible'); result.innerHTML = '<h2>Link not found.</h2>'; return; }
  document.querySelector('#venue-name').textContent = config.name;
  document.title = `Feedback · ${config.name}`;
  if (config.visitedQuestion) document.querySelector('#visited-legend').textContent = config.visitedQuestion;
});

const groups = [...document.querySelectorAll('[data-question]')];
for (const group of groups) {
  const buttons = [...group.querySelectorAll('button')];
  const input = group.querySelector('input[type="hidden"]');
  const error = group.querySelector('.field-error');
  for (const button of buttons) {
    button.onclick = () => {
      input.value = button.dataset.value;
      error.textContent = '';
      buttons.forEach((item) => item.classList.toggle('is-selected', item === button));
    };
  }
}

const nameInput = form.elements.name;
const fieldError = (input) => input.closest('.field').querySelector('.field-error');
nameInput.addEventListener('input', () => { fieldError(nameInput).textContent = ''; });


const GOOGLE_MARK = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
const COCKTAIL_GLASS = '<img class="incentive-glass" src="/brands/cocktail-glass.webp" alt="" width="420" height="420" decoding="async">';

function openThankYouModal() {
  const existing = document.querySelector('.thankyou-modal');
  if (existing) return existing;
  const overlay = document.createElement('div');
  overlay.className = 'thankyou-overlay';
  const modal = document.createElement('div');
  modal.className = 'thankyou-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'thankyou-close';
  close.setAttribute('aria-label', 'Close');
  close.textContent = '\u00d7';
  close.addEventListener('click', () => overlay.remove());
  const resultBlock = document.querySelector('#feedback-result');
  const incentiveBlock = document.querySelector('#feedback-incentive');
  modal.append(close, resultBlock, incentiveBlock);
  overlay.append(modal);
  document.body.append(overlay);
  document.body.style.overflow = 'hidden';
  return modal;
}

function showMessage(container, text, extra) {
  container.replaceChildren();
  const heading = document.createElement('h2');
  heading.textContent = text;
  container.append(heading);
  if (extra) container.append(extra);
  container.classList.add('is-visible');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  let missing = false;
  for (const group of groups) {
    const value = group.querySelector('input[type="hidden"]').value;
    if (!value) {
      const label = group.dataset.question === 'visited' ? 'Please answer the first question.' : 'Please choose a rating.';
      group.querySelector('.field-error').textContent = label;
      missing = true;
    }
  }
  if (!nameInput.value.trim()) { fieldError(nameInput).textContent = 'Please enter your name.'; missing = true; }
  if (missing) return;
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const response = await fetch('/api/feedback', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ venue, source, request_id: requestId, visited_before: form.elements.visited_before.value,
        food_rating: form.elements.food_rating.value, service_rating: form.elements.service_rating.value,
        comment: form.elements.comment.value, name: form.elements.name.value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    feedbackId = data.id || '';
    form.hidden = true;
    openThankYouModal();
    // The question heading belongs to the form, not to the thank-you card.
    document.querySelector('#feedback-title').hidden = true;
    document.querySelector('.booking-header .booking-assurance').hidden = true;
    // The server only returns a review link for high ratings.
    const extra = document.createDocumentFragment();
    if (data.askGoogleReview) {
      const note = document.createElement('p');
      note.textContent = 'If you enjoyed your visit, we would be grateful if you shared a Google review.';
      const link = document.createElement('a');
      link.className = 'result-action';
      link.href = data.googleReviewUrl;
      link.rel = 'noopener noreferrer';
      link.innerHTML = GOOGLE_MARK + '<span>Review us on Google</span>';
      extra.append(note, link);
    }
    showMessage(result, 'Thank you.', extra);
    incentive.hidden = false;
    incentive.classList.add('is-visible');
    if (!incentive.querySelector('.incentive-glass')) {
      const glass = document.createElement('div');
      glass.innerHTML = COCKTAIL_GLASS;
      incentive.insertBefore(glass.firstElementChild, incentiveTitle);
      // The attribution belongs beside the photograph, not at the foot of the form.
      const credit = document.createElement('p');
      credit.className = 'photo-credit';
      credit.textContent = 'Glass photo: Bruce The Deus, CC BY-SA 4.0, Wikimedia Commons.';
      incentive.insertBefore(credit, incentiveTitle);
    }
    incentiveForm.elements.name.value = form.elements.name.value.trim();
    incentiveForm.elements.birthday.max = new Date().toISOString().slice(0, 10);
  } catch (error) {
    groups[groups.length - 1].querySelector('.field-error').textContent = error.message || 'Something went wrong. Try again.';
    submit.disabled = false;
  }
});

document.querySelector('#incentive-yes').onclick = () => {
  // Keep the question visible above the form so the guest knows what they are signing up for.
  incentiveChoices.hidden = true;
  incentiveForm.hidden = false;
  incentiveForm.elements.name.focus();
};
document.querySelector('#incentive-no').onclick = () => {
  incentiveChoices.hidden = true;
  incentiveQuestion.hidden = true;
  incentiveTitle.hidden = true;
  const note = document.createElement('p');
  note.textContent = 'No problem. Thank you again for the feedback.';
  incentiveResult.replaceChildren(note);
  incentiveResult.classList.add('is-visible');
};

const incentiveName = incentiveForm.elements.name;
const incentiveMobile = incentiveForm.elements.mobile;
const incentiveBirthday = incentiveForm.elements.birthday;
const normalizeMobile = (value) => {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  return digits;
};
for (const input of [incentiveName, incentiveMobile, incentiveBirthday]) {
  input.addEventListener('input', () => { fieldError(input).textContent = ''; });
}

incentiveForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  let missing = false;
  if (!incentiveName.value.trim()) { fieldError(incentiveName).textContent = 'Please enter your name.'; missing = true; }
  if (!/^[6-9]\d{9}$/.test(normalizeMobile(incentiveMobile.value))) { fieldError(incentiveMobile).textContent = 'Enter a valid 10-digit mobile number.'; missing = true; }
  if (!incentiveBirthday.value) { fieldError(incentiveBirthday).textContent = 'Please choose your birthday.'; missing = true; }
  if (missing) return;
  const submit = incentiveForm.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const response = await fetch('/api/feedback/incentive', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: feedbackId, name: incentiveName.value, mobile: incentiveMobile.value, birthday: incentiveBirthday.value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    incentiveForm.hidden = true;
    incentiveQuestion.hidden = true;
    incentiveTitle.hidden = true;
    const note = document.createElement('p');
    note.textContent = 'Thank you. We will send your discount and complimentary drink details on WhatsApp before your next visit.';
    incentiveResult.replaceChildren(note);
    incentiveResult.classList.add('is-visible');
  } catch (error) {
    fieldError(incentiveMobile).textContent = error.message || 'Something went wrong. Try again.';
    submit.disabled = false;
  }
});
