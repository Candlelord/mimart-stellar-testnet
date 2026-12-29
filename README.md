# Mimart on Stellar testnet

Mimart is for people who sell through WhatsApp and Instagram in Nigeria. A seller opens a shop in under a minute, prices in naira, and gets paid in USDC on Stellar. Nobody has to know what a trustline, a sequence number or a gas fee is.

This repository is the Stellar version, on its own: shops, checkout, the seller's page and Robin, an assistant that answers questions about the shop. Everything runs on test networks, and the money has no value.

## Run it

You need Docker, and nothing else. There are no keys or accounts to set up.

```sh
docker compose up --build
```

Open http://localhost:3420. Use `localhost`, not `127.0.0.1`: passkeys need a real hostname.

Or with Node 24:

```sh
npm ci --ignore-scripts
npm run build
npm start
```

On its first start the server makes its own testnet account, gets test XLM from Friendbot, and buys test USDC on the testnet exchange. That takes about 20 seconds.

## Try it in two minutes

1. Choose **Try the demo shop**, pick a product, type a name and press **Buy**.
2. Choose **Test wallet** and press **Pay**. In about 10 seconds you get a receipt that links to the transaction.
3. Buy again with **Passkey**. Your fingerprint, face or screen lock opens a smart wallet and signs the payment. There is no seed phrase and no extension.
4. Choose **Open a shop** from the start page, add a photo and a price, and sell something yourself. Your shop's own Stellar account is on its page.

## Ways to pay

| Way | What happens on Stellar |
| --- | --- |
| Test wallet | The server makes a new account for this one payment, funds it from Friendbot, and swaps its test XLM for the exact USDC on the way to the shop. For trying things without a wallet. |
| Passkey | A smart account, controlled by a WebAuthn passkey, signs a USDC `transfer` call. The server pays the fee, so the buyer never needs XLM. |
| Freighter | The buyer signs one payment in the Freighter extension. If they hold only XLM, a path payment buys the exact USDC in the same transaction. |
| USDC on Ethereum | The buyer burns USDC on Sepolia with Circle's CCTP. The server relays Circle's proof, and `mint_and_forward` pays the shop on Stellar. |
| Send it yourself | An address, a memo and an amount, for any testnet wallet. |

## How it works

```
buyer's browser ──► Mimart server (one Node process, one SQLite file)
  signs payments        ├─ sponsor account: opens shop accounts, pays fees
  with its own wallet   ├─ watches the ledger for each order's payment
                        └─ relays CCTP messages
                                │
        Horizon · Soroban RPC · Circle's attestation service
```

- **A shop's account.** One transaction creates the account, adds its USDC trustline, and hands signing to the sponsor. The shop's own key is thrown away, so there is no secret to leak or lose.
- **Naira to USDC.** The test rate is fixed at ₦1,500 to 1 USDC. Amounts are whole numbers of kobo and micro-USDC, rounded up, and fixed when the order is made.
- **Knowing it was paid.** An order is paid only when a successful transaction moved the exact amount of Circle's USDC to that shop, with that order's memo. Passkey calls and CCTP messages are tied to their order in the same strict way. A transaction can pay one order, once.
- **What the server will sign.** It pays for a passkey call only after checking that it is a USDC `transfer` of the exact amount to the exact shop, signed by the wallet. It opens only one known smart-wallet contract.
- **Testnet only.** Network addresses are fixed in [`network.mjs`](src/stellar/network.mjs). No setting can point this at real money.

| Path | What is there |
| --- | --- |
| [`src/server.mjs`](src/server.mjs) | Pages, forms and sign-in |
| [`src/shops.mjs`](src/shops.mjs) | Shops, products and orders |
| [`src/robin.mjs`](src/robin.mjs) | The assistant |
| [`src/stellar/`](src/stellar) | Accounts, payments, passkeys and CCTP |
| [`client/`](client) | Browser code: checkout and wallets |
| [`tests/`](tests) | Tests, with no network needed |

## Robin

Put an Anthropic API key in `.env` (see [`.env.example`](.env.example)) and restart. Robin then answers from the shop's products, orders and payments. It can read, and it can't change anything or move money. Buyers' names are never sent to it.

