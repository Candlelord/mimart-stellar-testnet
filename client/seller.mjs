// Forms: sends them as JSON, says what is happening, and shrinks photos first.
const MAX_SIDE = 900;

async function small(file) {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('This browser can’t read that photo. Try a JPG or PNG.'); });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  const paint = canvas.getContext('2d');
  paint.fillStyle = '#fff'; // a clear background would turn black in a JPG
  paint.fillRect(0, 0, canvas.width, canvas.height);
  paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82);
}

async function send(url, body) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('We couldn’t connect. Check your internet and try again.'); });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message ?? 'Something went wrong. Please try again.');
  return data;
}

for (const form of document.querySelectorAll('form[data-post], form[data-ask]')) {
  const status = form.querySelector('.status');
  const button = form.querySelector('button');
  const say = (text, bad = false) => { status.textContent = text; status.classList.toggle('bad', bad); };

  form.elements.photo?.addEventListener('change', async event => {
    const preview = form.querySelector('.preview');
    preview.hidden = true;
    say('');
    if (!event.target.files[0]) return;
    try {
      preview.src = await small(event.target.files[0]);
      preview.hidden = false;
    } catch (error) {
      event.target.value = '';
      say(error.message, true);
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    button.disabled = true;
    say(form.dataset.post === '/new' ? 'Opening your shop and its Stellar account. This takes about 10 seconds.' : 'One moment.');
    try {
      const body = Object.fromEntries([...new FormData(form)].filter(([, value]) => typeof value === 'string'));
      if (form.elements.photo?.files[0]) body.photo = await small(form.elements.photo.files[0]);
      const answer = await send(form.dataset.post ?? form.dataset.ask, body);
      if (answer.go) return location.assign(answer.go);
      say(answer.answer);
    } catch (error) {
      say(error.message, true);
    }
    button.disabled = false;
  });
}
