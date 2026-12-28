# Mimart testnet storefront

Mimart helps small merchants publish a storefront and accept USDC. This standalone
sandbox lets a seller publish one product, share a customer link, and check out
with Circle USDC on Stellar Testnet. Each shop can receive directly in its own
testnet account. Shops and checkout records use an isolated SQLite volume.

## Repository layout

- `src/server.mjs` serves the storefront, setup pages, and checkout.
- `src/pricing.mjs` calculates testnet USDC quotes from naira prices.
- `src/stellar/` handles receiving accounts, CCTP, and sponsored passkey deployments.
- `src/browser/` contains wallet and passkey interactions.
- `tests/` covers pricing, checkout matching, and sponsor authorization.
- `deploy/` contains the example HTTPS proxy configuration.

## How to run

1. Install Docker with Compose. Copy `.env.example` to `.env`.
2. Choose a sandbox admin password. Set a funded Stellar Testnet shop sponsor using `STELLAR_TESTNET_SHOP_SPONSOR` or the existing `STELLAR_TESTNET_PASSKEY_SPONSOR`. Set `STELLAR_TESTNET_RECIPIENT` to a valid Testnet address for legacy shops. Keep the filled environment file private.
3. Run this command from the repository root.

   ```sh
   docker compose --env-file .env -f compose.yml up --build
   ```

