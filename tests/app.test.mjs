import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';

import { createRobin, readQuestion } from '../src/robin.mjs';
import { createMimart } from '../src/server.mjs';
import { kobo, naira } from '../src/shops.mjs';
import { createStellar } from '../src/stellar/service.mjs';

// The real app and database, with only the Stellar account opening replaced.
const address = Keypair.random().publicKey();
const stellar = createStellar({ database: ':memory:' });
stellar.openAccount = async () => address;
let asked;
const robin = { on: true, ask: async (question, shop) => { asked = { question, shop }; return 'You sold one bag.'; } };
const { server } = createMimart({ stellar, robin });
let base;
before(() => new Promise(resolve => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); })));
after(() => server.close());

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const text = async (path, headers) => (await fetch(base + path, { headers })).text();

test('prices are whole kobo', () => {
  assert.equal(kobo('7,500'), '750000');
  assert.equal(kobo('₦3000.5'), '300050');
  for (const bad of ['', '0', '-5', '1.234', 'abc', '900000.01']) assert.throws(() => kobo(bad));
  assert.equal(naira('750000'), '₦7,500');
  assert.equal(naira('300050'), '₦3,000.50');
  assert.equal(naira('5'), '₦0.05');
});

test('a seller opens a shop with a photo, and a buyer orders from it', async () => {
  const opened = await post('/new', { shop: 'Ada <b>Glow</b>', name: 'Shea butter', price: '4,500', photo: PIXEL });
  assert.equal(opened.status, 200);
  const [cookie, ...flags] = opened.headers.get('set-cookie').split('; ');
  assert.ok(flags.includes('HttpOnly') && flags.includes('SameSite=Lax'));
  const { go } = await opened.json();
  const shop = go.replace('/manage', '');

  const page = await text(shop);
  assert.ok(page.includes('Ada &lt;b&gt;Glow') && !page.includes('<b>Glow'));
  const photo = await fetch(base + /\/photo\/\w+/.exec(page)[0]);
  assert.equal(photo.headers.get('content-type'), 'image/png');

  const product = /prd_\w+/.exec(page)[0];
  const order = await (await post(`${shop}/order`, { product, buyer: 'Bola Ade' })).json();
  const checkout = stellar.db.prepare('SELECT usdc, recipient FROM checkouts WHERE id = ?').get(order.go.split('/')[2]);
  assert.deepEqual({ ...checkout }, { usdc: '3.000000', recipient: address });

  // Only the browser that opened the shop can manage it.
  assert.equal((await fetch(base + go)).status, 403);
  assert.equal((await post(`${shop}/products`, { name: 'Fake', price: '1' })).status, 403);
  assert.equal((await post(`${shop}/robin`, { question: 'Who bought?' })).status, 403);
  assert.ok((await text(go, { cookie })).includes('Bola Ade'));
  assert.equal((await post(`${shop}/products`, { name: 'Black soap', price: '1500' }, { cookie })).status, 200);
  assert.equal((await post(`${shop}/remove`, { product }, { cookie })).status, 200);
  assert.ok(!(await text(shop)).includes('Shea butter'));

  assert.equal((await (await post(`${shop}/robin`, { question: 'How are sales?' }, { cookie })).json()).answer, 'You sold one bag.');
  assert.equal(asked.shop.totals.orders, 1);
  assert.ok(!JSON.stringify(asked).includes('Bola'));
});

test('requests from other sites and bad photos are refused', async () => {
  assert.equal((await post('/new', { shop: 'Evil', name: 'Thing', price: '1' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post('/new', { shop: 'Odd', name: 'Thing', price: '1', photo: 'data:image/svg+xml;base64,PHN2Zz4=' })).status, 400);
  assert.equal((await fetch(base + '/odd')).status, 404);
  assert.equal((await post('/demo/products', { name: 'Mine', price: '1' })).status, 403);
});

test('Robin sends the shop as data and answers in words', async () => {
  let sent;
  const answer = await createRobin({ key: 'test', request: async (url, options) => {
    sent = { url, body: JSON.parse(options.body) };
    return Response.json({ content: [{ type: 'text', text: 'Three orders, two paid.' }] });
  } }).ask('  How many orders? ', { name: 'Ada' });
  assert.equal(answer, 'Three orders, two paid.');
  assert.deepEqual(JSON.parse(sent.body.messages[0].content), { shop: { name: 'Ada' }, question: 'How many orders?' });
  assert.throws(() => readQuestion('x'.repeat(601)));
  await assert.rejects(createRobin({}).ask('Hi', {}), { code: 'robin_off' });
  await assert.rejects(createRobin({ key: 'test', request: async () => new Response('', { status: 500 }) }).ask('Hi', {}), { code: 'robin_busy' });
});
