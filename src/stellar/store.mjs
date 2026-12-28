import { DatabaseSync } from 'node:sqlite';

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- One Stellar account per shop. ref is the shop's id where it is kept.
    CREATE TABLE IF NOT EXISTS accounts (
      ref TEXT PRIMARY KEY, address TEXT NOT NULL UNIQUE, envelope TEXT NOT NULL,
      expires INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0);
    -- sent_*: a payment this service submitted and is waiting on, because it
    -- can't carry the checkout's memo (a passkey or CCTP payment).
    CREATE TABLE IF NOT EXISTS checkouts (
      id TEXT PRIMARY KEY, recipient TEXT NOT NULL, kobo TEXT NOT NULL, usdc TEXT NOT NULL,
      created INTEGER NOT NULL, tx TEXT UNIQUE, method TEXT, payer TEXT, paid_at TEXT,
      sent_tx TEXT, sent_method TEXT, sent_payer TEXT);
    CREATE TABLE IF NOT EXISTS passkey_wallets (address TEXT PRIMARY KEY, created INTEGER NOT NULL);
    -- What a wallet was given to pay one checkout with, so it is given once.
    CREATE TABLE IF NOT EXISTS grants (checkout TEXT NOT NULL, wallet TEXT NOT NULL, tx TEXT, PRIMARY KEY (checkout, wallet));
    CREATE TABLE IF NOT EXISTS burns (
      checkout TEXT PRIMARY KEY, amount TEXT NOT NULL, max_fee TEXT NOT NULL,
      burn_tx TEXT UNIQUE, mint_tx TEXT, retry_at INTEGER, problem TEXT);`);
  return db;
}
