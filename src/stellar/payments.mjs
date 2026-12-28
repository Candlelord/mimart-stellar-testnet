// Payments into a shop's account: finding them on the network, and building
// them for a payer's wallet or for a test wallet made on the spot.
import { Keypair, Memo, Operation, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';

import { stroops } from './money.mjs';
import { getJSON, HORIZON, horizon, PASSPHRASE, Problem, USDC, XLM } from './network.mjs';
import { balances, buildTransaction, friendbot, hashOf, priceInXLM } from './sponsor.mjs';

const PAYMENTS = new Set(['payment', 'path_payment_strict_receive', 'path_payment_strict_send']);

/** Whether one of Horizon's payment records pays this checkout in full. */
export function pays(record, checkout) {
  const tx = record.transaction;
  return PAYMENTS.has(record.type) && record.transaction_successful === true && /^[0-9a-f]{64}$/.test(record.transaction_hash) &&
    tx?.hash === record.transaction_hash && tx.memo_type === 'text' && tx.memo === checkout.id &&
    record.to === checkout.recipient && record.asset_code === USDC.code && record.asset_issuer === USDC.issuer &&
    stroops(record.amount) >= stroops(checkout.usdc);
}

/** The payment for a checkout among the shop's latest 200, or null. */
export async function findPayment(checkout) {
  const page = await getJSON(`${HORIZON}/accounts/${checkout.recipient}/payments?order=desc&limit=200&join=transactions`);
  const record = page?._embedded.records.find(r => pays(r, checkout));
  return record ? { tx: record.transaction_hash, payer: record.from, at: record.created_at } : null;
}

/** Pays in USDC when the wallet has enough, and otherwise swaps its XLM on the way. */
async function payFrom(address, checkout) {
  const has = await balances(address);
  if (has?.usdc !== null && has?.usdc >= Number(checkout.usdc)) {
    return Operation.payment({ destination: checkout.recipient, asset: USDC, amount: checkout.usdc });
  }
  const sendMax = await priceInXLM(checkout.usdc);
  if (!has || has.xlm < Number(sendMax) + 5) {
    throw new Problem('This wallet doesn’t have enough test XLM or test USDC for this payment.', 422, 'stellar_not_enough');
  }
  return Operation.pathPaymentStrictReceive({ sendAsset: XLM, sendMax, destination: checkout.recipient, destAsset: USDC, destAmount: checkout.usdc, path: [] });
}

/** The payment for the payer's own wallet to sign. */
export async function prepare(checkout, address) {
  if (!StrKey.isValidEd25519PublicKey(address)) throw new Problem('That isn’t a Stellar account.', 400, 'stellar_wallet');
  if (!(await balances(address))) await friendbot(address); // new on testnet
  const operation = await payFrom(address, checkout);
  return buildTransaction(await horizon.loadAccount(address), [operation], { memo: Memo.text(checkout.id), seconds: 300 }).toXdr();
}

/** Sends what the payer's wallet signed, if it is for this checkout. */
export async function submit(checkout, envelope) {
  let tx;
  try {
    tx = TransactionBuilder.fromXdr(envelope, PASSPHRASE);
  } catch {
    throw new Problem('That isn’t a signed Stellar payment.');
  }
  const memo = tx.memo?.value == null ? '' : Buffer.from(tx.memo.value).toString();
  if (tx.innerTransaction || memo !== checkout.id || tx.operations.length !== 1 || tx.operations[0].destination !== checkout.recipient) {
    throw new Problem('That payment is for something else. Start again.');
  }
  await send(tx);
  return hashOf(tx);
}

async function send(tx) {
  try {
    await horizon.submitTransaction(tx);
  } catch (error) {
    if (!error.response) throw error; // no answer: the checkout is checked on the network anyway
    const codes = error.response.data?.extras?.result_codes;
    throw new Problem('Stellar didn’t accept this payment. Try again.', 422, 'stellar_refused', { cause: JSON.stringify(codes) });
  }
}

/** Makes a wallet, gets it test XLM from Friendbot, and pays with it. */
export async function payWithTestWallet(checkout) {
  const buyer = Keypair.random();
  await friendbot(buyer.publicKey());
  const operation = await payFrom(buyer.publicKey(), checkout);
  const tx = buildTransaction(await horizon.loadAccount(buyer.publicKey()), [operation], { memo: Memo.text(checkout.id) });
  tx.sign(buyer);
  await send(tx);
  return hashOf(tx);
}