## Proof on testnet

These payments were made through this code on 28 December 2026. Open any of them on Stellar Expert.

| What | Transaction |
| --- | --- |
| Test wallet | [`68d41156…`](https://stellar.expert/explorer/testnet/tx/68d41156f37a04542195b4372ac79121601d6004ce47bf9c27c09fab7b1d5184) |
| Passkey, first payment | [`b92a797f…`](https://stellar.expert/explorer/testnet/tx/b92a797fdf6a884ff9baa2eaf03b49f6cd79768feb7e2ce04e275347e8238ebb) |
| Passkey, same wallet again | [`52fd62e7…`](https://stellar.expert/explorer/testnet/tx/52fd62e763d6c0faa2532fe77798878dae13a5f9b2f2e4295c191c23dc7e9599) |
| Signed the way Freighter does | [`d6636cf3…`](https://stellar.expert/explorer/testnet/tx/d6636cf345a120141585b6deeb8b9041804d106f22f10ddcb6e9b160c5fe7e7d) |
| Sent by hand with a memo | [`f0a73eb4…`](https://stellar.expert/explorer/testnet/tx/f0a73eb45045adbd6bdf40adea38a85094841021c7b35c9b2ee4c286f6111a57) |

The payment in our demo video was made on [mimart.shop](https://mimart.shop) with a test wallet on 29 December 2026: 1 test USDC, for a ₦1,500 order. Its transaction is [`11c85fa02dc50c73ebbb7695db94c3bf2cd87fdd5d71590c319e65e11659b4d8`](https://stellar.expert/explorer/testnet/tx/11c85fa02dc50c73ebbb7695db94c3bf2cd87fdd5d71590c319e65e11659b4d8).

The shop paid in the first three is [`GDDKM42M…`](https://stellar.expert/explorer/testnet/account/GDDKM42MATPSPALENL2SADQK3X64RVG42YBZ3PBRW2WU4KW4VNYR7EX3).

What they don't prove:

- The passkey payments used Chrome's virtual authenticator, not a person's finger.
- The Freighter payment was signed by a test key through the same server steps. The extension itself was not driven.
- A whole CCTP payment has not been made here yet, because it needs a wallet with Sepolia USDC and ETH. The live fee quote works, and the check that reads a CCTP payment accepted five real Sepolia to Stellar transfers made by other people.

## Contracts it uses

| What | Testnet address |
| --- | --- |
| Circle USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| Circle USDC token contract, called by passkey payments | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |
| Circle CCTP forwarder | `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` |
| Passkey verifier (OpenZeppelin, by Smart Account Kit) | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| Smart wallet code hash | `1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a` |

## A contract we deployed

On 28 December 2026 we deployed a passkey-controlled smart account on Stellar testnet, using a temporary test passkey.

| What | On testnet |
| --- | --- |
| Contract address | [`CBHXRJ2SS6SSTGONET5REHHFVHQOQ6UU33OFHO3B4OJ4ZIDP5TYEO7GD`](https://stellar.expert/explorer/testnet/contract/CBHXRJ2SS6SSTGONET5REHHFVHQOQ6UU33OFHO3B4OJ4ZIDP5TYEO7GD) |
| Deployment transaction | [`e563fa853156963f7ce71241391acdd73200dcb04aa7d751364d02a992c0a070`](https://stellar.expert/explorer/testnet/tx/e563fa853156963f7ce71241391acdd73200dcb04aa7d751364d02a992c0a070) |

It proves the deployment only, not a payment. It runs OpenZeppelin's v0.8.0 smart account code. The wallets this repository opens use the code hash listed above.

## Put it online

Run `docker compose up -d --build` on a server, and put HTTPS in front of it. [`deploy/Caddyfile.example`](deploy/Caddyfile.example) does that with Caddy. Set `SECURE_COOKIES=true`. A seller is known by a cookie in the browser that opened the shop, so there is no password, and no way back in from another device.

## Tests

```sh
npm test
```

[MIT licence](LICENSE)
