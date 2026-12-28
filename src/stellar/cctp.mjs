import {Buffer} from 'node:buffer';
import {Contract, Keypair, Networks, StrKey, TransactionBuilder, rpc, xdr} from '@stellar/stellar-sdk';
import {encodeFunctionData, parseAbi} from 'viem';

const forwarder = 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
const minter = 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP';
const token = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'.toLowerCase();
const messenger = '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA';
const abi = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function depositForBurnWithHook(uint256 amount,uint32 destinationDomain,bytes32 mintRecipient,address burnToken,bytes32 destinationCaller,uint256 maxFee,uint32 minFinalityThreshold,bytes hookData)',
]);
const payload = address => Buffer.from(StrKey.decodeContract(address));
const hex = buffer => '0x' + buffer.toString('hex');

export function depositPlan(checkout) {
  if (!StrKey.isValidEd25519PublicKey(checkout.recipient)) throw new Error('Invalid Stellar destination.');
  const [whole, fraction = ''] = checkout.price.split('.');
  if (fraction.slice(6).replace(/0/g, '')) throw new Error('Sepolia USDC supports six decimal places.');
  const amount = BigInt(whole + fraction.slice(0,6).padEnd(6,'0'));
  const address = Buffer.from(checkout.recipient);
  const header = Buffer.alloc(32);
  header.writeUInt32BE(address.length,28);
  const hook = Buffer.concat([header,address,Buffer.from(checkout.id)]);
  const destination = hex(payload(forwarder));
  return {
    amount,hook,
    approval:{to:token,data:encodeFunctionData({abi,functionName:'approve',args:[messenger,amount]})},
    burn:{to:messenger,data:encodeFunctionData({abi,functionName:'depositForBurnWithHook',args:[amount,27,destination,token,destination,0n,2000,hex(hook)]})},
  };
}

export function matchesDeposit(message, checkout) {
  if (!/^0x(?:[0-9a-f]{2})+$/i.test(message)) return false;
  const bytes = Buffer.from(message.slice(2),'hex');
  const {amount,hook} = depositPlan(checkout);
  const word = offset => bytes.subarray(offset,offset+32);
  return bytes.length === 376+hook.length &&
    bytes.readUInt32BE(4) === 0 && bytes.readUInt32BE(8) === 27 &&
    word(44).equals(Buffer.from(messenger.slice(2).padStart(64,'0'),'hex')) &&
    word(76).equals(payload(minter)) && word(108).equals(payload(forwarder)) &&
    word(152).equals(Buffer.from(token.slice(2).padStart(64,'0'),'hex')) &&
    word(184).equals(payload(forwarder)) && BigInt(hex(word(216))) === amount &&
    BigInt(hex(word(312))) === 0n && bytes.subarray(376).equals(hook);
}

export async function prepareMint(checkout, sourceHash, secret) {
  const response = await fetch('https://iris-api-sandbox.circle.com/v2/messages/0?transactionHash='+sourceHash,
    {signal:AbortSignal.timeout(6000),redirect:'error'});
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Circle status unavailable.');
  const {messages = []} = await response.json();
  const entry = messages.find(item => item.status === 'complete' &&
    typeof item.message === 'string' && /^0x(?:[0-9a-f]{2})+$/i.test(item.attestation) &&
    matchesDeposit(item.message,checkout));
  if (!entry) return null;
  const key = Keypair.fromSecret(secret);
  const network = new rpc.Server('https://soroban-testnet.stellar.org');
  const account = await network.getAccount(key.publicKey());
  const transaction = new TransactionBuilder(account,{fee:'1000',networkPassphrase:Networks.TESTNET})
    .addOperation(new Contract(forwarder).call('mint_and_forward',
      xdr.ScVal.scvBytes(Buffer.from(entry.message.slice(2),'hex')),
      xdr.ScVal.scvBytes(Buffer.from(entry.attestation.slice(2),'hex'))))
    .setTimeout(90).build();
  const prepared = await network.prepareTransaction(transaction);
  prepared.sign(key);
  return {hash:Buffer.from(prepared.hash()).toString('hex'),envelope:prepared.toXdr()};
}

export async function mintStatus(hash,envelope) {
  const network = new rpc.Server('https://soroban-testnet.stellar.org');
  const current = await network.getTransaction(hash);
  if (current.status !== 'NOT_FOUND') return current.status;
  await network.sendTransaction(TransactionBuilder.fromXdr(envelope,Networks.TESTNET));
  return 'PENDING';
}
