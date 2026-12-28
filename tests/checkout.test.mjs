import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Account, Keypair, Memo, Networks, TransactionBuilder } from '@stellar/stellar-sdk';

import { createCheckouts } from '../src/stellar/checkouts.mjs';
import { units, usdcFor } from '../src/stellar/money.mjs';
import { USDC } from '../src/stellar/network.mjs';
import { pays } from '../src/stellar/payments.mjs';
import { shopTransaction } from '../src/stellar/shops.mjs';
import { openStore } from '../src/stellar/store.mjs';

const checkout = { id: 'chk_0123456789abcdef', usdc: '2.000000', recipient: Keypair.random().publicKey() };
const hash = 'ab'.repeat(32);
const record = (over = {}, tx = {}) => ({ type: 'payment', transaction_successful: true, transaction_hash: hash, to: checkout.recipient, from: 'G1', amount: '2.0000000',
  asset_code: 'USDC', asset_issuer: USDC.issuer, transaction: { hash, memo_type: 'text', memo: checkout.id, ...tx }, ...over });

test('naira becomes USDC, rounded up', () => {
  assert.equal(usdcFor(300_000), '2.000000');
  assert.equal(usdcFor(100), '0.000667');
  assert.equal(usdcFor(1), '0.000007');
  assert.equal(units('2.3', 7), 23_000_000n);
  assert.throws(() => units('0.0000001', 6));
  assert.throws(() => units('-1', 6));
});

test('only the right payment pays a checkout', () => {
  assert.equal(pays(record(), checkout), true);
  assert.equal(pays(record({ type: 'path_payment_strict_receive' }), checkout), true);
  assert.equal(pays(record({ amount: '1.9999999' }), checkout), false);
  assert.equal(pays(record({ asset_issuer: Keypair.random().publicKey() }), checkout), false);
  assert.equal(pays(record({ to: 'someone' }), checkout), false);
  assert.equal(pays(record({ transaction_successful: false }), checkout), false);
  assert.equal(pays(record({}, { memo: 'chk_other' }), checkout), false);
  assert.equal(pays(record({}, { memo_type: 'none', memo: undefined }), checkout), false);
  assert.equal(pays(record({ type: 'create_account' }), checkout), false);
});

test('a shop’s account opens with a USDC line, signed for by the sponsor alone', () => {
  const sponsor = Keypair.random();
  const { address, envelope } = shopTransaction(new Account(sponsor.publicKey(), '1'), sponsor);
  const tx = TransactionBuilder.fromXdr(envelope, Networks.TESTNET);
  assert.deepEqual(tx.operations.map(o => o.type), ['createAccount', 'changeTrust', 'setOptions']);
  assert.equal(tx.operations[1].source, address);
  assert.equal(tx.operations[2].masterWeight, 0);
  assert.equal(tx.signatures.length, 2);
  assert.ok(Memo.text(checkout.id));
});

test('one transaction pays one checkout', async () => {
  const db = openStore(':memory:');
  const checkouts = createCheckouts(db, {});
  const recipient = checkout.recipient;
  for (const id of ['chk_aaaaaaaa', 'chk_bbbbbbbb']) assert.equal(checkouts.open({ id, recipient, kobo: '300000' }).status, 'pending');
  assert.equal(checkouts.open({ id: 'chk_aaaaaaaa', recipient: Keypair.random().publicKey(), kobo: '1' }).usdc, '2.000000', 'opening again changes nothing');
  const network = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.match(String(url), /^https:\/\/horizon-testnet\.stellar\.org\/accounts\//);
    return Response.json({ _embedded: { records: ['chk_aaaaaaaa', 'chk_bbbbbbbb'].map(memo => record({}, { memo })) } });
  };
  try {
    assert.equal((await checkouts.check('chk_aaaaaaaa')).status, 'paid');
    assert.equal((await checkouts.check('chk_bbbbbbbb')).status, 'pending');
  } finally {
    globalThis.fetch = network;
  }
  await assert.rejects(checkouts.testWallet('chk_aaaaaaaa'), /already paid/);
  await assert.rejects(checkouts.check('chk_missing0'), /can’t find/);
  assert.throws(() => checkouts.open({ id: 'x', recipient, kobo: '1' }));
  assert.throws(() => checkouts.burned('chk_bbbbbbbb', 'nonsense'), /isn’t a Sepolia/);
});
