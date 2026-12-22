import qrcode from '/vendor/qrcode.mjs';
const venue = new URLSearchParams(location.search).get('venue') || '';
const image = document.querySelector('#qr-image');
const label = document.querySelector('#qr-link');
let config = null;

function draw(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  image.src = qr.createDataURL(8, 4);
  label.textContent = text;
}

function render() {
  const mode = document.querySelector('input[name="mode"]:checked').value;
  if (mode === 'whatsapp' && config.whatsappNumber) draw(`https://wa.me/${config.whatsappNumber}?text=${encodeURIComponent(`FEEDBACK ${venue}`)}`);
  else draw(`${location.origin}/feedback?venue=${encodeURIComponent(venue)}&source=qr`);
}

const response = await fetch(`/api/feedback-config?venue=${encodeURIComponent(venue)}`);
if (!response.ok) { label.textContent = 'Restaurant not found.'; image.hidden = true; }
else {
  config = await response.json();
  document.body.dataset.venue = venue;
  document.querySelector('#venue-name').textContent = config.name;
  if (config.whatsappNumber) document.querySelector('#whatsapp-mode').hidden = false;
  document.querySelectorAll('input[name="mode"]').forEach((input) => input.addEventListener('change', render));
  const pageMode = document.querySelector('input[name="mode"][value="page"]').closest('label');
  pageMode.style.cursor = 'pointer';
  pageMode.setAttribute('role', 'link');
  pageMode.addEventListener('click', (event) => {
    event.preventDefault();
    location.href = `${location.origin}/feedback?venue=${encodeURIComponent(venue)}&source=qr`;
  });
  render();
}
