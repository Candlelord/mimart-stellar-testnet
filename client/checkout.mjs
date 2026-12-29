// The checkout: the ways to pay, one button, and what is happening now.
import { checkout } from './pay.mjs';

const box = document.querySelector('#pay');
const { id, back } = box.dataset;
const pay = checkout('', id);
const WAYS = [
  ['testWallet', 'Test wallet', 'Nothing to install. We make one and give it test money.'],
  ['passkey', 'Passkey', 'A wallet your fingerprint, face or screen lock opens.'],
  ['freighter', 'Freighter', 'The Stellar wallet for your browser, now called Varial.'],
  ['sepolia', 'USDC on Ethereum', 'From Sepolia, moved to Stellar by Circle’s CCTP.'],
  ['manual', 'Send it yourself', 'From any Stellar testnet wallet.'],
];
const make = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const short = usdc => usdc.replace(/(\.\d\d\d*?)0+$/, '$1');

function copyRow(label, value) {
  const button = make('button', { type: 'button', className: 'small', textContent: 'Copy', ariaLabel: `Copy ${label.toLowerCase()}` });
  button.onclick = async () => {
    await navigator.clipboard.writeText(value).then(() => { button.textContent = 'Copied'; }, () => { button.textContent = 'Select it'; });
    setTimeout(() => { button.textContent = 'Copy'; }, 2000);
  };
  return make('div', { className: 'copy' }, make('div', {}, make('span', { textContent: label }), make('b', { textContent: value })), button);
}

const status = make('p', { className: 'status', role: 'status' });
const done = now => { if (now.status === 'paid') location.reload(); return now.status === 'paid'; };
let working = false;

function draw(order) {
  const usdc = short(order.usdc);
  const manual = make('div', { hidden: true }, copyRow('Send to', order.recipient), copyRow('Memo (text)', order.memo), copyRow('Amount in USDC', usdc),
    make('p', { className: 'soft', textContent: 'Add the memo, or we can’t match your payment. This page updates when it arrives.' }));
  const button = make('button', { type: 'button', textContent: `Pay ${usdc} USDC` });
  const ways = make('fieldset', {}, make('legend', { textContent: 'How would you like to pay?' }));
  for (const [way, name, note] of WAYS) {
    if (!order.test_wallets && (way === 'testWallet' || way === 'passkey')) continue;
    const radio = make('input', { type: 'radio', name: 'way', value: way, checked: ways.children.length === 1 });
    radio.onchange = () => {
      manual.hidden = way !== 'manual';
      button.hidden = way === 'manual';
      status.textContent = '';
    };
    ways.append(make('label', { className: 'way' }, make('span', {}, make('b', { textContent: name }), make('small', { textContent: note })), radio));
  }
  const say = (text, bad = false) => { status.textContent = text; status.classList.toggle('bad', bad); };
  button.onclick = async () => {
    working = button.disabled = ways.disabled = true;
    say('Starting.');
    try {
      const now = await pay[ways.querySelector(':checked').value](say);
      if (done(now)) return say('Paid. Getting your receipt.');
      if (now.bridging) return crossing();
      say('');
    } catch (error) {
      console.error(error.cause ?? error);
      say(error.message, true);
    }
    working = button.disabled = ways.disabled = false;
  };
  box.replaceChildren(make('p', { className: 'soft', textContent: `${usdc} test USDC on Stellar testnet, at ${order.rate}. Test money has no value.` }),
    ways, manual, button, status, make('a', { className: 'button quiet', href: back, textContent: 'Back to the shop' }));
}
function crossing() {
  working = false;
  status.classList.remove('bad');
  status.textContent = 'Your USDC is crossing from Ethereum to Stellar. This usually takes under a minute, and this page updates when it lands.';
  box.replaceChildren(status);
}

// Follows the payment however it is made: here, or from another wallet.
let shown = '';
async function follow() {
  try {
    if (!shown) await pay.resume();
    const now = await pay.status();
    if (done(now)) return;
    const view = now.bridging && !now.bridging.problem ? 'crossing' : 'ways';
    if (view !== shown && !working) {
      if (view === 'crossing') crossing(); else draw(now);
      if (now.bridging?.problem) { status.textContent = now.bridging.problem; status.classList.add('bad'); }
      shown = view;
    }
  } catch (error) {
    if (!shown) box.replaceChildren(make('p', { className: 'status bad', role: 'alert', textContent: `${error.message} Trying again.` }));
  }
  setTimeout(follow, 4000);
}
follow();
