// Shops, their products and their orders.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { Problem } from './stellar/network.mjs';

export const MAX_PRODUCTS = 12;
const SHOPS_A_DAY = 200;
const MAX_KOBO = 90_000_000n; // 600 test USDC, the most the test wallet is given
const PHOTO_LIMIT = 700_000;
const TAKEN = new Set(['demo', 'new', 'stellar', 'pay', 'photo', 'healthz']);

const hash = key => createHash('sha256').update(String(key)).digest();
const id = prefix => prefix + randomBytes(9).toString('hex');

const text = (value, what, max) => {
  const clean = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (clean.length < 2 || clean.length > max) throw new Problem(`Enter ${what} of 2 to ${max} characters.`);
  return clean;
};

/** "3,000" or "3000.50" to kobo. */
export function kobo(typed) {
  const clean = String(typed ?? '').replace(/[₦,\s]/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(clean) || !/[1-9]/.test(clean)) throw new Problem('Enter a price in naira, like 3,000.');
  const [whole, part = ''] = clean.split('.');
  const amount = BigInt(whole + part.padEnd(2, '0'));
  if (amount > MAX_KOBO) throw new Problem('The highest price here is ₦900,000.');
  return String(amount);
}

export const naira = k => {
  const digits = String(k).padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ',');
  return `₦${whole}${digits.endsWith('00') ? '' : '.' + digits.slice(-2)}`;
};

/** A photo the browser made smaller and sent as a data URL. */
function photo(value) {
  if (!value) return null;
  const [, type, data] = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(value) ?? [];
  const bytes = data && Buffer.from(data, 'base64');
  if (!bytes || bytes.length > PHOTO_LIMIT) throw new Problem('That photo can’t be used. Try another one.');
  return { type, bytes };
}

export function createShops(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS shops (slug TEXT PRIMARY KEY, name TEXT NOT NULL, key BLOB, address TEXT, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, shop TEXT NOT NULL REFERENCES shops(slug), name TEXT NOT NULL, kobo TEXT NOT NULL,
      photo BLOB, photo_type TEXT, sample TEXT, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, shop TEXT NOT NULL REFERENCES shops(slug), product TEXT NOT NULL, name TEXT NOT NULL,
      kobo TEXT NOT NULL, buyer TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS orders_by_shop ON orders (shop, created);`);

  const find = slug => db.prepare('SELECT * FROM shops WHERE slug = ?').get(slug);
  const get = slug => {
    const shop = find(slug);
    if (!shop) throw new Problem('We can’t find that shop.', 404, 'not_found');
    return shop;
  };

  /** Opens a shop. The key is its seller's sign-in: only its hash is kept. */
  function open({ name }) {
    const clean = text(name, 'a shop name', 40);
    if (db.prepare('SELECT count(*) AS n FROM shops WHERE created > ?').get(Date.now() - 86_400_000).n >= SHOPS_A_DAY) throw new Problem('That’s all the shops we can open today. Try the demo shop.', 429);
    const base = clean.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'shop';
    let slug = base;
    while (TAKEN.has(slug) || find(slug)) slug = `${base}-${randomBytes(2).toString('hex')}`;
    const key = randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO shops (slug, name, key, created) VALUES (?, ?, ?, ?)').run(slug, clean, hash(key), Date.now());
    return { slug, key };
  }
  const owns = (shop, key) => !!shop.key && !!key && timingSafeEqual(Buffer.from(shop.key), hash(key));

  function addProduct(slug, { name, price, photo: image, sample }) {
    if (db.prepare('SELECT count(*) AS n FROM products WHERE shop = ?').get(slug).n >= MAX_PRODUCTS) throw new Problem(`A shop here can have ${MAX_PRODUCTS} products.`);
    const picture = photo(image);
    db.prepare('INSERT INTO products (id, shop, name, kobo, photo, photo_type, sample, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id('prd_'), slug, text(name, 'a product name', 60), kobo(price), picture?.bytes ?? null, picture?.type ?? null, sample ?? null, Date.now());
  }
  const removeProduct = (slug, product) => db.prepare('DELETE FROM products WHERE shop = ? AND id = ?').run(slug, String(product));
  const products = slug => db.prepare('SELECT id, name, kobo, sample, photo IS NOT NULL AS has_photo FROM products WHERE shop = ? ORDER BY created, rowid').all(slug);
  const productPhoto = product => db.prepare('SELECT photo, photo_type FROM products WHERE id = ? AND photo IS NOT NULL').get(product);

  /** An order's id is also its payment's memo on Stellar. */
  function order(slug, { product, buyer }) {
    const item = db.prepare('SELECT * FROM products WHERE shop = ? AND id = ?').get(slug, String(product ?? ''));
    if (!item) throw new Problem('That product is no longer for sale.', 404, 'not_found');
    const row = { id: id('ord_'), shop: slug, name: item.name, kobo: item.kobo };
    db.prepare('INSERT INTO orders (id, shop, product, name, kobo, buyer, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, slug, item.id, item.name, item.kobo, text(buyer, 'your name,', 60), Date.now());
    return row;
  }
  const getOrder = orderId => db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  /** The shop's orders with how each was paid, newest first. */
  const orders = slug => db.prepare(`SELECT o.*, c.usdc, c.tx, c.method, c.paid_at FROM orders o LEFT JOIN checkouts c ON c.id = o.id
    WHERE o.shop = ? ORDER BY o.created DESC LIMIT 50`).all(slug);
  const totals = slug => db.prepare(`SELECT count(*) AS orders, count(c.tx) AS paid, coalesce(sum(CASE WHEN c.tx IS NOT NULL THEN CAST(o.kobo AS INTEGER) END), 0) AS kobo
    FROM orders o LEFT JOIN checkouts c ON c.id = o.id WHERE o.shop = ?`).get(slug);

  /** Takes back a shop that couldn't finish opening. */
  function close(slug) {
    db.prepare('DELETE FROM products WHERE shop = ?').run(slug);
    db.prepare('DELETE FROM shops WHERE slug = ?').run(slug);
  }
  const setAddress = (slug, address) => db.prepare('UPDATE shops SET address = ? WHERE slug = ?').run(address, slug);

  /** A shop to try straight away. It has no key, so nobody can change it. */
  function seed() {
    if (find('demo')) return;
    db.prepare('INSERT INTO shops (slug, name, created) VALUES (?, ?, ?)').run('demo', 'Zuri Fabrics', Date.now());
    addProduct('demo', { name: 'Adire tote bag', price: '7,500', sample: 'tote' });
    addProduct('demo', { name: 'Ankara fabric, 6 yards', price: '18,000', sample: 'fabric' });
    addProduct('demo', { name: 'Beaded bracelet', price: '3,000', sample: 'beads' });
    addProduct('demo', { name: 'Aso-oke cap', price: '12,000', sample: 'cap' });
  }
  return { get, open, close, owns, addProduct, removeProduct, products, productPhoto, order, getOrder, orders, totals, setAddress, seed };
}
