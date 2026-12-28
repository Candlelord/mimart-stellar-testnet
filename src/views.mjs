// The pages, as plain HTML from the server. Everything a person typed goes
// through `html`, which escapes it.
import { RATE, usdcFor } from './stellar/money.mjs';
import { naira } from './shops.mjs';

class Safe extends String {}
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const put = value => value instanceof Safe ? value : Array.isArray(value) ? value.map(put).join('') : value === null || value === undefined || value === false ? '' : escape(value);
export const html = (parts, ...values) => new Safe(String.raw({ raw: parts }, ...values.map(put)));

const EXPLORER = 'https://stellar.expert/explorer/testnet';
const METHODS = { stellar: 'Stellar wallet', passkey: 'Passkey', cctp: 'Ethereum, by CCTP' };
const day = ms => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });
const script = name => html`<script type="module" src="/assets/${name}.js"></script>`;

export function page(title, body, { head = html`<a class="brand" href="/">Mimart</a>`, script: name } = {}) {
  return String(html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><link rel="stylesheet" href="/assets/style.css"><link rel="icon" href="/assets/icon.svg"></head>
<body><header class="top">${head}<span class="tag">Stellar testnet</span></header><main>${body}</main>${name ? script(name) : ''}</body></html>`);
}

export const picture = (p, alt = '') => p.has_photo ? html`<img src="/photo/${p.id}" alt="${alt}" loading="lazy">`
  : p.sample ? html`<img src="/assets/${p.sample}.svg" alt="${alt}">` : html`<span class="blank" aria-hidden="true">${p.name[0]}</span>`;

export const home = () => page('Mimart on Stellar', html`
  <section class="hero"><h1>Sell in naira. Get paid in USDC on Stellar.</h1>
  <p>A small shop opens in a minute. Each one gets its own Stellar account, and buyers pay with a wallet, a fingerprint, or USDC from Ethereum.</p>
  <div class="row"><a class="button" href="/new">Open a shop</a><a class="button quiet" href="/demo">Try the demo shop</a></div></section>
  <ul class="facts"><li><b>No keys to keep</b>The shop’s account, its USDC trustline and every network fee are looked after.</li>
  <li><b>Checked on the ledger</b>A sale counts when the exact USDC reaches the shop’s account, and never twice.</li>
  <li><b>Test money only</b>Everything here is on test networks and has no value.</li></ul>`);

const productFields = html`<label>Product name<input name="name" required minlength="2" maxlength="60" placeholder="Adire tote bag"></label>
  <label>Price in naira<input name="price" required inputmode="decimal" placeholder="7,500"></label>
  <label>Photo<input name="photo" type="file" accept="image/*"></label><img class="preview" alt="The photo you picked" hidden>`;

export const create = () => page('Open a shop', html`<h1>Open a shop</h1><p class="soft">It takes a few seconds. We open its Stellar account and pay the fees.</p>
  <form data-post="/new"><label>Shop name<input name="shop" required minlength="2" maxlength="40" placeholder="Zuri Fabrics"></label>${productFields}
  <button>Open my shop</button><p class="status" role="status"></p></form>`, { script: 'seller' });

const shopHead = shop => html`<a class="brand" href="/${shop.slug}">${shop.name}</a>`;

export const storefront = (shop, products) => page(shop.name, html`<h1 class="hidden">${shop.name}</h1>
  ${products.length ? html`<ul class="grid">${products.map(p => html`<li><a href="/${shop.slug}/${p.id}">${picture(p)}<b>${p.name}</b><span>${naira(p.kobo)}</span></a></li>`)}</ul>`
    : html`<p class="soft">Nothing for sale yet.</p>`}
  <p class="foot"><a href="/${shop.slug}/manage">For the seller</a></p>`, { head: shopHead(shop) });

export const productPage = (shop, p) => page(`${p.name} · ${shop.name}`, html`<div class="product">${picture(p, p.name)}<div><h1>${p.name}</h1><p class="amount">${naira(p.kobo)}</p>
  <p class="soft">${usdcFor(p.kobo).replace(/(\.\d\d)0+$/, '$1')} test USDC, at ${RATE}.</p>
  <form data-post="/${shop.slug}/order"><input type="hidden" name="product" value="${p.id}"><label>Your name<input name="buyer" required minlength="2" maxlength="60" autocomplete="name"></label>
  <button>Buy</button><p class="status" role="status"></p></form></div></div>`, { head: shopHead(shop), script: 'seller' });

export const pay = (shop, order) => page(`Pay ${shop.name}`, html`<h1 class="label">Pay ${shop.name}</h1><p class="amount">${naira(order.kobo)}</p><p><b>${order.name}</b></p>
  <div id="pay" data-id="${order.id}" data-back="/${shop.slug}"><p class="soft" role="status">Getting your payment ready.</p></div>`, { head: shopHead(shop), script: 'checkout' });

export function receipt(shop, order, paid) {
  const row = (label, value) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`;
  return page(`Receipt · ${shop.name}`, html`<h1>Paid. Thank you, ${order.buyer.split(' ')[0]}</h1><p class="amount">${naira(order.kobo)}</p>
  <dl>${row('For', order.name)}${row('Paid', `${paid.usdc} test USDC`)}${row('With', METHODS[paid.method])}${row('When', day(Date.parse(paid.paid_at)))}${row('Order', order.id)}
  ${row('Transaction', html`<a href="${EXPLORER}/tx/${paid.tx}" target="_blank" rel="noopener">See it on Stellar</a>`)}</dl>
  <a class="button quiet" href="/${shop.slug}">Back to the shop</a>`, { head: shopHead(shop) });
}

export function manage(shop, { products, orders, totals, robin, mine }) {
  return page(`Manage ${shop.name}`, html`<h1>${shop.name}</h1>
  <p class="label">Paid so far</p><p class="amount">${naira(totals.kobo)}</p><p class="soft">${totals.paid} of ${totals.orders} orders paid.</p>
  ${mine ? null : html`<p class="note">This is the demo shop, so you can look around but not change it. <a href="/new">Open your own</a> to add products.</p>`}
  <section><h2>Orders</h2>${orders.length ? html`<ul class="list">${orders.map(o => html`<li><div><b>${o.name}</b><span>${o.buyer}, ${day(o.created)}</span></div>
    <div class="right"><b>${naira(o.kobo)}</b>${o.tx ? html`<a href="${EXPLORER}/tx/${o.tx}" target="_blank" rel="noopener">${METHODS[o.method]}</a>` : html`<span>Not paid</span>`}</div></li>`)}</ul>`
    : html`<p class="soft">Orders show here. Share your shop to get the first one.</p>`}</section>
  <section><h2>Ask Robin</h2>${robin ? html`<form id="robin" data-ask="/${shop.slug}/robin"><label>What do you want to know?<textarea name="question" rows="2" maxlength="600" required placeholder="What sold best, and what should I do next?"></textarea></label>
    <button class="quiet">Ask Robin</button><p class="status answer" role="status"></p></form>` : html`<p class="soft">Robin answers questions about your shop. It is off here: the server has no ANTHROPIC_API_KEY.</p>`}</section>
  <section><h2>Products</h2><ul class="list">${products.map(p => html`<li>${picture(p)}<div><b>${p.name}</b><span>${naira(p.kobo)}</span></div>
    ${mine ? html`<form data-post="/${shop.slug}/remove"><input type="hidden" name="product" value="${p.id}"><button class="small" aria-label="Remove ${p.name}">Remove</button><p class="status" role="status"></p></form>` : null}</li>`)}</ul>
  ${mine ? html`<details><summary>Add a product</summary><form data-post="/${shop.slug}/products">${productFields}<button class="quiet">Add it</button><p class="status" role="status"></p></form></details>` : null}</section>
  <section><h2>Stellar account</h2>${shop.address ? html`<p class="address">${shop.address}</p><p><a href="${EXPLORER}/account/${shop.address}" target="_blank" rel="noopener">See it on Stellar</a></p>`
    : html`<p class="soft">It opens with the first order.</p>`}</section>
  <a class="button" href="/${shop.slug}">See the shop</a>`, { script: 'seller', head: shopHead(shop) });
}

export const problem = message => page('Mimart', html`<h1>${message}</h1><a class="button quiet" href="/">Go to the start</a>`);
