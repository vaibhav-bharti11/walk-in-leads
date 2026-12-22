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
      link.textContent = 'Review us on Google';
      extra.append(note, link);
    }
    showMessage(result, 'Thank you.', extra);
    incentive.hidden = false;
    incentive.classList.add('is-visible');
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
