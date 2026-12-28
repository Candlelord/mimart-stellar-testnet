import {SmartAccountKit} from 'smart-account-kit';

const form = document.querySelector('#passkey');
const status = document.querySelector('#passkey-status');
const submit = form.querySelector('button');
const kit = new SmartAccountKit({
  rpcUrl:'https://soroban-testnet.stellar.org',
  networkPassphrase:'Test SDF Network ; September 2015',
  accountWasmHash:form.dataset.accountWasm,
  webauthnVerifierAddress:form.dataset.verifier,
});

async function request(url, options) {
  const response = await fetch(url,options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || 'Could not complete the request.');
  return result;
}

form.addEventListener('submit',async event => {
  event.preventDefault();
  submit.disabled = true;
  try {
    let hash = sessionStorage.getItem('mimart:pending-passkey-account');
    if (!hash) {
      status.textContent = 'Create a passkey with your device.';
      const account = await kit.createWallet('Mimart',form.elements.name.value.trim(),{autoSubmit:false});
      status.textContent = 'Submitting the account deployment to Stellar Testnet.';
      const deployment = await request('/passkey/deploy',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(account.relayerPayload),
      });
      hash = deployment.hash;
      sessionStorage.setItem('mimart:pending-passkey-account',hash);
    }
    for (let attempt = 0; attempt < 30; attempt++) {
      const result = await request('/passkey/status/'+hash);
      if (result.status === 'SUCCESS') {
        sessionStorage.removeItem('mimart:pending-passkey-account');
        status.textContent = 'Smart account ready on Stellar Testnet. Account address: '+result.account;
        return;
      }
      if (result.status === 'FAILED') {
        sessionStorage.removeItem('mimart:pending-passkey-account');
        throw new Error('Stellar rejected the deployment.');
      }
      status.textContent = 'Waiting for Stellar Testnet confirmation.';
      await new Promise(resolve=>setTimeout(resolve,2000));
    }
    status.textContent = 'Still waiting for confirmation. Select the button again to check the same deployment.';
  } catch (error) {
    status.textContent = error.message || 'Passkey setup did not complete.';
  } finally {
    submit.disabled = false;
  }
});
