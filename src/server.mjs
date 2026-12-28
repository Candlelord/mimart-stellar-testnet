// Mimart on Stellar testnet: shops, checkout and the seller's page in one
// Node process with one SQLite file. Nothing needs setting up first: the
// service makes and funds its own testnet account.
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { createRobin } from './robin.mjs';
import { createShops, naira } from './shops.mjs';
import { Problem } from './stellar/network.mjs';
import { createStellar, fail, readJSON, report, sendJSON } from './stellar/service.mjs';
import * as views from './views.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TYPES = { '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.js': 'text/javascript; charset=utf-8' };
const MAX_UPLOAD = 1_100_000;
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
  // The passkey code asks Stellar's RPC itself; everything else is this server.
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; connect-src 'self' https://soroban-testnet.stellar.org; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
};

export function createMimart({ database, anthropicKey, robinModel, secureCookies = false, stellar = createStellar({ database }), robin = createRobin({ key: anthropicKey, model: robinModel || undefined }) }) {
  const shops = createShops(stellar.db);
  shops.seed();

  const show = (res, body, status = 200) => res.writeHead(status, PAGE_HEADERS).end(body);
  const keyFor = (req, slug) => new Map((req.headers.cookie ?? '').split(/;\s*/).map(c => c.split('='))).get(`shop_${slug}`);
  const mine = (req, shop) => shops.owns(shop, keyFor(req, shop.slug));
  const seller = (req, shop) => {
    if (!mine(req, shop)) throw new Problem('Only the shop’s seller can do that.', 403, 'not_yours');
  };
  // Opening the account again returns the same one, so a retry is safe.
  async function account(shop) {
    if (shop.address) return shop.address;
    const address = await stellar.openAccount(shop.slug);
    shops.setAddress(shop.slug, address);
    return address;
  }

  function asset(res, name) {
    const file = /^[\w-]+\.(css|svg|js)$/.test(name) && ['public', 'dist'].map(dir => path.join(root, dir, name)).find(existsSync);
    if (!file) throw new Problem('That page doesn’t exist.', 404, 'not_found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)], 'Cache-Control': name.startsWith('chunk-') ? 'public, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff' }).end(readFileSync(file));
  }

  async function look(req, res, pathname) {
    const [first = '', second, more] = pathname.slice(1).split('/');
    if (more !== undefined) throw new Problem('That page doesn’t exist.', 404, 'not_found');
    if (!first) return show(res, views.home());
    if (first === 'healthz') return sendJSON(res, 200, { ok: true });
    if (first === 'new') return show(res, views.create());
    if (first === 'assets') return asset(res, second ?? '');
    if (first === 'photo') {
      const found = shops.productPhoto(second ?? '');
      if (!found) throw new Problem('That photo doesn’t exist.', 404, 'not_found');
      return res.writeHead(200, { 'Content-Type': found.photo_type, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }).end(found.photo);
    }
    if (first === 'pay') {
      const order = shops.getOrder(second ?? '');
      if (!order) throw new Problem('We can’t find that order.', 404, 'not_found');
      const shop = shops.get(order.shop);
      const paid = await stellar.checkout(order.id).catch(error => { report(error); return null; });
      return show(res, paid?.status === 'paid' ? views.receipt(shop, order, paid) : views.pay(shop, order));
    }
    const shop = shops.get(first);
    const products = shops.products(shop.slug);
    if (!second) return show(res, views.storefront(shop, products));
    if (second === 'manage') {
      if (shop.key) seller(req, shop);
      return show(res, views.manage(shop, { products, orders: shops.orders(shop.slug).map(o => shop.key ? o : { ...o, buyer: 'A visitor' }), totals: shops.totals(shop.slug), robin: robin.on, mine: !!shop.key }));
    }
    const product = products.find(p => p.id === second);
    if (!product) throw new Problem('That product is no longer for sale.', 404, 'not_found');
    return show(res, views.productPage(shop, product));
  }

  async function change(req, res, pathname) {
    // SameSite cookies stop other sites acting as the seller; so does this.
    if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') throw new Problem('That request came from another site.', 403, 'cross_site');
    if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new Problem('That request isn’t valid.', 415);
    const body = await readJSON(req, MAX_UPLOAD);
    if (pathname === '/new') {
      const { slug, key } = shops.open({ name: body.shop });
      try {
        shops.addProduct(slug, body);
        await account(shops.get(slug));
      } catch (error) {
        shops.close(slug); // nothing half open: the seller tries again
        throw error;
      }
      res.setHeader('Set-Cookie', `shop_${slug}=${key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secureCookies ? '; Secure' : ''}`);
      return sendJSON(res, 200, { go: `/${slug}/manage` });
    }
    const [slug, action, more] = pathname.slice(1).split('/');
    const shop = shops.get(slug);
    if (more === undefined && action === 'order') {
      const recipient = await account(shop);
      const order = shops.order(shop.slug, body);
      stellar.openCheckout({ id: order.id, recipient, kobo: order.kobo });
      return sendJSON(res, 200, { go: `/pay/${order.id}` });
    }
    if (more === undefined && action === 'robin') {
      if (shop.key) seller(req, shop);
      const snapshot = { name: shop.name, products: shops.products(shop.slug).map(p => ({ name: p.name, price: naira(p.kobo) })), totals: { ...shops.totals(shop.slug), kobo: undefined, paid_naira: naira(shops.totals(shop.slug).kobo) },
        latest_orders: shops.orders(shop.slug).slice(0, 25).map(o => ({ product: o.name, price: naira(o.kobo), at: new Date(o.created).toISOString(), paid: !!o.tx, method: o.method })) };
      return sendJSON(res, 200, { answer: await robin.ask(body.question, snapshot) });
    }
    if (more === undefined && (action === 'products' || action === 'remove')) {
      seller(req, shop);
      if (action === 'products') shops.addProduct(shop.slug, body);
      else shops.removeProduct(shop.slug, body.product);
      return sendJSON(res, 200, { go: `/${shop.slug}/manage` });
    }
    throw new Problem('That page doesn’t exist.', 404, 'not_found');
  }

  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://mimart');
    if (await stellar.handle(req, res, pathname)) return;
    try {
      if (req.method === 'GET' || req.method === 'HEAD') return await look(req, res, pathname);
      if (req.method === 'POST') return await change(req, res, pathname);
      throw new Problem('That request isn’t valid.', 405);
    } catch (error) {
      if (req.method === 'POST') return fail(res, error);
      if (!(error instanceof Problem)) report(error);
      return show(res, views.problem(error instanceof Problem ? error.message : 'Something went wrong. Try again in a moment.'), error instanceof Problem ? error.status : 500);
    }
  });
  server.requestTimeout = 60_000;
  return { server, stellar, shops };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server, stellar } = createMimart({
    database: process.env.MIMART_DATABASE || 'mimart.sqlite', anthropicKey: process.env.ANTHROPIC_API_KEY, robinModel: process.env.ROBIN_MODEL,
    secureCookies: process.env.SECURE_COOKIES === 'true',
  });
  server.listen(Number(process.env.PORT || 3420), process.env.HOST || '127.0.0.1', () => {
    console.log(`Mimart is on http://localhost:${server.address().port} (Stellar testnet, fees paid by ${stellar.sponsor.address})`);
    stellar.start();
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { server.close(() => { stellar.stop(); process.exit(0); }); server.closeAllConnections(); });
}
