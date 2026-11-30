const form = document.querySelector('#feedback-form');
const result = document.querySelector('#feedback-result');
const ratingError = document.querySelector('#rating-error');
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

const buttons = [...document.querySelectorAll('#rating-options button')];
for (const button of buttons) {
  button.onclick = () => {
    form.elements.rating.value = button.dataset.value;
    ratingError.textContent = '';
    buttons.forEach((item) => item.classList.toggle('is-selected', item === button));
  };
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!form.elements.rating.value) { ratingError.textContent = 'Please choose a rating.'; return; }
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const response = await fetch('/api/feedback', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ venue, source, request_id: requestId, rating: form.elements.rating.value,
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
    ratingError.textContent = error.message || 'Something went wrong. Try again.';
    submit.disabled = false;
  }
});
