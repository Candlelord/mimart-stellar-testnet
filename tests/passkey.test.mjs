import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Address, Keypair, nativeToScVal, StrKey, xdr } from '@stellar/stellar-sdk';

import { ACCOUNT_WASM, USDC_CONTRACT } from '../src/stellar/network.mjs';
import { deployment, payment, read } from '../src/stellar/passkey.mjs';

const checkout = { id: 'chk_0123456789abcdef', usdc: '2.300000', recipient: Keypair.random().publicKey() };
const wallet = StrKey.encodeContract(Buffer.alloc(32, 7));
const F = xdr.SorobanAuthorizedFunction;

function signed(address, fn, kind = 'sorobanCredentialsAddress') {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials[kind](new xdr.SorobanAddressCredentials({
      address: Address.fromString(address).toScAddress(), nonce: 1n, signatureExpirationLedger: 10, signature: xdr.ScVal.scvVoid() })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: fn, subInvocations: [] }),
  });
}
const request = (func, auth) => read({ func: func.toXdr('base64'), auth: [auth.toXdr('base64')] });

function transfer({ to = checkout.recipient, amount = 23_000_000n, contract = USDC_CONTRACT, fn = 'transfer', signer = wallet, kind } = {}) {
  const call = new xdr.InvokeContractArgs({ contractAddress: Address.fromString(contract).toScAddress(), functionName: fn,
    args: [nativeToScVal(wallet, { type: 'address' }), nativeToScVal(to, { type: 'address' }), nativeToScVal(amount, { type: 'i128' })] });
  return request(xdr.HostFunction.hostFunctionTypeInvokeContract(call), signed(signer, F.sorobanAuthorizedFunctionTypeContractFn(call), kind));
}

test('a passkey payment must be the exact amount, token and shop', () => {
  assert.equal(payment(transfer(), checkout).from, wallet);
  // What passkey wallets sign with since Protocol 27.
  assert.equal(payment(transfer({ kind: 'sorobanCredentialsAddressV2' }), checkout).from, wallet);
  assert.throws(() => payment(transfer({ amount: 22_999_999n }), checkout), /something else/);
  assert.throws(() => payment(transfer({ to: Keypair.random().publicKey() }), checkout), /something else/);
  assert.throws(() => payment(transfer({ contract: StrKey.encodeContract(Buffer.alloc(32, 9)) }), checkout), /something else/);
  assert.throws(() => payment(transfer({ fn: 'approve' }), checkout), /something else/);
  assert.throws(() => payment(transfer({ signer: Keypair.random().publicKey() }), checkout), /isn’t signed/);
});

function wallets(hash) {
  const deployer = Keypair.random().publicKey();
  const args = new xdr.CreateContractArgsV2({
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(deployer).toScAddress(), salt: new Uint8Array(32) })),
    executable: xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(Buffer.from(hash, 'hex'))), constructorArgs: [] });
  return request(xdr.HostFunction.hostFunctionTypeCreateContractV2(args), signed(deployer, F.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(args)));
}

test('only Mimart’s wallet code is opened for free', () => {
  assert.ok(deployment(wallets(ACCOUNT_WASM)));
  assert.throws(() => deployment(wallets('34'.repeat(32))), /isn’t the wallet/);
  assert.throws(() => deployment(transfer()), /Only passkey wallets/);
  assert.throws(() => read({ func: 'nonsense', auth: ['nonsense'] }), /isn’t a passkey request/);
  assert.throws(() => read({}), /isn’t a passkey request/);
});
