const form = document.querySelector('#feedback-form');
const result = document.querySelector('#feedback-result');
const params = new URLSearchParams(location.search);
const venue = params.get('venue') || '';
const source = params.get('source') === 'qr' ? 'qr' : 'web';
const requestId = crypto.randomUUID();

document.body.dataset.venue = venue;
fetch(`/api/feedback-config?venue=${encodeURIComponent(venue)}`).then((r) => r.ok ? r.json() : null).then((config) => {
  if (!config) { form.hidden = true; result.classList.add('is-visible'); result.innerHTML = '<h2>Link not found.</h2>'; return; }
  document.querySelector('#venue-name').textContent = config.name;
  document.title = `Feedback · ${config.name}`;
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
const mobileInput = form.elements.mobile;
const fieldError = (input) => input.closest('.field').querySelector('.field-error');
const normalizeMobile = (value) => {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  return digits;
};
for (const input of [nameInput, mobileInput]) {
  input.addEventListener('input', () => { fieldError(input).textContent = ''; });
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  let missing = false;
  for (const group of groups) {
    if (!group.querySelector('input[type="hidden"]').value) { group.querySelector('.field-error').textContent = 'Please choose a rating.'; missing = true; }
  }
  if (!nameInput.value.trim()) { fieldError(nameInput).textContent = 'Please enter your name.'; missing = true; }
  if (!/^[6-9]\d{9}$/.test(normalizeMobile(mobileInput.value))) { fieldError(mobileInput).textContent = 'Enter a valid 10-digit mobile number.'; missing = true; }
  if (missing) return;
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const response = await fetch('/api/feedback', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ venue, source, request_id: requestId, food_rating: form.elements.food_rating.value, service_rating: form.elements.service_rating.value,
        comment: form.elements.comment.value, name: form.elements.name.value, mobile: form.elements.mobile.value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    form.hidden = true;
    result.classList.add('is-visible');
    result.replaceChildren();
    const heading = document.createElement('h2');
    heading.textContent = 'Thank you.';
    result.append(heading);
    // The server only returns a review link for high ratings.
    if (data.askGoogleReview) {
      const note = document.createElement('p');
      note.textContent = 'If you enjoyed your visit, we would be grateful if you shared a Google review.';
      const link = document.createElement('a');
      link.className = 'result-action';
      link.href = data.googleReviewUrl;
      link.rel = 'noopener noreferrer';
      link.textContent = 'Review us on Google';
      result.append(note, link);
    }
  } catch (error) {
    groups[groups.length - 1].querySelector('.field-error').textContent = error.message || 'Something went wrong. Try again.';
    submit.disabled = false;
  }
});
