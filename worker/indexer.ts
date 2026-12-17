import { readFileSync } from "node:fs";
import { parseAbi, type Address, type PublicClient } from "viem";

const events = parseAbi([
  "event InvoiceRegistered(bytes32 indexed invoiceId, uint256 amount)",
  "event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, uint256 amount)",
]);

export interface Database {
  query(sql: string, values?: unknown[]): Promise<{ rows: any[] }>;
}

export async function initialize(db: Database) {
  const schema = readFileSync(__dirname + "/schema.sql", "utf8");
  for (const statement of schema.split(";")) {
    if (statement.trim()) await db.query(statement);
  }
}

async function rewind(db: Database, ancestor: bigint, savedHash: string) {
  const boundary = [ancestor.toString()];
  await db.query("BEGIN");
  try {
    await db.query("LOCK TABLE rr_blocks IN SHARE ROW EXCLUSIVE MODE");
    const tip = await db.query("SELECT hash FROM rr_blocks ORDER BY height DESC LIMIT 1");
    if (tip.rows[0]?.hash !== savedHash) throw new Error("Checkpoint changed during recovery");
    // Keep the old branch for inspection without exposing it through rr_receipts.
    await db.query(
      `INSERT INTO rr_displaced_blocks (hash, height, parent_hash, events)
       SELECT b.hash, b.height, b.parent_hash,
              COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.log_index)
                       FILTER (WHERE e.log_index IS NOT NULL), '[]'::jsonb)
       FROM rr_blocks b LEFT JOIN rr_events e ON e.block_hash = b.hash
       WHERE b.height > $1 GROUP BY b.height
       ON CONFLICT (hash) DO NOTHING`, boundary
    );
    await db.query(
      "DELETE FROM rr_events WHERE block_hash IN (SELECT hash FROM rr_blocks WHERE height > $1)",
      boundary
    );
    await db.query("DELETE FROM rr_blocks WHERE height > $1", boundary);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function updateFinality(db: Database, client: PublicClient) {
  // Providers without a finalized tag can still support observed receipts.
  const boundary = await client.getBlock({ blockTag: "finalized" }).catch(() => null);
  if (!boundary?.hash || boundary.number == null) return;
  // If the worker trails finality, verify the indexed tip against the node.
  const tip = await db.query("SELECT height FROM rr_blocks ORDER BY height DESC LIMIT 1");
  if (!tip.rows.length) return;
  const height = BigInt(tip.rows[0].height);
  const anchor = height < boundary.number ? await client.getBlock({ blockNumber: height }) : boundary;
  await db.query(
    `UPDATE rr_blocks SET finalized = true
     WHERE NOT finalized AND height <= $1
       AND EXISTS (SELECT 1 FROM rr_blocks WHERE height = $1 AND hash = $2)`,
    [anchor.number.toString(), anchor.hash]
  );
}

export async function sync(db: Database, client: PublicClient, checkout: Address,
                           deployment: bigint, replayLast = false): Promise<bigint> {
  // A second branch change during backfill requires another tip check.
  for (let attempt = 0; attempt < 3; attempt++) {
    const head = await scan(db, client, checkout, deployment, replayLast);
    if (head !== undefined) return head;
  }
  throw new Error("Chain kept changing during reconciliation");
}

async function scan(db: Database, client: PublicClient, checkout: Address,
                    deployment: bigint, replayLast: boolean) {
  const chainId = await client.getChainId();
  const head = await client.getBlockNumber({ cacheTime: 0 });
  let { rows: [tip] } = await db.query("SELECT * FROM rr_blocks ORDER BY height DESC LIMIT 1");
  let height = deployment;
  let parent: string | undefined;
  if (tip) {
    const savedHash = tip.hash;
    if (Number(tip.chain_id) !== chainId || tip.checkout !== checkout.toLowerCase()) {
      throw new Error("Database belongs to another chain or checkout");
    }
    while (tip) {
      const number = BigInt(tip.height);
      if (number <= head && (await client.getBlock({ blockNumber: number })).hash === tip.hash) break;
      const previous = await db.query("SELECT * FROM rr_blocks WHERE height < $1 ORDER BY height DESC LIMIT 1", [tip.height]);
      tip = previous.rows[0];
    }
    if (tip?.hash !== savedHash) {
      await rewind(db, tip ? BigInt(tip.height) : deployment - 1n, savedHash);
    }
  }
  if (tip) {
    const saved = BigInt(tip.height);
    height = replayLast ? saved : saved + 1n;
    parent = replayLast ? tip.parent_hash : tip.hash;
  }

  for (; height <= head; height++) {
    const block = await client.getBlock({ blockNumber: height });
    if (parent && parent !== block.parentHash) return undefined;
    const logs = await client.getLogs({ address: checkout, blockHash: block.hash, events, strict: true });
    await db.query("BEGIN");
    try {
      // The highest committed block is the cursor, including blocks with no logs.
      const inserted = await db.query(
        `INSERT INTO rr_blocks (height, chain_id, checkout, hash, parent_hash)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (height) DO NOTHING RETURNING hash`,
        [height.toString(), chainId, checkout.toLowerCase(), block.hash, block.parentHash]
      );
      if (!inserted.rows.length) {
        const existing = await db.query("SELECT hash FROM rr_blocks WHERE height=$1", [height.toString()]);
        if (existing.rows[0]?.hash !== block.hash) throw new Error("Conflicting block at checkpoint");
      }
      for (const log of logs) {
        await db.query(
          `INSERT INTO rr_events (chain_id, block_hash, log_index, tx_hash, invoice_id, amount, kind, payer)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (chain_id, block_hash, log_index) DO NOTHING`,
          [chainId, block.hash, log.logIndex, log.transactionHash, log.args.invoiceId,
           log.args.amount.toString(), log.eventName, log.eventName === "InvoicePaid" ? log.args.payer : null]
        );
      }
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
    parent = block.hash;
  }
  return head;
}
