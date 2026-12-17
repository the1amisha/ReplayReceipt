import { Client } from "pg";
import { createPublicClient, getAddress, http } from "viem";
import { setTimeout as delay } from "node:timers/promises";
import { initialize, sync, updateFinality } from "./indexer";

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error("Missing " + key);
  return value;
}

async function main() {
  const checkout = getAddress(required("CHECKOUT_ADDRESS"));
  const deployment = BigInt(required("DEPLOYMENT_BLOCK"));
  if (deployment < 0n) throw new Error("Invalid deployment block");
  const client = createPublicClient({ transport: http(required("RPC_URL")) });
  const db = new Client({ connectionString: required("DATABASE_URL") });
  await db.connect();
  try {
    await initialize(db);
    do {
      const head = await sync(db, client, checkout, deployment, process.argv.includes("--replay-last"));
      await updateFinality(db, client);
      console.log("Checked chain through block", head.toString());
      if (process.argv.includes("--once") || process.argv.includes("--replay-last")) break;
      await delay(3000);
    } while (true);
  } finally {
    await db.end();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
