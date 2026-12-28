// Stellar testnet, and nothing else: every address and URL here is fixed, so
// no setting can point this service at real money.
import { Asset, Horizon, Networks, rpc } from '@stellar/stellar-sdk';

export const PASSPHRASE = Networks.TESTNET;
export const HORIZON = 'https://horizon-testnet.stellar.org';
export const RPC = 'https://soroban-testnet.stellar.org';
export const FRIENDBOT = 'https://friendbot.stellar.org';
export const IRIS = 'https://iris-api-sandbox.circle.com';

// Circle's testnet USDC, as a classic asset and as a token contract.
export const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
export const USDC_CONTRACT = USDC.contractId(PASSPHRASE);
export const XLM = Asset.native();

// OpenZeppelin's smart account and its passkey verifier, as deployed on testnet
// (smart-account-kit, docs/deployments-protocol-27-2026-07-09.md).
export const ACCOUNT_WASM = '1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a';
export const PASSKEY_VERIFIER = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F';

export const horizon = new Horizon.Server(HORIZON, { timeout: 15_000 });
export const soroban = new rpc.Server(RPC, { timeout: 15_000 });

/** A message the payer or seller can be shown; anything else is logged. */
export class Problem extends Error {
  constructor(message, status = 400, code = 'stellar_problem', options) {
    super(message, options);
    this.status = status;
    this.code = code;
  }
}

/** GETs JSON; null when it isn't there. */
export async function getJSON(url, timeout = 10_000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return response.json();
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
