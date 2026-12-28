import {Account,Asset,Horizon,Keypair,Networks,Operation,TransactionBuilder} from '@stellar/stellar-sdk';

export const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org';

export function prepareReceivingAccount(source,sponsor) {
  const shop = Keypair.random();
  const recipient = shop.publicKey();
  const tx = new TransactionBuilder(new Account(sponsor.publicKey(),source.sequence),{
    fee:'1000',networkPassphrase:Networks.TESTNET,
  })
    .addOperation(Operation.createAccount({destination:recipient,startingBalance:'4'}))
    .addOperation(Operation.changeTrust({source:recipient,asset:new Asset('USDC',USDC_ISSUER)}))
    .addOperation(Operation.setOptions({
      source:recipient,masterWeight:0,lowThreshold:1,medThreshold:1,highThreshold:1,
      signer:{ed25519PublicKey:sponsor.publicKey(),weight:1},
    }))
    .setTimeout(90).build();
  tx.sign(sponsor,shop);
  return {recipient,envelope:tx.toXdr(),expires:Number(tx.timeBounds.maxTime)*1000};
}

export function receivingAccounts(secret) {
  const sponsor = Keypair.fromSecret(secret);
  const horizon = new Horizon.Server(TESTNET_HORIZON,{timeout:8000});
  return {
    async prepare() {
      return prepareReceivingAccount(await horizon.loadAccount(sponsor.publicKey()),sponsor);
    },
    async confirm(record) {
      const tx = TransactionBuilder.fromXdr(record.envelope,Networks.TESTNET);
      try {
        // Resubmitting the same signed envelope cannot create a second account.
        await horizon.submitTransaction(tx);
      } catch {
        const response = await fetch(TESTNET_HORIZON+'/accounts/'+record.recipient,
          {signal:AbortSignal.timeout(6000),redirect:'error'});
        if (response.status === 404) {
          return Date.now()>record.expires+15000 ? 'expired' : 'pending';
        }
        if (!response.ok) throw new Error('Stellar Testnet unavailable.');
        const account = await response.json();
        if (!account.balances?.some(line => line.asset_code === 'USDC' &&
            line.asset_issuer === USDC_ISSUER && line.is_authorized)) return 'pending';
      }
      return 'ready';
    },
  };
}
