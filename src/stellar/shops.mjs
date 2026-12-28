// Each shop's own Stellar account, opened by the sponsor with a USDC trustline.
// The shop's key is thrown away at once: only the sponsor can sign for it.
import { Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

import { horizon, PASSPHRASE, Problem, USDC } from './network.mjs';
import { balances, buildTransaction } from './sponsor.mjs';

export function shopTransaction(source, sponsor) {
  const shop = Keypair.random();
  const address = shop.publicKey();
  const tx = buildTransaction(source, [
    Operation.createAccount({ destination: address, startingBalance: '4' }),
    Operation.changeTrust({ source: address, asset: USDC }),
    Operation.setOptions({ source: address, masterWeight: 0, lowThreshold: 1, medThreshold: 1, highThreshold: 1, signer: { ed25519PublicKey: sponsor.publicKey(), weight: 1 } }),
  ]);
  tx.sign(sponsor, shop);
  return { address, envelope: tx.toXdr(), expires: Number(tx.timeBounds.maxTime) * 1000 };
}

export function createShops(db, sponsor) {
  const row = ref => db.prepare('SELECT * FROM accounts WHERE ref = ?').get(ref);

  /** The shop's address. Asking again, even after a failure, never opens a second one. */
  async function open(ref) {
    if (row(ref)?.ready) return row(ref).address;
    return sponsor.inTurn(async () => {
      let saved = row(ref);
      if (saved?.ready) return saved.address;
      if (saved && Date.now() > saved.expires + 15_000 && !(await balances(saved.address))) {
        db.prepare('DELETE FROM accounts WHERE ref = ?').run(ref); // that one can never be sent now
        saved = undefined;
      }
      if (!saved) {
        saved = shopTransaction(await horizon.loadAccount(sponsor.address), sponsor.key);
        db.prepare('INSERT INTO accounts (ref, address, envelope, expires) VALUES (?, ?, ?, ?)').run(ref, saved.address, saved.envelope, saved.expires);
      }
      try {
        await horizon.submitTransaction(TransactionBuilder.fromXdr(saved.envelope, PASSPHRASE));
      } catch (error) {
        // It may have gone through all the same; the account itself says.
        if (typeof (await balances(saved.address))?.usdc !== 'number') {
          throw new Problem('Stellar testnet is busy. Try again in a moment.', 503, 'stellar_busy', { cause: error });
        }
      }
      db.prepare('UPDATE accounts SET ready = 1 WHERE ref = ?').run(ref);
      return saved.address;
    });
  }
  return { open };
}
