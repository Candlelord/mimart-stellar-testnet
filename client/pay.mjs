// The browser side of paying a checkout. Every way in ends the same: test USDC
// in the shop's account on Stellar testnet. `say` hears what is happening now.

async function request(url, body) {
  let response;
  try {
    response = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('We couldn’t connect. Check your internet and try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message ?? 'Something went wrong. Please try again.');
  return data;
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The ways to pay checkout `id`, whose service is at `${base}/stellar`. */
export function checkout(base, id) {
  const root = `${base}/stellar/checkouts/${encodeURIComponent(id)}`;
  const status = () => request(root);

  /** A wallet made for this payment, with free test money. */
  async function testWallet(say) {
    say('Making a test wallet and paying. This takes about 10 seconds.');
    return request(`${root}/test-wallet`, {});
  }

  /** Freighter, the Stellar browser wallet. Newer versions of it are called Varial. */
  async function freighter(say) {
    // The package is CommonJS, so the bundle has its functions on `default` only.
    const { default: wallet } = await import('@stellar/freighter-api');
    const { isConnected } = await wallet.isConnected();
    if (!isConnected) throw new Error('Freighter (now Varial) isn’t in this browser. Install it from freighter.app, reload this page and try again.');
    say('Open Freighter to connect.');
    const { address, error } = await wallet.requestAccess();
    if (error || !address) throw new Error('Freighter didn’t connect. Try again.');
    const { passphrase } = await request(`${base}/stellar/config`);
    const { networkPassphrase } = await wallet.getNetwork();
    if (networkPassphrase !== passphrase) throw new Error('Your wallet is on the wrong network. In its Settings, open Network, pick Test Net, then try again.');
    say('Getting your payment ready.');
    const { xdr } = await request(`${root}/prepare`, { address });
    say('Approve the payment in Freighter.');
    const signed = await wallet.signTransaction(xdr, { networkPassphrase: passphrase, address });
    if (signed.error || !signed.signedTxXdr) throw new Error('You didn’t approve the payment. Nothing was sent.');
    say('Sending it to Stellar.');
    return request(`${root}/submit`, { xdr: signed.signedTxXdr });
  }

  /** A wallet this device's fingerprint, face or PIN unlocks. */
  async function passkey(say) {
    if (!window.PublicKeyCredential) throw new Error('This browser can’t use passkeys. Pick another way to pay.');
    const [{ SmartAccountKit, IndexedDBStorage }, config, order] = await Promise.all([import('smart-account-kit'), request(`${base}/stellar/config`), status()]);
    const kit = new SmartAccountKit({
      rpcUrl: config.rpc, networkPassphrase: config.passphrase, accountWasmHash: config.account_wasm, webauthnVerifierAddress: config.verifier,
      relayerUrl: `${location.origin}${root}/passkey`, storage: new IndexedDBStorage(), indexerUrl: false, rpName: 'Mimart', timeoutInSeconds: 60,
    });
    const create = async () => {
      say('Make a passkey with your fingerprint, face or screen lock.');
      let made;
      try {
        made = await kit.createWallet('Mimart', 'Mimart test wallet', { autoSubmit: true });
      } catch (error) {
        throw new Error('The passkey wasn’t made. Nothing was sent.', { cause: error });
      }
      if (made.submitResult && !made.submitResult.success) throw new Error('Your wallet didn’t open on Stellar. Try again.', { cause: made.submitResult.error });
      return made.contractId;
    };
    // The wallet this device made before, if it is still there.
    let wallet = await kit.connectWallet().then(found => found?.contractId, () => null);
    wallet ??= await create();
    say('Your wallet is open. Adding test USDC to it.');
    try {
      await request(`${root}/fund`, { wallet });
    } catch (error) {
      if (!/wasn’t made here/.test(error.message)) throw error;
      wallet = await create(); // the test network or this service was reset since
      await request(`${root}/fund`, { wallet });
    }
    say('Confirm the payment with your passkey.');
    // A new wallet has one rule, number 0: its passkey signs for everything.
    const paid = await kit.transfer(config.usdc_contract, order.recipient, Number(order.usdc), { resolveContextRuleIds: async () => [0] });
    if (!paid.success) {
      const now = await status(); // it can land after the wait ran out
      if (now.status === 'paid') return now;
      throw new Error('The payment wasn’t confirmed. Try again.', { cause: paid.error });
    }
    return status();
  }

  /** USDC on Ethereum's Sepolia testnet, moved to Stellar by Circle's CCTP. */
  async function sepolia(say) {
    const wallet = window.ethereum;
    if (!wallet) throw new Error('No Ethereum wallet in this browser. Open this page in MetaMask’s browser, or pick another way to pay.');
    const plan = await request(`${root}/sepolia`);
    if (!plan.burn_tx) {
      const ask = async (method, params) => {
        try {
          return await wallet.request({ method, params });
        } catch (error) {
          throw new Error(error?.code === 4001 ? 'You didn’t approve it in your wallet. Try again.' : 'Your wallet couldn’t do that. Check it has Sepolia ETH and USDC, then try again.', { cause: error });
        }
      };
      const chainId = '0xaa36a7';
      const [from] = await ask('eth_requestAccounts');
      await ask('wallet_switchEthereumChain', [{ chainId }]);
      const send = async tx => {
        if (await ask('eth_chainId') !== chainId) throw new Error('Switch your wallet back to Sepolia, then try again.');
        return ask('eth_sendTransaction', [{ ...tx, from, chainId, value: '0x0' }]);
      };
      say('1 of 2. Allow the test USDC in your wallet.');
      const approval = await send(plan.approve);
      say('Waiting for Sepolia to confirm.');
      let receipt = null;
      for (let i = 0; i < 90 && !receipt; i++) {
        await sleep(2000);
        receipt = await ask('eth_getTransactionReceipt', [approval]);
      }
      if (receipt?.status !== '0x1') throw new Error('Sepolia didn’t confirm it. No USDC was sent. Try again.');
      say('2 of 2. Send the test USDC in your wallet.');
      const burn = await send(plan.burn);
      // Kept first: losing this hash would lose the payment.
      try { sessionStorage.setItem(`burn:${id}`, burn); } catch { /* private mode */ }
      await request(`${root}/sepolia`, { tx: burn });
    }
    say('Your USDC is crossing from Ethereum to Stellar.');
    return status();
  }

  /** Reports a Sepolia payment whose hash didn't reach us before the page closed. */
  async function resume() {
    let burn;
    try { burn = sessionStorage.getItem(`burn:${id}`); } catch { return; }
    if (burn) await request(`${root}/sepolia`, { tx: burn }).catch(() => undefined);
  }

  return { status, testWallet, freighter, passkey, sepolia, resume };
}
