// The whole service in one object: shops' accounts, checkouts, the public
// endpoints a pay page calls, and the background work.
import { createCheckouts } from './checkouts.mjs';
import { ACCOUNT_WASM, PASSKEY_VERIFIER, PASSPHRASE, Problem, RPC, sleep, USDC_CONTRACT } from './network.mjs';
import { createShops } from './shops.mjs';
import { createSponsor } from './sponsor.mjs';
import { openStore } from './store.mjs';

const MAX_BODY = 64 * 1024;

export async function readJSON(req, limit = MAX_BODY) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw new Problem('That request is too big.', 413);
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new Problem('That request isn’t valid.');
  }
}

export function sendJSON(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

/** Logs what went wrong without the request, which can hold a signed payment. */
export function report(error) {
  console.error(JSON.stringify({ at: new Date().toISOString(), error: error?.message, cause: String(error?.cause?.message ?? error?.cause ?? '').slice(0, 400) || undefined }));
}

export function fail(res, error) {
  if (!(error instanceof Problem) || error.cause) report(error);
  const known = error instanceof Problem;
  sendJSON(res, known ? error.status : 503, { error: {
    code: known ? error.code : 'stellar_busy',
    message: known ? error.message : 'Stellar testnet isn’t answering right now. Try again in a moment.',
  } });
}

/** At most `limit` tries per caller in ten minutes. */
function limiter(limit) {
  const seen = new Map();
  return who => {
    const now = Date.now();
    if (seen.size > 5000) for (const [k, v] of seen) if (v.until < now) seen.delete(k);
    const row = seen.get(who);
    if (!row || row.until < now) seen.set(who, { count: 1, until: now + 600_000 });
    else if (++row.count > limit) throw new Problem('Too many tries. Please wait a moment and try again.', 429, 'too_many_requests');
  };
}

/** The caller's address: the last one our own proxy added, or the socket's. */
const caller = req => req.headers['x-forwarded-for']?.split(',').pop().trim() || req.socket.remoteAddress;

export function createStellar({ database }) {
  const db = openStore(database);
  const sponsor = createSponsor(db);
  const shops = createShops(db, sponsor);
  const checkouts = createCheckouts(db, sponsor);
  const looks = limiter(600), sends = limiter(60);
  let running = false;

  const get = {
    '': id => checkouts.check(id),
    '/sepolia': id => checkouts.bridge(id),
  };
  const post = {
    '/test-wallet': id => checkouts.testWallet(id),
    '/prepare': async (id, body) => ({ xdr: await checkouts.prepare(id, body.address) }),
    '/submit': (id, body) => checkouts.submit(id, body.xdr),
    // smart-account-kit's relayer answer.
    '/passkey': async (id, body) => ({ success: true, hash: await checkouts.relay(id, body) }),
    '/fund': async (id, body) => { await checkouts.fund(id, body.wallet); return { ok: true }; },
    '/sepolia': (id, body) => checkouts.burned(id, body.tx),
  };

  /** Answers /stellar/config and /stellar/checkouts/{id}...; false for any other path. */
  async function handle(req, res, path) {
    if (!path.startsWith('/stellar/')) return false;
    try {
      if (path === '/stellar/config' && req.method === 'GET') {
        sendJSON(res, 200, { rpc: RPC, passphrase: PASSPHRASE, account_wasm: ACCOUNT_WASM, verifier: PASSKEY_VERIFIER, usdc_contract: USDC_CONTRACT });
        return true;
      }
      const [, id, step = ''] = path.match(/^\/stellar\/checkouts\/([A-Za-z0-9_-]{8,28})(\/[a-z-]+)?$/) ?? [];
      const work = id && (req.method === 'GET' ? get : req.method === 'POST' ? post : {})[step];
      if (!work) throw new Problem('That page doesn’t exist.', 404, 'not_found');
      (req.method === 'GET' ? looks : sends)(caller(req));
      sendJSON(res, 200, await work(id, req.method === 'POST' ? await readJSON(req) : undefined));
    } catch (error) {
      fail(res, error);
    }
    return true;
  }

  async function every(ms, work) {
    while (running) {
      await work().catch(report);
      await sleep(ms);
    }
  }
  function start() {
    running = true;
    void every(60_000, () => sponsor.topUp());
    void every(5_000, () => checkouts.advanceBridges(report));
  }
  function stop() {
    running = false;
    db.close();
  }
  return { db, sponsor, openAccount: shops.open, openCheckout: checkouts.open, checkout: checkouts.check, handle, start, stop };
}
