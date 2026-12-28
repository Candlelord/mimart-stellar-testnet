// The account that pays testnet fees, opens shop accounts and holds the test
// USDC passkey wallets are given. It makes its own key the first time it runs
// and gets its test XLM from Friendbot, so there is nothing to set up.
import { BASE_FEE, Contract, Keypair, nativeToScVal, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

import { stroops } from './money.mjs';
import { FRIENDBOT, getJSON, horizon, PASSPHRASE, Problem, sleep, soroban, USDC, USDC_CONTRACT, XLM } from './network.mjs';

const LOW_XLM = 7_000; // enough to buy the most a test payment can need
const LOW_USDC = 100;
const BUY_USDC = 200;
const MAX_FEE = 50_000_000n; // 5 test XLM

export async function friendbot(address) {
  const response = await fetch(`${FRIENDBOT}?addr=${address}`, { signal: AbortSignal.timeout(30_000), redirect: 'error' });
  if (response.ok) return;
  // Already funded is fine; anything else means the account isn't there.
  if (!(await balances(address))) throw new Problem('The Stellar testnet faucet is busy. Try again in a moment.', 503, 'stellar_busy');
}

/** An account's test XLM and USDC, or null when it doesn't exist. */
export async function balances(address) {
  const account = await getJSON(`https://horizon-testnet.stellar.org/accounts/${address}`);
  if (!account) return null;
  const usdc = account.balances.find(b => b.asset_code === USDC.code && b.asset_issuer === USDC.issuer);
  return { xlm: Number(account.balances.find(b => b.asset_type === 'native').balance), usdc: usdc ? Number(usdc.balance) : null };
}

/** The most XLM worth offering for amount of USDC on the testnet exchange. */
export async function priceInXLM(amount) {
  const { records } = await horizon.strictReceivePaths([XLM], USDC, amount).call();
  const best = records.filter(r => r.source_asset_type === 'native').map(r => Number(r.source_amount)).sort((a, b) => a - b)[0];
  if (!best) throw new Problem('There isn’t enough test USDC on the Stellar testnet exchange right now.', 503, 'stellar_busy');
  return (best * 1.1).toFixed(7);
}

export function buildTransaction(account, operations, { memo, seconds = 120 } = {}) {
  const builder = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: PASSPHRASE });
  for (const operation of operations) builder.addOperation(operation);
  if (memo) builder.addMemo(memo);
  return builder.setTimeout(seconds).build();
}

export const hashOf = tx => Buffer.from(tx.hash()).toString('hex');

/** Waits for a Soroban transaction: SUCCESS, FAILED, or NOT_FOUND if time ran out. */
export async function settled(hash, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const result = await soroban.getTransaction(hash);
    if (result.status !== 'NOT_FOUND') return result;
    await sleep(1500);
  }
  return { status: 'NOT_FOUND' };
}

export function createSponsor(db) {
  let secret = db.prepare("SELECT value FROM settings WHERE key = 'sponsor'").get()?.value;
  if (!secret) {
    secret = Keypair.random().secret();
    db.prepare("INSERT INTO settings VALUES ('sponsor', ?)").run(secret);
  }
  const key = Keypair.fromSecret(secret);

  // Every transaction takes the account's next sequence number, so they go
  // out one at a time.
  let queue = Promise.resolve();
  const inTurn = work => {
    const run = queue.then(work);
    queue = run.catch(() => undefined);
    return run;
  };

  const submit = async (operations, options) => {
    const tx = buildTransaction(await horizon.loadAccount(key.publicKey()), operations, options);
    tx.sign(key);
    return horizon.submitTransaction(tx);
  };

  /** Signs and sends one contract call, paying its fee. beforeSend gets the hash first. */
  const invoke = (operation, beforeSend) => inTurn(async () => {
    const draft = buildTransaction(await soroban.getAccount(key.publicKey()), [operation]);
    let tx;
    try {
      tx = await soroban.prepareTransaction(draft);
    } catch (error) {
      throw new Problem('Stellar refused this payment. Start again.', 422, 'stellar_refused', { cause: error });
    }
    if (BigInt(tx.fee) > MAX_FEE) throw new Problem('This costs more than the testnet fee limit.', 422, 'stellar_refused');
    tx.sign(key);
    const hash = hashOf(tx);
    beforeSend?.(hash, tx.toXdr());
    const sent = await soroban.sendTransaction(tx);
    if (!['PENDING', 'DUPLICATE'].includes(sent.status)) throw new Problem('Stellar didn’t take this payment. Try again.', 503, 'stellar_busy');
    // The next one needs this one's sequence number to be used up.
    return { hash, result: await settled(hash) };
  });

  /** Keeps enough test XLM, and at least `need` test USDC, in the account. */
  const topUp = (need = 0) => inTurn(async () => {
    const address = key.publicKey();
    let has = await balances(address);
    if (!has) {
      await friendbot(address);
      has = await balances(address);
    }
    if (!has) throw new Error('Friendbot did not open the sponsor account.');
    if (has.xlm < LOW_XLM) {
      // Friendbot funds an account once, so a new one passes its XLM on.
      const giver = Keypair.random();
      await friendbot(giver.publicKey());
      const tx = buildTransaction(await horizon.loadAccount(giver.publicKey()), [Operation.accountMerge({ destination: address })]);
      tx.sign(giver);
      await horizon.submitTransaction(tx);
    }
    if (has.usdc === null) await submit([Operation.changeTrust({ asset: USDC })]);
    if ((has.usdc ?? 0) < Math.max(LOW_USDC, need)) {
      const buy = Math.max(BUY_USDC, Math.ceil(need)).toFixed(7);
      await submit([Operation.pathPaymentStrictReceive({ sendAsset: XLM, sendMax: await priceInXLM(buy), destination: address, destAsset: USDC, destAmount: buy, path: [] })]);
    }
  });

  /** Sends test USDC to a contract wallet, which classic payments can't reach. */
  const sendUSDC = async (to, amount) => {
    const { hash, result } = await invoke(new Contract(USDC_CONTRACT).call('transfer',
      nativeToScVal(key.publicKey(), { type: 'address' }), nativeToScVal(to, { type: 'address' }), nativeToScVal(stroops(amount), { type: 'i128' })));
    if (result.status !== 'SUCCESS') throw new Problem('The test USDC didn’t arrive. Try again.', 503, 'stellar_busy');
    return hash;
  };

  return { key, address: key.publicKey(), inTurn, invoke, topUp, reserve: amount => topUp(Number(amount)), sendUSDC };
}
