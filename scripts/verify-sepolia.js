require("tsx/cjs");
const { createPublicClient, http } = require("viem");
const { PGlite } = require("@electric-sql/pglite");
const { setTimeout: delay } = require("node:timers/promises");
const { initialize, sync, updateFinality } = require("../worker/indexer.ts");
const assert = require("node:assert/strict");

const checkout = "0x7d6a53c5D92085e633B96eb36fB16dA34B646af8";
const invoice = "0x5ef1e689398502837428bc8465fb225fb6823bd0078b5fd3163a65ee9ec3f169";
const hash = "0x71933738a47c54b8be17c5225436b59d39ff2ca54a9e490c7c989ce4327f1d7d";
const client = createPublicClient({ transport: http("https://sepolia.base.org") });

async function verify() {
  assert.equal(await client.getChainId(), 84532);
  const payment = await client.getTransactionReceipt({ hash });
  assert.equal(payment.status, "success");
  const db = new PGlite();
  try {
    await initialize(db);
    // Replay just this invoice's deployment-to-payment interval.
    const replay = { ...client, getBlockNumber: async () => payment.blockNumber };
    await sync(db, replay, checkout, 72876562n);
    await sync(db, replay, checkout, 72876562n, true);
    const { rows } = await db.query("SELECT * FROM rr_receipts WHERE invoice_id = $1", [invoice]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].tx_hash, hash);
    assert.equal(BigInt(rows[0].amount), 1000000n);
    console.log("One indexed receipt after replay", rows[0]);
    for (;;) {
      const boundary = await client.getBlock({ blockTag: "finalized" });
      const current = await client.getBlock({ blockNumber: payment.blockNumber });
      assert.equal(current.hash, payment.blockHash);
      await updateFinality(db, client);
      const result = await db.query("SELECT status FROM rr_receipts WHERE invoice_id = $1", [invoice]);
      const status = result.rows[0].status;
      console.log(new Date().toISOString(), status, "finalized head", boundary.number.toString());
      if (status === "finalized" || !process.argv.includes("--wait")) break;
      await delay(45000);
    }
  } finally {
    await db.close();
  }
}

verify().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
