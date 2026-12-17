require("tsx/cjs");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { once } = require("node:events");
const { PGlite } = require("@electric-sql/pglite");
const { ethers, network } = require("hardhat");
const { createPublicClient, custom } = require("viem");
const { initialize, sync, updateFinality } = require("../worker/indexer.ts");
const { checkoutServer } = require("../worker/server.ts");

describe("Live checkout", function () {
  this.timeout(120000);

  it("pays through a browser provider, rolls back and finalizes only the matching replacement", async function () {
    const [merchant, buyer] = await ethers.getSigners();
    const token = await ethers.deployContract("TestUSDC", [buyer.address]);
    const checkout = await ethers.deployContract("ReplayReceipt", [token.target, merchant.address]);
    const start = BigInt((await checkout.deploymentTransaction().wait()).blockNumber);
    const id = ethers.id("live-invoice");
    await checkout.registerInvoice(id, 1_234_567);
    const client = createPublicClient({ transport: custom(network.provider) });
    const db = new PGlite();
    const server = checkoutServer(db);
    const scan = () => sync(db, client, checkout.target, start);
    try {
      await initialize(db);
      await scan();
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const base = "http://127.0.0.1:" + server.address().port;
      const get = path => fetch(base + path);
      assert.equal((await get("/api/receipts/" + ethers.id("unknown"))).status, 404);
      const elements = {};
      const document = {
        querySelector(key) {
          return elements[key] ??= { firstChild: {}, lastChild: {}, after() {} };
        },
        querySelectorAll() { return [{}, {}, {}]; },
        createElement() { return {}; },
        head: { append() {} }
      };
      const ethereum = {
        request({ method, params }) {
          if (["eth_requestAccounts", "eth_accounts"].includes(method)) return Promise.resolve([buyer.address]);
          return network.provider.send(method, params || []);
        }
      };
      const context = vm.createContext({
        document, window: { ethereum }, ethers, location: new URL(base + "/?invoice=" + id),
        URLSearchParams, AbortSignal, fetch: get, setTimeout() {}
      });
      for (const path of ["/checkout.js", "/live.js"]) {
        vm.runInContext(await (await get(path)).text(), context);
      }
      await context.refresh();
      const action = elements["#action"];
      const status = elements["#status"];
      assert.equal(status.textContent, "Unpaid");
      assert.equal(elements[".total strong"].textContent, "1.234567 USDC");
      await action.onclick();
      assert.match(action.textContent, /Approve/);
      await action.onclick();
      assert.equal(await token.allowance(buyer.address, checkout.target), 1_234_567n);
      const snapshot = await network.provider.send("evm_snapshot");
      await action.onclick();
      await scan();
      await context.refresh();
      assert.equal(status.textContent, "Observed");
      assert.equal(action.disabled, true);

      await network.provider.send("evm_revert", [snapshot]);
      await network.provider.send("evm_mine");
      await scan();
      await context.refresh();
      assert.equal(status.textContent, "Unpaid");
      assert.equal(action.disabled, false);
      await checkout.connect(buyer).pay(id);
      await scan();
      const head = await client.getBlock();
      await updateFinality(db, { getBlock: async () => { throw new Error("Unsupported"); } });
      await updateFinality(db, { getBlock: async () => ({ ...head, hash: ethers.ZeroHash }) });
      await context.refresh();
      assert.equal(status.textContent, "Observed");
      await updateFinality(db, { getBlock: async options => {
        assert.equal(options.blockTag, "finalized");
        return head;
      } });
      await context.refresh();
      assert.equal(status.textContent, "Finalized");
      assert.equal(await token.balanceOf(merchant.address), 1_234_567n);
    } finally {
      server.close();
      await db.close();
    }
  });
});
