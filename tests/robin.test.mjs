import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,rmdirSync} from 'node:fs';
import {once} from 'node:events';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {readQuestion} from '../src/robin.mjs';

assert.equal(readQuestion('  How many orders?  '),'How many orders?');
assert.equal(readQuestion('a'.repeat(601)),'');

const dir = mkdtempSync(join(process.cwd(),'.env.robin-test-'));
const database = join(dir,'shop.sqlite');
Object.assign(process.env,{
  PORT:'0',BIND_HOST:'127.0.0.1',SANDBOX_DATABASE:database,
  SANDBOX_ADMIN_PASSWORD:'test-robin-password',
  STELLAR_TESTNET_RECIPIENT:'G'+'A'.repeat(55),
  ANTHROPIC_API_KEY:'test-provider-key',
  ROBIN_MODEL:'test-provider-model',
});
const fixture = new DatabaseSync(database);
fixture.exec(`CREATE TABLE shops (slug TEXT PRIMARY KEY, name TEXT, product TEXT, price TEXT, recipient TEXT, price_kobo TEXT);
  CREATE TABLE checkout(id TEXT PRIMARY KEY, shop TEXT, product TEXT, price TEXT, recipient TEXT, tx TEXT UNIQUE, price_kobo TEXT)`);
fixture.prepare('INSERT INTO shops VALUES(?,?,?,?,?,?)')
  .run('test-shop','Test shop','Tote','2.000000',process.env.STELLAR_TESTNET_RECIPIENT,'300000');
fixture.prepare('INSERT INTO checkout VALUES(?,?,?,?,?,?,?)')
  .run('order-one','test-shop','Tote','2.000000',process.env.STELLAR_TESTNET_RECIPIENT,'test-hash','300000');
fixture.close();

const originalFetch = globalThis.fetch;
let providerCalls = 0;
globalThis.fetch = async (url,options) => {
  if (url !== 'https://api.anthropic.com/v1/messages') return originalFetch(url,options);
  providerCalls++;
  assert.equal(options.headers['x-api-key'],'test-provider-key');
  assert.equal(options.redirect,'error');
  const payload = JSON.parse(options.body);
  const context = JSON.parse(payload.messages[0].content);
  assert.equal(context.shop.testnetUSDCQuote,'2.000000');
  assert.equal(context.shop.confirmedTestnetPayments,1);
  assert.equal(context.shop.recipient,undefined);
  assert.equal(payload.tools,undefined);
  assert.ok(!options.body.includes('test-provider-key'));
  return Response.json({content:[{type:'text',text:'One order has been confirmed. <img src="example">'}]});
};
const {server} = await import('../src/server.mjs');
try {
  if (!server.listening) await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  const authorization = 'Basic '+Buffer.from('seller:test-robin-password').toString('base64');
  const ask = (question,headers={}) => fetch(base+'/robin/test-shop',{
    method:'POST',headers,body:new URLSearchParams({question}),
  });
  assert.equal((await ask('How many orders?')).status,401);
  assert.equal((await ask('a'.repeat(601),{authorization})).status,400);
  assert.equal((await ask('How many orders?',{authorization,'sec-fetch-site':'cross-site'})).status,403);
  assert.equal(providerCalls,0);
  const answer = await ask('How many orders?',{authorization});
  assert.equal(answer.status,200);
  const html = await answer.text();
  assert.ok(html.includes('One order has been confirmed.'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(!html.includes('<img src="example">'));
  assert.equal(providerCalls,1);
  console.log('Robin authentication, scoped context, question limits and escaped reply passed.');
} finally {
  await new Promise(resolve=>server.close(resolve));
  globalThis.fetch = originalFetch;
  rmSync(database);
  rmdirSync(dir);
}
