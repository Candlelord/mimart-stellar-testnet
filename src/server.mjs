import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {passkeyConfig, deploymentOperation, sponsorDeployment, deploymentStatus} from './stellar/passkey.mjs';

import {askRobin,readQuestion} from './robin.mjs';
import {parseNaira,quoteUSDC,formatNaira,quoteRate} from './pricing.mjs';
import {receivingAccounts, USDC_ISSUER as issuer, TESTNET_HORIZON as horizon} from './stellar/receiving-account.mjs';
const relaySecret = process.env.CCTP_STELLAR_TESTNET_RELAYER;
const bridge = relaySecret ? await import('./stellar/cctp.mjs') : null;
let mintInProgress = false;
let deploying = false;
const passkey = passkeyConfig(process.env);
const provisioningSecret = process.env.STELLAR_TESTNET_SHOP_SPONSOR || process.env.STELLAR_TESTNET_PASSKEY_SPONSOR;
const shopAccounts = provisioningSecret ? receivingAccounts(provisioningSecret) : null;
let provisioningShop = false;
const recipient = process.env.STELLAR_TESTNET_RECIPIENT || '';
const robinKey = process.env.ANTHROPIC_API_KEY;
const robinModel = process.env.ROBIN_MODEL;
let robinBusy = false;
let robinWindow = 0;
let robinRequests = 0;
const password = process.env.SANDBOX_ADMIN_PASSWORD || '';
if (!/^[A-Z2-7]{56}$/.test(recipient) || !recipient.startsWith('G') || password.length < 16) {
  throw new Error('Set STELLAR_TESTNET_RECIPIENT and a SANDBOX_ADMIN_PASSWORD of at least 16 characters.');
}
const db = new DatabaseSync(process.env.SANDBOX_DATABASE || 'sandbox.sqlite');
db.exec(`CREATE TABLE IF NOT EXISTS shops(slug TEXT PRIMARY KEY, name TEXT, product TEXT, price TEXT);
CREATE TABLE IF NOT EXISTS checkout(id TEXT PRIMARY KEY, shop TEXT, product TEXT, price TEXT, recipient TEXT, tx TEXT UNIQUE);`);
if (!db.prepare('PRAGMA table_info(shops)').all().some(column => column.name === 'recipient')) {
  db.exec('ALTER TABLE shops ADD COLUMN recipient TEXT');
}
for (const table of ['shops','checkout']) {
  if (!db.prepare('PRAGMA table_info('+table+')').all().some(column => column.name === 'price_kobo')) {
    db.exec('ALTER TABLE '+table+' ADD COLUMN price_kobo TEXT');
  }
}
const shownPrice = record => record.price_kobo ? formatNaira(record.price_kobo) : record.price+' testnet USDC';
const quotedPrice = record => record.price_kobo
  ? `<p>${formatNaira(record.price_kobo)} &rarr; ${record.price} testnet USDC</p><p>Fixed test rate: ${quoteRate}</p>`
  : '';
db.exec('CREATE TABLE IF NOT EXISTS cctp(session TEXT PRIMARY KEY, source TEXT UNIQUE NOT NULL, hash TEXT, envelope TEXT, prepared INTEGER)');
db.exec('CREATE TABLE IF NOT EXISTS shop_accounts(slug TEXT PRIMARY KEY, recipient TEXT NOT NULL, envelope TEXT NOT NULL, expires INTEGER NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS passkey_deployments(hash TEXT PRIMARY KEY, created INTEGER NOT NULL)');
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const amount = value => {
  if (typeof value !== 'string' || !/^\d{1,8}(\.\d{1,7})?$/.test(value)) return null;
  const [whole,fraction=''] = value.split('.');
  return BigInt(whole + fraction.padEnd(7,'0'));
};
function page(res, status, title, body) {
  res.writeHead(status, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self' https://soroban-testnet.stellar.org; form-action 'self'; frame-ancestors 'none'"});
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)} · Mimart</title><style>body{font:17px system-ui;max-width:42rem;margin:auto;padding:2rem;background:#1d0c17;color:#fff}a{color:#ffb9d0}label{display:block;margin:1rem 0}input,button{font:inherit;padding:.6rem;border-radius:.5rem}input{display:block;max-width:90%}.robin-answer{white-space:pre-wrap;overflow-wrap:anywhere}textarea{display:block;width:100%;max-width:100%;box-sizing:border-box;font:inherit;margin-top:.5rem;padding:.6rem;border-radius:.5rem}code{overflow-wrap:anywhere}dl label{margin:.65rem 0}dl input{box-sizing:border-box;width:100%;max-width:100%;font:15px monospace;background:#fff;color:#1d0c17}@media(min-width:900px){body{padding-top:4rem}}</style><main><a href="/">Mimart</a><h1>${escape(title)}</h1>${body}</main></html>`);
}
const redirect = (res, location) => res.writeHead(303,{Location:location}).end();
async function form(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8192) throw new Error('Body too large');
  }
  return new URLSearchParams(body);
}

