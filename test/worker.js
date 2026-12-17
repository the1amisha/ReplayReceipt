require("tsx/cjs");
const { initialize, sync } = require("../worker/indexer.ts");
const { PGlite } = require("@electric-sql/pglite");
const { createPublicClient, custom } = require("viem");
const { ethers, network } = require("hardhat");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

describe("Durable receipts", function () {
  this.timeout(90000);

  it("recovers after a failed write and counts one payment across restart and replay", async function () {
    const [merchant, buyer] = await ethers.getSigners();
    const token = await ethers.deployContract("TestUSDC", [buyer.address]);
    const checkout = await ethers.deployContract("ReplayReceipt", [token.target, merchant.address]);
    const deployment = BigInt((await checkout.deploymentTransaction().wait()).blockNumber);
    const id = ethers.id("worker-001");
    await checkout.registerInvoice(id, 1_000_000);
    await token.connect(buyer).approve(checkout.target, 1_000_000);
    const client = createPublicClient({ transport: custom(network.provider) });
    const directory = await mkdtemp(join(tmpdir(), "rr-test-"));
    let db = new PGlite(directory);
    const scan = (replay = false) => sync(db, client, checkout.target, deployment, replay);
    const receipts = async () => (await db.query("SELECT * FROM rr_receipts")).rows;
    try {
      await initialize(db);
      const checkpoint = await scan();
      assert.equal((await receipts())[0].status, "unpaid");
      await db.close();

      const payment = await (await checkout.connect(buyer).pay(id)).wait();
      db = new PGlite(directory);
      await initialize(db);
      await db.exec("ALTER TABLE rr_events ADD CONSTRAINT simulate_failure CHECK (kind <> 'InvoicePaid')");
      await assert.rejects(scan(), /simulate_failure/);
      const result = await db.query("SELECT max(height) AS tip FROM rr_blocks");
      assert.equal(BigInt(result.rows[0].tip), checkpoint);
      assert.equal((await receipts())[0].status, "unpaid");
      await db.exec("ALTER TABLE rr_events DROP CONSTRAINT simulate_failure");
      await scan();
      await db.close();

      db = new PGlite(directory);
      await scan();
      await scan(true);
      const rows = await receipts();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, "observed");
      assert.equal(rows[0].tx_hash, payment.hash);
      assert.equal(String(rows[0].amount), "1000000");
      const events = await db.query("SELECT * FROM rr_events WHERE kind = 'InvoicePaid'");
      assert.equal(events.rows.length, 1);
      assert.equal(events.rows[0].block_hash, payment.blockHash);
      await network.provider.send("evm_mine");
      await scan();
      const blocks = await db.query("SELECT height FROM rr_blocks ORDER BY height DESC LIMIT 1");
      assert.equal(Number(blocks.rows[0].height), payment.blockNumber + 1);
    } finally {
      await db.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
