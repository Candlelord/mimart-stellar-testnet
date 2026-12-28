import assert from 'node:assert/strict';
import {formatNaira, parseNaira, quoteUSDC} from '../src/pricing.mjs';

assert.equal(parseNaira('3000'),300000n);
assert.equal(quoteUSDC(parseNaira('3000')),'2.000000');
assert.equal(quoteUSDC(parseNaira('1500')),'1.000000');
assert.equal(quoteUSDC(parseNaira('1')),'0.000667');
assert.equal(quoteUSDC(parseNaira('0.01')),'0.000007');
assert.equal(parseNaira('1.001'),null);
assert.equal(parseNaira('0'),null);
assert.equal(formatNaira(300000n),'₦3,000.00');
console.log('Naira input, fixed-rate USDC conversion and rounding passed.');
