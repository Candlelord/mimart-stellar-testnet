import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Bundled as the shop gets it: the wallet package is CommonJS, and its
// functions once went missing in the bundle.
test('the built page can talk to the browser wallet', async t => {
  const out = mkdtempSync(path.join(tmpdir(), 'pay-'));
  t.after(() => { rmSync(out, { recursive: true, force: true }); delete globalThis.window; });
  await build({ entryPoints: [fileURLToPath(new URL('../client/pay.mjs', import.meta.url))], outdir: out, bundle: true, minify: true, splitting: true, format: 'esm', target: 'es2022' });
  const { checkout } = await import(pathToFileURL(path.join(out, 'pay.js')));

  globalThis.window = Object.assign(new EventTarget(), { location: { origin: 'http://shop' }, postMessage() {} });
  // No wallet answers, so it says so instead of breaking.
  await assert.rejects(checkout('', 'chk_1').freighter(() => {}), /isn’t in this browser/);
});
