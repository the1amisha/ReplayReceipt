CREATE TABLE IF NOT EXISTS rr_blocks (
  height bigint PRIMARY KEY,
  chain_id bigint NOT NULL,
  checkout text NOT NULL,
  hash text UNIQUE NOT NULL,
  parent_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS rr_events (
  chain_id bigint NOT NULL,
  block_hash text NOT NULL REFERENCES rr_blocks(hash),
  log_index integer NOT NULL,
  tx_hash text NOT NULL,
  invoice_id text NOT NULL,
  amount numeric(78,0) NOT NULL,
  kind text NOT NULL CHECK (kind IN ('InvoiceRegistered', 'InvoicePaid')),
  payer text,
  PRIMARY KEY (chain_id, block_hash, log_index),
  UNIQUE (invoice_id, kind)
);

CREATE TABLE IF NOT EXISTS rr_displaced_blocks (
  hash text PRIMARY KEY,
  height bigint NOT NULL,
  parent_hash text NOT NULL,
  events jsonb NOT NULL,
  displaced_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rr_events_block ON rr_events(block_hash);

ALTER TABLE rr_blocks ADD COLUMN IF NOT EXISTS finalized boolean NOT NULL DEFAULT false;

CREATE OR REPLACE VIEW rr_receipts AS
SELECT registration.invoice_id, registration.amount, payment.tx_hash, payment.payer,
       CASE WHEN payment.tx_hash IS NULL THEN 'unpaid'
            WHEN paid_block.finalized THEN 'finalized' ELSE 'observed' END AS status
FROM rr_events registration
LEFT JOIN rr_events payment ON payment.invoice_id = registration.invoice_id
  AND payment.kind = 'InvoicePaid'
LEFT JOIN rr_blocks paid_block ON paid_block.hash = payment.block_hash
WHERE registration.kind = 'InvoiceRegistered';
