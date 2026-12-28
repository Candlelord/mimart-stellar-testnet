// A checkout: a naira price, the test USDC that pays it, and whether it was.
import { StrKey } from '@stellar/stellar-sdk';

import { burnPlan, mintFor, quoteBurn } from './cctp.mjs';
import { RATE, usdcFor } from './money.mjs';
import { Problem, soroban, USDC } from './network.mjs';
import { deployment, isDeployment, payment, read, walletOf } from './passkey.mjs';
import * as payments from './payments.mjs';
import { settled } from './sponsor.mjs';

const EXPLORER = 'https://stellar.expert/explorer/testnet/tx/';
const DAY = 24 * 60 * 60 * 1000;
// The test wallets can pay at most this much: about what Friendbot's XLM buys.
export const MAX_TEST_USDC = 600;
const WALLETS_A_DAY = 200;

export function createCheckouts(db, sponsor) {
  const get = id => {
    const checkout = db.prepare('SELECT * FROM checkouts WHERE id = ?').get(id);
    if (!checkout) throw new Problem('We can’t find that payment.', 404, 'checkout_not_found');
    return checkout;
  };
  const unpaid = id => {
    const checkout = get(id);
    if (checkout.tx) throw new Problem('This is already paid.', 409, 'checkout_paid');
    return checkout;
  };
  const settle = (id, { tx, method, payer, at }) =>
    // One transaction pays one checkout: a hash used before changes nothing.
    db.prepare(`UPDATE OR IGNORE checkouts SET tx = ?, method = ?, payer = ?, paid_at = ? WHERE id = ? AND tx IS NULL`)
      .run(tx, method, payer ?? '', at ?? new Date().toISOString(), id);

  function open({ id, recipient, kobo }) {
    if (!/^[A-Za-z0-9_-]{8,28}$/.test(id ?? '') || !StrKey.isValidEd25519PublicKey(recipient ?? '') || !/^[1-9]\d{0,12}$/.test(String(kobo))) {
      throw new Problem('That checkout isn’t valid.');
    }
    db.prepare('INSERT OR IGNORE INTO checkouts (id, recipient, kobo, usdc, created) VALUES (?, ?, ?, ?, ?)').run(id, recipient, String(kobo), usdcFor(kobo), Date.now());
    return view(get(id));
  }

  /** What the pay page may know. */
  function view(c) {
    const burn = db.prepare('SELECT burn_tx, mint_tx, problem FROM burns WHERE checkout = ?').get(c.id);
    return {
      id: c.id, status: c.tx ? 'paid' : 'pending', usdc: c.usdc, rate: RATE, recipient: c.recipient, memo: c.id, issuer: USDC.issuer,
      test_wallets: Number(c.usdc) <= MAX_TEST_USDC,
      ...(c.tx && { tx: c.tx, explorer: EXPLORER + c.tx, method: c.method, payer: c.payer, paid_at: c.paid_at }),
      ...(burn?.burn_tx && !c.tx && { bridging: { burn_tx: burn.burn_tx, step: burn.mint_tx ? 'minting' : 'attesting', problem: burn.problem } }),
    };
  }

  // Two askers at once share one look at the network.
  const looking = new Map();
  /** Looks on the network for the payment, then says how the checkout stands. */
  function check(id) {
    if (!looking.has(id)) looking.set(id, look(id).finally(() => looking.delete(id)));
    return looking.get(id);
  }
  async function look(id) {
    const c = get(id);
    if (c.tx) return view(c);
    if (c.sent_tx) {
      const result = await soroban.getTransaction(c.sent_tx);
      if (result.status === 'SUCCESS') settle(id, { tx: c.sent_tx, method: c.sent_method, payer: c.sent_payer });
      if (result.status === 'FAILED') db.prepare('UPDATE checkouts SET sent_tx = NULL WHERE id = ? AND sent_tx = ?').run(id, c.sent_tx);
    }
    if (!get(id).tx) {
      const found = await payments.findPayment(c);
      if (found) settle(id, { ...found, method: 'stellar' });
    }
    return view(get(id));
  }

  const busy = new Set();
  /** One paying attempt at a time for a checkout, so a double tap pays once. */
  async function once(id, work) {
    if (busy.has(id)) throw new Problem('This payment is already being sent.', 409, 'stellar_busy');
    busy.add(id);
    try {
      return await work();
    } finally {
      busy.delete(id);
    }
  }
  const affordable = c => {
    if (Number(c.usdc) > MAX_TEST_USDC) throw new Problem(`Test wallets can pay up to ${MAX_TEST_USDC} test USDC. Use your own wallet for this one.`, 422, 'stellar_not_enough');
  };

  const testWallet = id => once(id, async () => {
    const c = unpaid(id);
    affordable(c);
    if ((await check(id)).status !== 'paid') await payments.payWithTestWallet(c);
    return check(id);
  });

  const prepare = (id, address) => payments.prepare(unpaid(id), address);
  const submit = (id, envelope) => once(id, async () => {
    await payments.submit(unpaid(id), envelope);
    return check(id);
  });

  /** Takes what a passkey signed (smart-account-kit's relayer request). */
  const relay = (id, body) => once(id, async () => {
    const c = unpaid(id);
    const request = read(body);
    if (isDeployment(request)) {
      const operation = deployment(request);
      if (db.prepare('SELECT count(*) AS n FROM passkey_wallets WHERE created > ?').get(Date.now() - DAY).n >= WALLETS_A_DAY) {
        throw new Problem('That’s all the passkey wallets we can open today.', 429, 'too_many_requests');
      }
      const { hash, result } = await sponsor.invoke(operation);
      if (result.status !== 'SUCCESS') throw new Problem('The passkey wallet didn’t open. Try again.', 503, 'stellar_busy');
      db.prepare('INSERT OR IGNORE INTO passkey_wallets VALUES (?, ?)').run(walletOf(result), Date.now());
      return hash;
    }
    const { from, operation } = payment(request, c);
    const { hash, result } = await sponsor.invoke(operation, sent =>
      db.prepare(`UPDATE checkouts SET sent_tx = ?, sent_method = 'passkey', sent_payer = ? WHERE id = ? AND tx IS NULL`).run(sent, from, id));
    if (result.status === 'SUCCESS') settle(id, { tx: hash, method: 'passkey', payer: from });
    return hash;
  });

  /** Gives a passkey wallet the test USDC for one checkout, once. */
  const fund = (id, wallet) => once(id, async () => {
    const c = unpaid(id);
    affordable(c);
    if (!db.prepare('SELECT 1 FROM passkey_wallets WHERE address = ?').get(wallet ?? '')) throw new Problem('That wallet wasn’t made here.', 422, 'stellar_wallet');
    const grant = db.prepare('SELECT tx FROM grants WHERE checkout = ? AND wallet = ?').get(id, wallet);
    if (grant) return;
    await sponsor.reserve(c.usdc);
    db.prepare('INSERT INTO grants (checkout, wallet) VALUES (?, ?)').run(id, wallet);
    try {
      db.prepare('UPDATE grants SET tx = ? WHERE checkout = ? AND wallet = ?').run(await sponsor.sendUSDC(wallet, c.usdc), id, wallet);
    } catch (error) {
      db.prepare('DELETE FROM grants WHERE checkout = ? AND wallet = ?').run(id, wallet);
      throw error;
    }
  });

  const quoteOf = row => ({ amount: BigInt(row.amount), maxFee: BigInt(row.max_fee) });
  /** What to burn on Sepolia. The quote is kept: the burn must match it exactly. */
  async function bridge(id) {
    const c = unpaid(id);
    let row = db.prepare('SELECT * FROM burns WHERE checkout = ?').get(id);
    if (!row) {
      const { amount, maxFee } = await quoteBurn(c);
      db.prepare('INSERT OR IGNORE INTO burns (checkout, amount, max_fee) VALUES (?, ?, ?)').run(id, String(amount), String(maxFee));
      row = db.prepare('SELECT * FROM burns WHERE checkout = ?').get(id);
    }
    return { ...burnPlan(c, quoteOf(row)), amount: row.amount, burn_tx: row.burn_tx };
  }
  function burned(id, burnTx) {
    unpaid(id);
    if (!/^0x[0-9a-f]{64}$/i.test(burnTx ?? '')) throw new Problem('That isn’t a Sepolia transaction.');
    if (!db.prepare('SELECT 1 FROM burns WHERE checkout = ?').get(id)) throw new Problem('Start the Sepolia payment again.');
    if (db.prepare('SELECT 1 FROM burns WHERE burn_tx = ? AND checkout <> ?').get(burnTx.toLowerCase(), id)) throw new Problem('That Sepolia payment was used already.', 409);
    db.prepare('UPDATE burns SET burn_tx = ?, problem = NULL WHERE checkout = ? AND mint_tx IS NULL').run(burnTx.toLowerCase(), id);
    return view(get(id));
  }

  /** Moves every Sepolia payment on a step: attested, then minted. */
  async function advanceBridges(report) {
    const rows = db.prepare(`SELECT b.* FROM burns b JOIN checkouts c ON c.id = b.checkout WHERE b.burn_tx IS NOT NULL AND b.problem IS NULL AND c.tx IS NULL AND c.created > ?`).all(Date.now() - 3 * DAY);
    for (const row of rows) {
      try {
        const c = get(row.checkout);
        if (row.mint_tx) {
          const result = await settled(row.mint_tx, 1);
          if (result.status === 'SUCCESS') settle(c.id, { tx: row.mint_tx, method: 'cctp', payer: row.burn_tx });
          // Failed, or never made it into a ledger: mint again with a new transaction.
          else if (result.status === 'FAILED' || Date.now() > row.retry_at) db.prepare('UPDATE burns SET mint_tx = NULL WHERE checkout = ?').run(c.id);
          continue;
        }
        const mint = await mintFor(c, quoteOf(row), row.burn_tx);
        if (mint?.mismatch) db.prepare('UPDATE burns SET problem = ? WHERE checkout = ?').run('That Sepolia payment is for something else.', c.id);
        if (!mint?.operation) continue;
        const { hash, result } = await sponsor.invoke(mint.operation, sent =>
          db.prepare('UPDATE burns SET mint_tx = ?, retry_at = ? WHERE checkout = ?').run(sent, Date.now() + 180_000, c.id));
        if (result.status === 'SUCCESS') settle(c.id, { tx: hash, method: 'cctp', payer: row.burn_tx });
      } catch (error) {
        report(error);
      }
    }
  }

  return { open, view: id => view(get(id)), check, testWallet, prepare, submit, relay, fund, bridge, burned, advanceBridges };
}
