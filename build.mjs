// Bundles the browser code into dist/. The passkey and Freighter code is split
// out, and loads only when a buyer picks it.
import { rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
await build({
  entryPoints: ['client/seller.mjs', 'client/checkout.mjs'], outdir: 'dist', bundle: true, minify: true, splitting: true,
  format: 'esm', target: 'es2022', chunkNames: 'chunk-[hash]', legalComments: 'none', logLevel: 'warning',
});
