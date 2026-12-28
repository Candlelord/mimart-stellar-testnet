const form = document.querySelector('#deposit');
const status = document.querySelector('#status');
const button = document.querySelector('#send');
const storageKey = 'mimart-cctp:' + location.pathname;
const input = form.elements.hash;
try { input.value = sessionStorage.getItem(storageKey) || ''; } catch {}
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
button.addEventListener('click',async () => {
  button.disabled = true;
  try {
    if (input.value) return form.requestSubmit();
    const wallet = window.ethereum;
    if (!wallet) throw new Error('Open this checkout in a browser with a Sepolia testnet wallet.');
    const chain = '0xaa36a7';
    await wallet.request({method:'wallet_switchEthereumChain',params:[{chainId:chain}]});
    const [from] = await wallet.request({method:'eth_requestAccounts'});
    const ensureChain = async () => {
      if (await wallet.request({method:'eth_chainId'}) !== chain) throw new Error('Switch back to Sepolia before continuing.');
    };
    const send = async request => {
      await ensureChain();
      return wallet.request({method:'eth_sendTransaction',params:[{...request,from,chainId:chain,value:'0x0'}]});
    };
    status.textContent = 'Approve the exact testnet USDC amount in your wallet.';
    const approval = await send(JSON.parse(form.dataset.approval));
    status.textContent = 'Waiting for Sepolia approval.';
    let receipt;
    for (let attempt = 0; attempt < 60 && !receipt; attempt++) {
      await ensureChain();
      receipt = await wallet.request({method:'eth_getTransactionReceipt',params:[approval]});
      if (!receipt) await wait(2000);
    }
    if (receipt?.status !== '0x1') throw new Error('Sepolia approval did not confirm. No transfer was submitted.');
    status.textContent = 'Approve the USDC transfer to Stellar in your wallet.';
    const hash = await send(JSON.parse(form.dataset.burn));
    input.value = hash;
    try { sessionStorage.setItem(storageKey,hash); } catch {}
    form.requestSubmit();
  } catch (error) {
    status.textContent = error.message || 'Wallet request did not complete.';
  } finally {
    button.disabled = false;
  }
});