const pendingScans = new Map();
async function recentPayments(account) {
  const existing = pendingScans.get(account);
  if (existing && Date.now() - existing.started < 5000) return existing.result;
  const result = (async () => {
    const response = await fetch(horizon+'/accounts/'+account+'/payments?order=desc&limit=200&join=transactions',
      {signal:AbortSignal.timeout(4500),redirect:'error'});
    if (!response.ok) throw new Error('Unable to read testnet payments');
    return (await response.json())._embedded.records;
  })();
  const scan = {started:Date.now(),result};
  pendingScans.set(account,scan);
  setTimeout(() => { if (pendingScans.get(account) === scan) pendingScans.delete(account); },5000).unref();
  return result;
}

export function matchesPayment(transaction, operations, checkout) {
  return transaction.successful === true && transaction.memo_type === 'text' && transaction.memo === checkout.id &&
    operations.some(op => op.type === 'payment' && op.to === checkout.recipient && op.asset_code === 'USDC' &&
      op.asset_issuer === issuer && amount(op.amount) === amount(checkout.price));
}

export const server = createServer(async (req,res) => {
  try {
    const path = new URL(req.url,'http://localhost').pathname;
    const post = req.method === 'POST';
    if (req.method === 'GET' && path === '/healthz') {
      db.prepare('SELECT 1').get();
      return res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'}).end('ok');
    }
    if (post && req.headers['sec-fetch-site'] === 'cross-site') return page(res,403,'Request rejected','');
    if (passkey && path === '/passkey-client.bundle.js') {
      return res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','X-Content-Type-Options':'nosniff'})
        .end(readFileSync(new URL('../dist/passkey-client.bundle.js',import.meta.url)));
    }
    if (passkey && (path === '/passkey' || path.startsWith('/passkey/'))) {
      if (req.headers.authorization !== 'Basic '+Buffer.from('seller:'+password).toString('base64')) {
        return res.writeHead(401,{'WWW-Authenticate':'Basic realm="Mimart sandbox"'}).end();
      }
      const json = (status, body) => res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));
      if (!post && path === '/passkey') return page(res,200,'Create a Stellar testnet account',`<form id="passkey" data-account-wasm="${passkey.accountWasm}" data-verifier="${passkey.verifier}"><label>Account label<input name="name" required maxlength="64" autocomplete="off"></label><button>Create passkey account</button></form><p id="passkey-status" role="status"></p><script src="/passkey-client.bundle.js" defer></script>`);
      if (post && path === '/passkey/deploy') {
        if (deploying || provisioningShop) return json(429,{message:'Another deployment is in progress.'});
        const count = db.prepare('SELECT count(*) AS total FROM passkey_deployments WHERE created>?').get(Date.now()-86400000).total;
        if (count>=12) return json(429,{message:'Today?s testnet deployment allowance is used.'});
        deploying = true;
        try {
          let raw = '';
          for await (const chunk of req) {
            raw += chunk;
            if (raw.length>16384) return json(413,{message:'Deployment payload is too large.'});
          }
          const operation = deploymentOperation(JSON.parse(raw),passkey);
          const hash = await sponsorDeployment(operation,passkey.key);
          db.prepare('INSERT OR IGNORE INTO passkey_deployments VALUES(?,?)').run(hash,Date.now());
          return json(202,{hash});
        } catch {
          return json(422,{message:'Could not sponsor this smart-account deployment. Check the testnet setup and try again.'});
        } finally {
          deploying = false;
        }
      }
      const match = path.match(/^\/passkey\/status\/([a-f0-9]{64})$/);
      if (!post && match && db.prepare('SELECT 1 FROM passkey_deployments WHERE hash=?').get(match[1])) {
        try { return json(200,await deploymentStatus(match[1])); }
        catch { return json(503,{message:'Stellar Testnet status is temporarily unavailable.'}); }
      }
      return json(404,{message:'Passkey route unavailable.'});
    }
    if (path === '/bridge.js' && bridge) {
      return res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','X-Content-Type-Options':'nosniff'})
        .end(readFileSync(new URL('./browser/bridge.js',import.meta.url)));
    }
    const deposit = bridge && path.match(/^\/checkout\/([a-f0-9]{24})\/sepolia$/);
    if (deposit) {
      const checkout = db.prepare('SELECT * FROM checkout WHERE id=?').get(deposit[1]);
      if (!checkout) return page(res,404,'Checkout unavailable','');
      const back = '/checkout/'+checkout.id;
      if (checkout.tx) return redirect(res,back);
      let plan;
      try { plan = bridge.depositPlan(checkout); }
      catch { return page(res,422,'Sepolia is unavailable for this checkout',`<p>Check the Stellar receiving account and USDC precision.</p><a href="${back}">Back to checkout</a>`); }
      if (post) {
        const hash = (await form(req)).get('hash')?.toLowerCase();
        if (!/^0x[a-f0-9]{64}$/.test(hash || '')) return page(res,400,'Invalid Sepolia transaction','');
        db.prepare('INSERT OR IGNORE INTO cctp(session,source) VALUES(?,?)').run(checkout.id,hash);
        if (db.prepare('SELECT source FROM cctp WHERE session=?').get(checkout.id)?.source !== hash) return page(res,409,'Transfer linked to another checkout or already started','');
        return redirect(res,path);
      }
      const depositRecord = db.prepare('SELECT * FROM cctp WHERE session=?').get(checkout.id);
      if (depositRecord) {
        let status = 'Waiting for Circle attestation and Stellar confirmation.';
        if (!mintInProgress && !provisioningShop) {
          mintInProgress = true;
          try {
            let {hash,envelope,prepared} = depositRecord;
            if (!hash) {
              const active = db.prepare('SELECT 1 FROM cctp JOIN checkout ON checkout.id=cctp.session WHERE checkout.tx IS NULL AND cctp.hash IS NOT NULL AND cctp.prepared>?').get(Date.now()-100000);
              const mint = !active && await bridge.prepareMint(checkout,depositRecord.source,relaySecret);
              if (mint) {
                ({hash,envelope} = mint);
                prepared = Date.now();
                db.prepare('UPDATE cctp SET hash=?,envelope=?,prepared=? WHERE session=?').run(hash,envelope,prepared,checkout.id);
              }
            }
            if (hash) {
              const result = await bridge.mintStatus(hash,envelope);
              if (result === 'SUCCESS') {
                db.prepare('UPDATE OR IGNORE checkout SET tx=? WHERE id=? AND tx IS NULL').run(hash,checkout.id);
                return redirect(res,back);
              }
              if (result === 'FAILED' || Date.now()-prepared>100000) db.prepare('UPDATE cctp SET hash=NULL,envelope=NULL,prepared=NULL WHERE session=?').run(checkout.id);
            }
          } catch {
            status = 'The transfer is pending. Check your source transaction and the shop USDC trustline while Mimart retries.';
          } finally {
            mintInProgress = false;
          }
        }
        res.setHeader('Refresh','10');
        return page(res,200,'Sepolia transfer pending',`<p>${status}</p><p>Source transaction <code>${depositRecord.source}</code></p>`);
      }
      try {
        const options = {signal:AbortSignal.timeout(4500),redirect:'error'};
        const [account, feeResponse] = await Promise.all([
          fetch(horizon+'/accounts/'+checkout.recipient,options),
          fetch('https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/0/27',options),
        ]);
        const fees = feeResponse.ok ? await feeResponse.json() : [];
        if (!Array.isArray(fees) || !fees.some(fee=>fee.finalityThreshold===2000 && fee.minimumFee===0)) {
          return page(res,503,'Sepolia route unavailable','Circle&#39;s zero-fee standard transfer quote is unavailable.');
        }
        const json = account.ok ? await account.json() : {};
        if (!json.balances?.some(line=>line.asset_code==='USDC' && line.asset_issuer===issuer && line.is_authorized)) {
          return page(res,422,'Shop cannot receive USDC yet','The shop needs an authorized Circle USDC trustline on Stellar Testnet.');
        }
      } catch {
        return page(res,503,'Unable to check the USDC trustline','Try again in a moment.');
      }
      const approval = escape(JSON.stringify(plan.approval));
      const burn = escape(JSON.stringify(plan.burn));
      return page(res,200,'Pay from Sepolia',`${quotedPrice(checkout)}<p>${checkout.price} testnet USDC will land in the shop&#39;s Stellar testnet account. Sepolia wallet approval and testnet gas are required.</p><form id="deposit" method="post" data-approval="${approval}" data-burn="${burn}"><input name="hash" type="hidden"><button id="send" type="button">Connect wallet and pay</button></form><p id="status" role="status"></p><script src="/bridge.js" defer></script>`);
    }
    const robinMatch = path.match(/^\/robin(?:\/([a-z0-9][a-z0-9-]{1,39}))?$/);
    if (robinMatch) {
      if (req.headers.authorization !== 'Basic '+Buffer.from('seller:'+password).toString('base64')) {
        return res.writeHead(401,{'WWW-Authenticate':'Basic realm="Mimart sandbox"'}).end();
      }
      if (!robinKey || !robinModel) return page(res,503,'Robin is unavailable','<p>Set a server API key and model to enable Robin.</p>');
      if (!robinMatch[1]) {
        const shops = db.prepare('SELECT slug,name FROM shops ORDER BY name').all();
        const links = shops.map(shop=>'<li><a href="/robin/'+escape(shop.slug)+'">'+escape(shop.name)+'</a></li>').join('');
        return page(res,200,'Robin',links ? '<p>Choose a shop.</p><ul>'+links+'</ul>' : '<p><a href="/setup">Create a shop</a> to get started.</p>');
      }
      const shop = db.prepare('SELECT * FROM shops WHERE slug=?').get(robinMatch[1]);
      if (!shop) return page(res,404,'Shop unavailable','');
      const title = 'Robin for '+shop.name;
      const askForm = '<p><a href="/robin">All shops</a> &middot; <a href="/shop/'+escape(shop.slug)+'">View storefront</a></p><form method="post"><label>Ask Robin about your shop<textarea name="question" maxlength="600" required rows="4" placeholder="How many checkouts have been confirmed?"></textarea></label><button>Ask Robin</button></form>';
      if (!post) return page(res,200,title,askForm);
      const question = readQuestion((await form(req)).get('question'));
      if (!question) return page(res,400,title,'<p>Enter a question of up to 600 characters.</p>'+askForm);
      const now = Date.now();
      if (now >= robinWindow) {
        robinWindow = now+60000;
        robinRequests = 0;
      }
      if (robinBusy || robinRequests>=6) return page(res,429,title,'<p>Robin is busy. Try again in a moment.</p>'+askForm);
      robinBusy = true;
      robinRequests++;
      try {
        const counts = db.prepare('SELECT count(*) total, count(tx) confirmed FROM checkout WHERE shop=?').get(shop.slug);
        const answer = await askRobin({key:robinKey,model:robinModel,question,shop:{
          name:shop.name,product:shop.product,listPrice:shownPrice(shop),
          testnetUSDCQuote:shop.price_kobo ? quoteUSDC(shop.price_kobo) : shop.price,
          quoteRate:shop.price_kobo ? quoteRate : null,
          checkoutSessions:counts.total,confirmedTestnetPayments:counts.confirmed,
        }});
        return page(res,200,title,'<h2>Your question</h2><p>'+escape(question)+'</p><h2>Robin</h2><p class="robin-answer">'+escape(answer)+'</p>'+askForm);
      } catch {
        return page(res,503,title,'<p>Robin could not answer right now. Try again shortly.</p>'+askForm);
      } finally {
        robinBusy = false;
      }
    }
    if (path === '/') return page(res,200,'Mimart storefronts','<p><a href="/setup">Create a shop</a></p>' + (robinKey && robinModel ? '<p><a href="/robin">Ask Robin</a></p>' : '') + (passkey ? '<p><a href="/passkey">Create a Stellar testnet account</a></p>' : ''));
    if (path === '/setup') {
      if (req.headers.authorization !== 'Basic '+Buffer.from('seller:'+password).toString('base64')) {
        return res.writeHead(401,{'WWW-Authenticate':'Basic realm="Mimart sandbox"'}).end();
      }
      if (!post) return page(res,200,'Create a shop','<form method="post"><label>Shop name<input name="name" required maxlength="80"></label><label>Shop address<input name="slug" pattern="[a-z0-9][a-z0-9-]{1,39}" required></label><label>Product name<input name="product" required maxlength="80"></label><label>Price in naira<input name="price" required inputmode="decimal" placeholder="3000"></label><button>Publish shop</button></form>');
      const fields = await form(req);
      const [slug,name,product,price] = ['slug','name','product','price'].map(key => fields.get(key)?.trim());
      const priceKobo = parseNaira(price);
      if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug || '') || !name || name.length>80 || !product || product.length>80 || !priceKobo) return page(res,400,'Check the shop details','<a href="/setup">Try again</a>');
      if (db.prepare('SELECT 1 FROM shops WHERE slug=?').get(slug)) {
        return page(res,409,'Shop address already in use','<a href="/setup">Choose another address</a>');
      }
      if (!shopAccounts || provisioningShop || deploying || mintInProgress) {
        return page(res,503,'Shop setup temporarily unavailable','<a href="/setup">Try setup again</a>');
      }
      provisioningShop = true;
      try {
        let account = db.prepare('SELECT * FROM shop_accounts WHERE slug=?').get(slug);
        if (!account) {
          account = await shopAccounts.prepare();
          db.prepare('INSERT INTO shop_accounts VALUES(?,?,?,?)').run(slug,account.recipient,account.envelope,account.expires);
        }
        const result = await shopAccounts.confirm(account);
        if (result !== 'ready') {
          if (result === 'expired') db.prepare('DELETE FROM shop_accounts WHERE slug=?').run(slug);
          return page(res,503,'Shop setup is pending','<p>Retry setup using the same shop address.</p><a href="/setup">Back to setup</a>');
        }
        db.exec('BEGIN');
        try {
          db.prepare('INSERT INTO shops(slug,name,product,price,recipient,price_kobo) VALUES(?,?,?,?,?,?)').run(slug,name,product,quoteUSDC(priceKobo),account.recipient,priceKobo.toString());
          db.prepare('DELETE FROM shop_accounts WHERE slug=?').run(slug);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return redirect(res,'/shop/'+slug);
      } finally {
        provisioningShop = false;
      }
    }
    const shopMatch = path.match(/^\/shop\/([a-z0-9-]+)$/);
    if (shopMatch) {
      const shop = db.prepare('SELECT * FROM shops WHERE slug=?').get(shopMatch[1]);
      if (!shop) return page(res,404,'Shop unavailable','');
      if (!post) return page(res,200,shop.name,`<h2>${escape(shop.product)}</h2><p>${escape(shownPrice(shop))}</p><form method="post"><button>Pay with testnet USDC</button></form>`);
      const id = randomBytes(12).toString('hex');
      const usdc = shop.price_kobo ? quoteUSDC(shop.price_kobo) : shop.price;
      db.prepare('INSERT INTO checkout(id,shop,product,price,recipient,price_kobo) VALUES(?,?,?,?,?,?)')
        .run(id,shop.slug,shop.product,usdc,shop.recipient || recipient,shop.price_kobo);
      return redirect(res,'/checkout/'+id);
    }
    const checkoutMatch = path.match(/^\/checkout\/([a-f0-9]{24})$/);
    if (checkoutMatch) {
      const checkout = db.prepare('SELECT * FROM checkout WHERE id=?').get(checkoutMatch[1]);
      if (!checkout) return page(res,404,'Checkout unavailable','');
      if (checkout.tx) return page(res,200,'Testnet payment confirmed',`<p>${escape(checkout.product)} &middot; ${checkout.price} testnet USDC</p>${quotedPrice(checkout)}<p>Transaction <code>${checkout.tx}</code></p><a href="/shop/${checkout.shop}">Back to shop</a>`);
      if (bridge && db.prepare('SELECT 1 FROM cctp WHERE session=?').get(checkout.id)) return redirect(res,path+'/sepolia');
      if (!post) {
        let status = 'Waiting for payment. This page checks Stellar Testnet every 8 seconds.';
        try {
          const operations = await recentPayments(checkout.recipient);
          const match = operations.find(op => /^[a-f0-9]{64}$/.test(op.transaction_hash) &&
            op.transaction?.hash === op.transaction_hash && matchesPayment(op.transaction,[op],checkout));
          if (match) {
            db.prepare('UPDATE OR IGNORE checkout SET tx=? WHERE id=? AND tx IS NULL').run(match.transaction_hash,checkout.id);
            if (db.prepare('SELECT tx FROM checkout WHERE id=?').get(checkout.id).tx) return redirect(res,path);
          }
        } catch {
          status = 'Stellar Testnet is temporarily unavailable. Checking again automatically.';
        }
        res.setHeader('Refresh','8');
        const wallet = 'web+stellar:pay?'+new URLSearchParams({
          destination:checkout.recipient,amount:checkout.price,asset_code:'USDC',asset_issuer:issuer,
          memo:checkout.id,memo_type:'MEMO_TEXT',network_passphrase:'Test SDF Network ; September 2015',
        });
        return page(res,200,'Pay with Stellar Testnet USDC',`${quotedPrice(checkout)}<p>${status}</p><p><a href="${escape(wallet)}">Open Stellar wallet</a></p><p>Send ${checkout.price} testnet USDC with the text memo below. These tokens have no monetary value.</p>${bridge ? `<p><a href="${path}/sepolia">Pay from Sepolia testnet</a></p>` : ''}<p>On desktop, use a compatible wallet handler or copy these fields into your Stellar testnet wallet.</p><dl><label>Recipient<input readonly value="${checkout.recipient}"></label><label>USDC issuer<input readonly value="${issuer}"></label><label>Text memo<input readonly value="${checkout.id}"></label><label>Amount<input readonly value="${checkout.price}"></label></dl><form method="post"><label>Transaction hash (optional fallback)<input name="hash" required pattern="[a-fA-F0-9]{64}" maxlength="64"></label><button>Verify payment</button></form>`);
      }
      const hash = (await form(req)).get('hash')?.trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(hash || '')) return page(res,400,'Enter a transaction hash',`<a href="${path}">Back to checkout</a>`);
      const [txResponse,opsResponse] = await Promise.all(['','/operations?limit=200'].map(suffix => fetch(horizon+'/transactions/'+hash+suffix,{signal:AbortSignal.timeout(7000),redirect:'error'})));
      if (txResponse.status === 404 || opsResponse.status === 404) return page(res,422,'Testnet transaction not found',`<a href="${path}">Back to checkout</a>`);
      if (!txResponse.ok || !opsResponse.ok) return page(res,503,'Stellar Testnet temporarily unavailable',`<a href="${path}">Back to checkout</a>`);
      const tx = await txResponse.json();
      const ops = await opsResponse.json();
      if (tx.hash !== hash || !matchesPayment(tx,ops._embedded.records,checkout)) return page(res,422,'Payment does not match this checkout',`<a href="${path}">Back to checkout</a>`);
      db.prepare('UPDATE OR IGNORE checkout SET tx=? WHERE id=? AND tx IS NULL').run(hash,checkout.id);
      if (!db.prepare('SELECT tx FROM checkout WHERE id=?').get(checkout.id).tx) return page(res,409,'Transaction already used','');
      return redirect(res,path);
    }
    return page(res,404,'Page unavailable','');
  } catch {
    return page(res,503,'Could not complete the request','<p>Try again in a moment.</p>');
  }
}).listen(Number(process.env.PORT || 3420),process.env.BIND_HOST || '127.0.0.1');
server.once('close',()=>db.close());
