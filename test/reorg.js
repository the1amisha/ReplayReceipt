require("tsx/cjs");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ethers, network } = require("hardhat");
const { createPublicClient, custom } = require("viem");
const { PGlite } = require("@electric-sql/pglite");
const { initialize, sync } = require("../worker/indexer.ts");

describe("ReplayReceipt branch replacement", function () {
  this.timeout(120000);

  for (const offline of [false, true]) {
    const scenario = offline ? "recovers a shorter chain on restart" : "detects a new hash at the same height";
    it(scenario, async function () {
      const [merchant, alice, bob] = await ethers.getSigners();
      const amount = 1_000_000n;
      const id = ethers.id("demo-invoice");
      const token = await ethers.deployContract("TestUSDC", [alice.address]);
      const checkout = await ethers.deployContract("ReplayReceipt", [token.target, merchant.address]);
      const deployment = BigInt((await checkout.deploymentTransaction().wait()).blockNumber);
      await token.connect(alice).transfer(bob.address, amount);
      await checkout.registerInvoice(id, amount);
      for (const buyer of [alice, bob]) {
        await token.connect(buyer).approve(checkout.target, amount);
      }

      const directory = await mkdtemp(join(tmpdir(), "rr-reorg-"));
      let db = new PGlite(directory);
      const client = createPublicClient({ transport: custom(network.provider) });
      const scan = (replay = false) => sync(db, client, checkout.target, deployment, replay);
      const receipt = async () => (await db.query("SELECT * FROM rr_receipts")).rows[0];
      const mine = () => network.provider.send("evm_mine");
      try {
        await initialize(db);
        const snapshot = await network.provider.send("evm_snapshot");
        const original = await (await checkout.connect(alice).pay(id)).wait();
        if (offline) {
          await mine();
          await mine();
        }
        await scan();
        assert.equal((await receipt()).tx_hash, original.hash);
        assert.equal((await receipt()).status, "observed");
        console.log("    Alice observed in", original.blockHash);
        if (offline) await db.close();

        assert.equal(await network.provider.send("evm_revert", [snapshot]), true);
        await mine();
        const empty = await client.getBlock({ blockNumber: BigInt(original.blockNumber) });
        assert.notEqual(empty.hash, original.blockHash);
        if (!offline) {
          await scan();
          assert.equal((await receipt()).status, "unpaid");
          assert.equal((await receipt()).tx_hash, null);
          assert.equal(await token.balanceOf(merchant.address), 0n);
          console.log("    Invoice unpaid after replacement by", empty.hash);
          await db.close();
        }

        const replacement = await (await checkout.connect(bob).pay(id)).wait();
        db = new PGlite(directory);
        await initialize(db);
        await scan();
        await scan(true);
        const active = await db.query("SELECT * FROM rr_events WHERE kind = 'InvoicePaid'");
        assert.equal(active.rows.length, 1);
        assert.equal(active.rows[0].tx_hash, replacement.hash);
        assert.equal(active.rows[0].payer.toLowerCase(), bob.address.toLowerCase());
        assert.equal(BigInt(active.rows[0].amount), amount);
        assert.equal((await receipt()).status, "observed");
        assert.equal((await receipt()).tx_hash, replacement.hash);
        assert.equal(await token.balanceOf(merchant.address), amount);
        const cursor = await db.query("SELECT hash FROM rr_blocks ORDER BY height DESC LIMIT 1");
        assert.equal(cursor.rows[0].hash, replacement.blockHash);
        const archive = await db.query("SELECT hash, events FROM rr_displaced_blocks ORDER BY height");
        assert.equal(archive.rows.length, offline ? 3 : 1);
        assert.equal(archive.rows[0].hash, original.blockHash);
        assert.equal(archive.rows[0].events[0].tx_hash, original.hash);
        console.log("    Restart and replay verified: one Bob payment, 1 test USDC", replacement.hash);
      } finally {
        await db.close();
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});
