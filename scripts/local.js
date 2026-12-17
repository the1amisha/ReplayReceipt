require("tsx/cjs");
const { ethers, network } = require("hardhat");
const { PGlite } = require("@electric-sql/pglite");
const { createPublicClient, custom } = require("viem");
const { setTimeout: delay } = require("node:timers/promises");
const { once } = require("node:events");
const { initialize, sync, updateFinality } = require("../worker/indexer.ts");
const { checkoutServer } = require("../worker/server.ts");

async function local() {
  const client = createPublicClient({ transport: custom(network.provider) });
  if (network.name !== "localhost" || await client.getChainId() !== 31337) {
    throw new Error("Start a local Hardhat node on chain 31337");
  }
  const [merchant, defaultBuyer] = await ethers.getSigners();
  const buyer = ethers.getAddress(process.env.BUYER_ADDRESS || defaultBuyer.address);
  if (buyer === merchant.address) throw new Error("Choose a separate buyer account");
  if (await ethers.provider.getBalance(buyer) === 0n) {
    await network.provider.send("hardhat_setBalance", [buyer, "0xDE0B6B3A7640000"]);
  }
  const token = await ethers.deployContract("TestUSDC", [buyer]);
  await token.waitForDeployment();
  const checkout = await ethers.deployContract("ReplayReceipt", [token.target, merchant.address]);
  const start = BigInt((await checkout.deploymentTransaction().wait()).blockNumber);
  const id = ethers.id("invoice-0042");
  await (await checkout.registerInvoice(id, 1_000_000)).wait();

  const db = new PGlite();
  await initialize(db);
  async function poll() {
    await sync(db, client, checkout.target, start);
    await updateFinality(db, client);
  }
  // PGlite shares one session, so serve reads only between worker transactions.
  let pending = poll();
  await pending;
  const server = checkoutServer({
    async query(sql, values) {
      await pending;
      return db.query(sql, values);
    }
  });
  server.listen(4173, "127.0.0.1", () => {
    console.log("Test buyer:", buyer);
    console.log("Checkout: http://127.0.0.1:4173/?invoice=" + id);
  });
  await once(server, "listening");
  while (server.listening) {
    await delay(2500);
    pending = poll();
    await pending;
  }
}

local().catch(error => {
  console.error(error);
  process.exit(1);
});
