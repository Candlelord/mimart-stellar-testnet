// Passkey wallets: a smart account on Stellar that a phone's fingerprint or
// face unlocks. The browser signs; this checks what was signed is either a new
// wallet or the exact payment for a checkout, and pays the network fee.
import { Address, Operation, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';

import { stroops } from './money.mjs';
import { ACCOUNT_WASM, Problem, USDC_CONTRACT } from './network.mjs';

const same = (a, b) => Buffer.from(a.toXdr()).equals(Buffer.from(b.toXdr()));
// Signed by an account or wallet, never by whoever sends the transaction (us).
const SIGNED = ['sorobanCredentialsAddress', 'sorobanCredentialsAddressV2'];
const no = message => { throw new Problem(message, 422, 'stellar_refused'); };

export function read({ func, auth } = {}) {
  if (typeof func !== 'string' || !Array.isArray(auth) || auth.length !== 1 || typeof auth[0] !== 'string') no('That isn’t a passkey request.');
  try {
    return { func: xdr.HostFunction.fromXdr(func, 'base64'), auth: xdr.SorobanAuthorizationEntry.fromXdr(auth[0], 'base64') };
  } catch {
    return no('That isn’t a passkey request.');
  }
}

export const isDeployment = ({ func }) => func.type === 'hostFunctionTypeCreateContractV2';

/** The operation that opens a passkey wallet, and nothing but our kind of wallet. */
export function deployment({ func, auth }) {
  if (func.type !== 'hostFunctionTypeCreateContractV2') no('Only passkey wallets are opened here.');
  const args = func.createContractV2;
  const code = args.executable;
  if (code.type !== 'contractExecutableWasm' || Buffer.from(code.wasmHash.toXdrObject()).toString('hex') !== ACCOUNT_WASM ||
      args.contractIdPreimage.type !== 'contractIdPreimageFromAddress') no('That isn’t the wallet Mimart opens.');
  const root = auth.rootInvocation;
  if (!SIGNED.includes(auth.credentials.type) || root.subInvocations.length ||
      root.function.type !== 'sorobanAuthorizedFunctionTypeCreateContractV2HostFn' ||
      !same(root.function.createContractV2HostFn, args)) no('That passkey wallet isn’t signed properly.');
  return Operation.invokeHostFunction({ func, auth: [auth] });
}

/** The operation that pays a checkout: its exact amount of test USDC, to its shop. */
export function payment({ func, auth }, checkout) {
  if (func.type !== 'hostFunctionTypeInvokeContract') no('That isn’t a payment.');
  const call = func.invokeContract;
  const [from, to, amount] = call.args.map(scValToNative);
  if (Address.fromScAddress(call.contractAddress).toString() !== USDC_CONTRACT || String(call.functionName) !== 'transfer' || call.args.length !== 3 ||
      !StrKey.isValidContract(from) || to !== checkout.recipient || amount !== stroops(checkout.usdc)) no('That payment is for something else.');
  const root = auth.rootInvocation;
  if (!SIGNED.includes(auth.credentials.type) || root.subInvocations.length ||
      root.function.type !== 'sorobanAuthorizedFunctionTypeContractFn' || !same(root.function.contractFn, call) ||
      Address.fromScAddress(auth.credentials.value.address).toString() !== from) no('That payment isn’t signed by its wallet.');
  return { from, operation: Operation.invokeHostFunction({ func, auth: [auth] }) };
}

/** The wallet a finished deployment opened. */
export function walletOf(result) {
  const address = result.returnValue?.address;
  if (address?.type !== 'scAddressTypeContract') throw new Error('Stellar did not return a wallet.');
  return Address.fromScAddress(address).toString();
}
