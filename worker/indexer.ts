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

export async function sync(db: Database, client: PublicClient, checkout: Address,
                           deployment: bigint, replayLast = false) {
  const chainId = await client.getChainId();
  const head = await client.getBlockNumber({ cacheTime: 0 });
  const { rows: [tip] } = await db.query("SELECT * FROM rr_blocks ORDER BY height DESC LIMIT 1");
  let height = deployment;
  let parent: string | undefined;
  if (tip) {
    const saved = BigInt(tip.height);
    if (Number(tip.chain_id) !== chainId || tip.checkout !== checkout.toLowerCase()) {
      throw new Error("Database belongs to another chain or checkout");
    }
    if (saved > head || (await client.getBlock({ blockNumber: saved })).hash !== tip.hash) {
      throw new Error("Checkpoint displaced. Reconciliation required");
    }
    height = replayLast ? saved : saved + 1n;
    parent = replayLast ? tip.parent_hash : tip.hash;
  }

  for (; height <= head; height++) {
    const block = await client.getBlock({ blockNumber: height });
    if (parent && parent !== block.parentHash) throw new Error("Parent hash mismatch");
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
