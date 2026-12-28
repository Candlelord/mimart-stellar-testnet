import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, StrKey } from '@stellar/stellar-sdk';

import { burnPlan, hookData, matchesBurn } from '../src/stellar/cctp.mjs';

const checkout = { id: 'chk_0123456789abcdef', usdc: '2.300000', recipient: Keypair.random().publicKey() };
const quote = { amount: 2_300_500n, maxFee: 500n };

/** Circle's message for a burn, laid out as CCTP v2 does. */
function message({ amount = quote.amount, fee = 250n, hook = hookData(checkout) } = {}) {
  const bytes = Buffer.alloc(376);
  const evm = (address, at) => Buffer.from(address, 'hex').copy(bytes, at + 12);
  const contract = (address, at) => Buffer.from(StrKey.decodeContract(address)).copy(bytes, at);
  bytes.writeUInt32BE(1, 0);
  bytes.writeUInt32BE(27, 8);
  evm('8fe6b999dc680ccfdd5bf7eb0974218be2542daa', 44);
  contract('CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP', 76);
  contract('CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ', 108);
  evm('1c7d4b196cb0c7b01d743fbc6116a902379c7238', 152);
  contract('CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ', 184);
  bytes.writeBigUInt64BE(amount, 240);
  bytes.writeBigUInt64BE(fee, 336);
  return '0x' + Buffer.concat([bytes, hook]).toString('hex');
}

test('a burn is bound to its checkout, amount and fee', () => {
  assert.equal(matchesBurn(message(), checkout, quote), true);
  assert.equal(matchesBurn(message(), { ...checkout, id: 'chk_ffffffffffffffff' }, quote), false);
  assert.equal(matchesBurn(message(), { ...checkout, recipient: Keypair.random().publicKey() }, quote), false);
  assert.equal(matchesBurn(message({ amount: 1n }), checkout, quote), false);
  assert.equal(matchesBurn(message({ fee: 501n }), checkout, quote), false);
  assert.equal(matchesBurn('0x00', checkout, quote), false);
  assert.equal(matchesBurn(undefined, checkout, quote), false);
});

test('the hook names the shop’s account, then the checkout', () => {
  const hook = hookData(checkout);
  assert.equal(hook.readUInt32BE(24), 0);
  assert.equal(hook.readUInt32BE(28), 56);
  assert.equal(hook.subarray(32, 88).toString(), checkout.recipient);
  assert.equal(hook.subarray(88).toString(), checkout.id);
});

test('the wallet is asked for an approval, then the burn', () => {
  const plan = burnPlan(checkout, quote);
  assert.equal(plan.approve.to, '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238');
  assert.ok(plan.burn.data.includes((2_300_500).toString(16)));
});