4. Open [Mimart sandbox](http://127.0.0.1:3420/setup). Sign in as `seller` with your
   sandbox admin password. Enter a shop name, address, product, and naira price.
   Publishing creates a dedicated Stellar Testnet account and an authorized Circle USDC trustline, then opens the customer storefront at `/shop/<address>`. Sellers do not enter a wallet address.
5. Select Pay with testnet USDC. Checkout quotes the naira price at a fixed test rate of ?1,500 per USDC and locks the exact amount for that checkout. For example, ?3,000 is 2.000000 USDC. Approve a testnet transfer in a compatible wallet, and return
   to the checkout page for automatic confirmation. The transaction hash is an
   optional fallback. Checkout checks the issuer, recipient, amount, and memo
   against Stellar Testnet Horizon and accepts each transaction only once.

Use testnet accounts and tokens throughout. The storefront listens on loopback
by default. Use HTTPS on a dedicated sandbox hostname if hosting remotely.

The normal Mimart storefront handles naira payments separately. This sandbox does not settle naira or exchange funds. The fixed test rate is a checkout quote, and has no connection to live FX. The same USDC quote applies to direct Stellar Testnet and the optional Sepolia route. The optional Robin assistant can explain checkout activity. It does not set prices or reconcile payments.

## What has been verified

| Feature | Local checks | On-chain or delivery status |
| --- | --- | --- |
| Shop setup and storefront | Authentication, publishing, storefront rendering, and checkout creation passed. | Two shops each created a distinct Stellar Testnet receiving account with a Circle USDC trustline. |
| Stellar USDC checkout | Automatic payment matching passed with mocked Horizon. | A successful transfer through this sandbox remains unverified. |
| Sepolia to Stellar | Amount precision, checkout binding, and fee validation passed. | A successful end-to-end CCTP transfer remains unverified. |
| Passkey account creation | Browser build, protected page, and deployment authorization guard passed. | A sponsored smart-account deployment succeeded using a virtual browser authenticator. Passkey checkout signing is unfinished. |
| Mimart email | The separate API uses the existing SMTP and OTP configuration. | Live email delivery remains unverified. Stellar confirmations are separate from Mimart email receipts. |

## Robin for sellers

Set `ANTHROPIC_API_KEY` and `ROBIN_MODEL` in the server's private environment file and restart the sandbox. Open `/robin` with the sandbox seller credentials and choose a shop. Robin sends the question and a limited snapshot of the selected shop's product, quoted price, and checkout counts to Anthropic. Avoid putting personal details or credentials in questions. Robin cannot change records or send payments. The provider call is tested with mock responses. A live reply requires a configured key and model.

## Stellar network identifiers

The sandbox uses these published dependencies on **Stellar Testnet**:

- Circle USDC issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
- Circle CCTP Forwarder `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ`

These identify Circle infrastructure. Mimart verified a separate sponsored smart-account deployment using a virtual browser authenticator. The test credential was temporary.

- [Mimart testnet smart account](https://stellar.expert/explorer/testnet/contract/CBHXRJ2SS6SSTGONET5REHHFVHQOQ6UU33OFHO3B4OJ4ZIDP5TYEO7GD)
- [Confirmed deployment transaction](https://stellar.expert/explorer/testnet/tx/e563fa853156963f7ce71241391acdd73200dcb04aa7d751364d02a992c0a070)

Automatic shop provisioning was verified on Stellar Testnet:

- [First receiving-account creation](https://stellar.expert/explorer/testnet/tx/5ddeab7c1d1db0fe2160a2b8fdad175cf9ea735461c19f3e6ebdce6d41e4004b)
- [Second receiving-account creation](https://stellar.expert/explorer/testnet/tx/aacb83e55057dfa7ed1a7e0cf833f539e483add54fd88e7117a346cbf21d57d0)

The sandbox sponsor funds each account's test XLM reserve and retains signing control. No shop private key is stored. A successful checkout through Mimart has yet to be verified on-chain.

## Local checks

With Node 24, run `npm ci` and `npm run build` from the repository root. Run
`node cctp.test.mjs` and `node passkey.test.mjs` to check transfer matching and
deployment authorization without submitting a transaction.

## Email OTP, invoices and receipts

Run the existing Mimart API in a separate Compose project to use its existing email
verification, invoice and receipt handlers. Create a dedicated environment file with
fresh DB_PASSWORD and APP_SECRET values, the existing Mimart MAIL_FROM, SMTP_HOST,
SMTP_PORT, SMTP_USER and SMTP_PASS values from your server secret configuration.
This uses the same sender for OTP, invoices and receipts. Keep the sandbox database
and application secret separate from production. Set PUBLIC_WEB_URL to
the address serving this sandbox's web app. Keep production payment credentials
out of this file.

From the repository root:

    docker compose --project-name mimart-mail-sandbox --env-file <mail-env> -f docker-compose.yml -f sandbox/compose.mail.yml up -d --build

Run the existing web app with API_URL=http://127.0.0.1:8280 and open /seller/start.
Use Create account to receive the email OTP. The regular invoice and payment receipt
screens use the same sandbox sender. The standalone Stellar storefront currently
retains checkout confirmations in SQLite and does not create records in this API.

## Sepolia USDC checkout

Set CCTP_STELLAR_TESTNET_RELAYER to the secret for a dedicated Stellar Testnet account
funded with test XLM. The shop account needs an authorized Circle Testnet USDC trustline.
Restart the storefront, then select Pay from Sepolia testnet at checkout. A Sepolia
browser wallet with test USDC and test ETH approves the exact amount and source
burn. Keep the payment page open while Circle attests and the server pays for the
Stellar mint and forward transaction. The payment is confirmed only after that
transaction succeeds on Stellar Testnet.

This checkout supports standard Sepolia transfers with zero USDC deducted from
the amount. Source test ETH for gas is still required. Pause this route if Circle
introduces a fee for that path. An interrupted wallet session can recover its
source hash from browser session storage on the same checkout page.

## Passkey smart accounts

The optional /passkey page creates a device passkey using Stellar Smart Account Kit
and submits the associated smart-account deployment through a Stellar Testnet sponsor.
Use a dedicated testnet sponsor funded with test XLM and configure:

- STELLAR_TESTNET_PASSKEY_SPONSOR
- STELLAR_TESTNET_ACCOUNT_WASM
- STELLAR_TESTNET_PASSKEY_VERIFIER

Use matching Testnet contract values from Stellar Smart Account Kit's deployment
documentation. Serve the page via HTTPS or localhost for WebAuthn. For a local setup, use http://localhost:3420/passkey so the browser sees a valid passkey domain. Open /passkey
and use the sandbox seller credentials. Choose an account label and complete the
device prompt. The page displays the contract address only after Stellar confirms
deployment. The endpoint accepts account deployments for the configured WASM and
caps sponsored submissions at 12 per day.

For a local Node run, install dependencies with npm ci and run npm run build
before running `npm start`. The Docker image builds the browser bundle automatically.
The account page provisions a separate Stellar account. It does not replace Mimart
email login or sign checkout payments.

## Run on a separate VPS

Use Docker Compose v2 and a dedicated HTTPS hostname. Keep the sandbox
credentials in a server-side .env file with restrictive permissions. Use a
different Testnet sponsor from production or other sandboxes.

From the repository directory on the VPS, start the service:

    docker compose --env-file .env up -d --build
    docker compose ps
    curl --fail http://127.0.0.1:3420/healthz

The container publishes only to the VPS loopback interface. If Caddy runs on
the host, add the example site block from `deploy/Caddyfile.example` to the existing Caddy configuration with
the sandbox HTTPS hostname and validate Caddy before reloading it. If Caddy runs
in a container, use a dedicated private Docker network and the storefront
service address in the reverse proxy upstream. Do not open port 3420 to the web.

Check /healthz over HTTPS, then open a storefront and test checkout. For a
reviewer who needs to publish a shop or create a passkey, share the sandbox
seller login privately. Browsing a published shop does not require that login.
Use only test data. A public HTTPS URL keeps passkeys on the hostname where
they were created.
