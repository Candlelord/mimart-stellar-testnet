// Naira prices, paid in testnet USDC at one fixed rate. All of it in whole
// units (kobo, micro-USDC): no floating point touches an amount.
const KOBO_PER_USDC = 150_000n;
const MICRO = 1_000_000n;

export const RATE = '₦1,500 = 1 USDC';

/** Kobo to USDC with six decimals, rounded up so the shop is never short. */
export function usdcFor(kobo) {
  const micro = (BigInt(kobo) * MICRO + KOBO_PER_USDC - 1n) / KOBO_PER_USDC;
  return `${micro / MICRO}.${(micro % MICRO).toString().padStart(6, '0')}`;
}

/** "12.5" to its units: 6 decimals for CCTP, 7 for Stellar. */
export function units(amount, decimals) {
  if (!/^\d+(\.\d+)?$/.test(amount)) throw new Error('Not an amount.');
  const [whole, part = ''] = amount.split('.');
  if (/[1-9]/.test(part.slice(decimals))) throw new Error(`More than ${decimals} decimals.`);
  return BigInt(whole + part.slice(0, decimals).padEnd(decimals, '0'));
}

export const stroops = amount => units(amount, 7);
export const fromStroops = n => `${n / 10_000_000n}.${(n % 10_000_000n).toString().padStart(7, '0')}`;
