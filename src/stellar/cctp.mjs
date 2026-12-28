// Paying from Ethereum's Sepolia testnet with Circle's CCTP: the payer's
// wallet burns USDC there, Circle attests it, and we mint it into the shop's
// Stellar account. The checkout's id travels in the burn, so it can't be
// used for another one.
import { Contract, StrKey, xdr } from '@stellar/stellar-sdk';
import { encodeFunctionData, parseAbi } from 'viem';

import { units } from './money.mjs';
import { getJSON, IRIS } from './network.mjs';

const FORWARDER = 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
const MINTER = 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP';
const SEPOLIA_USDC = '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238';
const MESSENGER = '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA';
const [SEPOLIA, STELLAR] = [0, 27];
const [FAST, STANDARD] = [1000, 2000];
const abi = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function depositForBurnWithHook(uint256 amount,uint32 destinationDomain,bytes32 mintRecipient,address burnToken,bytes32 destinationCaller,uint256 maxFee,uint32 minFinalityThreshold,bytes hookData)',
]);
const contractBytes = address => Buffer.from(StrKey.decodeContract(address));
const evmWord = address => Buffer.from(address.slice(2).padStart(64, '0'), 'hex');
const hex = bytes => '0x' + bytes.toString('hex');

/** 32 bytes (zeros, version 0, address length), the shop's address, then our checkout id. */
export function hookData(checkout) {
  const header = Buffer.alloc(32);
  header.writeUInt32BE(checkout.recipient.length, 28);
  return Buffer.concat([header, Buffer.from(checkout.recipient), Buffer.from(checkout.id)]);
}

/**
 * How much to burn so the shop gets the full price after Circle's fee for a
 * fast transfer (seconds, not the 15 minutes of a standard one).
 */
export async function quoteBurn(checkout) {
  const price = units(checkout.usdc, 6);
  let bps = 0;
  try {
    const fees = await getJSON(`${IRIS}/v2/burn/USDC/fees/${SEPOLIA}/${STELLAR}`);
    bps = Number(fees?.find(f => f.finalityThreshold === FAST)?.minimumFee ?? 0);
  } catch { /* a standard transfer costs nothing and always works */ }
  // Twice the quoted fee, so a small rise doesn't turn it into a slow one.
  const maxFee = bps > 0 ? (price * BigInt(Math.ceil(bps * 200))) / 1_000_000n + 1n : 0n;
  return { amount: price + maxFee, maxFee };
}

/** The two transactions the payer's Sepolia wallet sends. */
export function burnPlan(checkout, { amount, maxFee }) {
  const forwarder = hex(contractBytes(FORWARDER));
  return {
    approve: { to: SEPOLIA_USDC, data: encodeFunctionData({ abi, functionName: 'approve', args: [MESSENGER, amount] }) },
    burn: { to: MESSENGER, data: encodeFunctionData({ abi, functionName: 'depositForBurnWithHook',
      args: [amount, STELLAR, forwarder, SEPOLIA_USDC, forwarder, maxFee, maxFee > 0n ? FAST : STANDARD, hex(hookData(checkout))] }) },
  };
}

/** Whether Circle's message is this checkout's burn, to the letter. */
export function matchesBurn(message, checkout, { amount, maxFee }) {
  if (typeof message !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(message)) return false;
  const bytes = Buffer.from(message.slice(2), 'hex');
  const hook = hookData(checkout);
  if (bytes.length !== 376 + hook.length) return false;
  const word = at => bytes.subarray(at, at + 32);
  const number = at => BigInt(hex(word(at)));
  return bytes.readUInt32BE(4) === SEPOLIA && bytes.readUInt32BE(8) === STELLAR &&
    word(44).equals(evmWord(MESSENGER)) && word(76).equals(contractBytes(MINTER)) && word(108).equals(contractBytes(FORWARDER)) &&
    word(152).equals(evmWord(SEPOLIA_USDC)) && word(184).equals(contractBytes(FORWARDER)) &&
    number(216) === amount && number(312) <= maxFee && bytes.subarray(376).equals(hook);
}

/** The mint for a burn, once Circle has attested it; null until then. */
export async function mintFor(checkout, quote, burnTx) {
  const answer = await getJSON(`${IRIS}/v2/messages/${SEPOLIA}?transactionHash=${burnTx}`);
  const complete = (answer?.messages ?? []).filter(m => m.status === 'complete');
  if (!complete.length) return null;
  const entry = complete.find(m => /^0x(?:[0-9a-f]{2})+$/i.test(m.attestation) && matchesBurn(m.message, checkout, quote));
  if (!entry) return { mismatch: true };
  const bytes = value => xdr.ScVal.scvBytes(Buffer.from(value.slice(2), 'hex'));
  return { operation: new Contract(FORWARDER).call('mint_and_forward', bytes(entry.message), bytes(entry.attestation)) };
}
