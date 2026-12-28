const rateKobo = 150000n;
const usdcScale = 1000000n;

export function parseNaira(input) {
  if (typeof input !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(input)) return null;
  const [whole, cents = ''] = input.split('.');
  const kobo = BigInt(whole + cents.padEnd(2,'0'));
  return kobo > 0n ? kobo : null;
}

export function quoteUSDC(kobo) {
  // Round up to the smallest amount both Stellar and Sepolia can pay.
  const units = (BigInt(kobo)*usdcScale + rateKobo-1n)/rateKobo;
  return (units/usdcScale).toString() + '.' + (units%usdcScale).toString().padStart(6,'0');
}

export function formatNaira(kobo) {
  return new Intl.NumberFormat('en-NG',{
    style:'currency',currency:'NGN',minimumFractionDigits:2,
  }).format(Number(kobo)/100);
}

export const quoteRate = '₦1,500 per 1 USDC';
