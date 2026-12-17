import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import type { Database } from "./indexer";

const root = resolve(__dirname, "..");
const assets = new Map([
  ["/", ["text/html", "preview/index.html"]],
  ["/style.css", ["text/css", "preview/style.css"]],
  ["/kitten.png", ["image/png", "preview/kitten.png"]],
  ["/checkout.js", ["text/javascript", "preview/checkout.js"]],
  ["/live.js", ["text/javascript", "preview/live.js"]],
  ["/ethers.js", ["text/javascript", "node_modules/ethers/dist/ethers.umd.min.js"]],
]);

export function checkoutServer(db: Database) {
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    if (req.method !== "GET") return res.writeHead(405).end();
    const path = req.url!.split("?")[0];
    try {
      const asset = assets.get(path);
      if (asset) {
        const [type, file] = asset;
        return res.writeHead(200, { "Content-Type": type }).end(readFileSync(resolve(root, file)));
      }
      const match = /^\/api\/receipts\/(0x[0-9a-fA-F]{64})$/.exec(path);
      if (!match) return res.writeHead(404).end();
      const { rows } = await db.query(
        `SELECT r.invoice_id, r.amount::text, r.status, r.tx_hash, b.chain_id::text, b.checkout
         FROM rr_receipts r JOIN rr_events e ON e.invoice_id = r.invoice_id
         JOIN rr_blocks b ON b.hash = e.block_hash
         WHERE e.kind = 'InvoiceRegistered' AND r.invoice_id = $1`,
        [match[1].toLowerCase()]
      );
      if (!rows.length) return res.writeHead(404).end();
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(rows[0]));
    } catch {
      res.writeHead(503).end();
    }
  });
}

if (require.main === module) {
  if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  checkoutServer(pool).listen(4173, "127.0.0.1", () => {
    console.log("Open http://127.0.0.1:4173/?invoice=<bytes32 invoice ID>");
  });
}
