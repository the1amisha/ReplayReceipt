# ReplayReceipt

## Website source

The [public checkout](docs/index.html), [merchant dashboard](docs/merchant.html), and [interactive demo](docs/demo.html) live in `docs/`. Publish this folder from the `main` branch with GitHub Pages. The hosted checkout reads Base Sepolia directly. The local checkout in `preview/` uses the receipt API backed by the reconciliation worker.

## Public Base Sepolia payment

On 17 December 2026, ReplayReceipt forwarded **1.00 test USDC** to the merchant in block **72,876,606**. The buyer's balance went from 20 to 19 test USDC and the merchant's from 0 to 1. [Payment and transfer logs](https://base-sepolia.blockscout.com/tx/0x71933738a47c54b8be17c5225436b59d39ff2ca54a9e490c7c989ce4327f1d7d)

| Step | Public evidence |
| --- | --- |
| Checkout | [Contract](https://base-sepolia.blockscout.com/address/0x7d6a53c5D92085e633B96eb36fB16dA34B646af8) deployed in [block 72,876,562](https://base-sepolia.blockscout.com/tx/0x889402f6e2d77a0e51627d961906af96c3a1c3693e381c32f5e64c4a5ad80905) |
| Invoice | [Registration](https://base-sepolia.blockscout.com/tx/0x9e148e7e9c1e7048ad68f0b7f23ff59017ce68169185f98da3c1aede9179e700) for `0x5ef1e689398502837428bc8465fb225fb6823bd0078b5fd3163a65ee9ec3f169` |
| Allowance | [Buyer approval](https://base-sepolia.blockscout.com/tx/0x01c440403043d8a031a3eaf8a1ddb91099d027d495b3962db6bd9360e6b3c943) |
| Observed | At 08:48:00 UTC, the worker returned one receipt after replay. The finalized head was 72,871,940. |
| Finalized | At 09:07:41 UTC, the finalized head reached 72,877,480. The worker verified the payment block hash and marked the receipt finalized. |

After `npm ci`, run `node scripts/verify-sepolia.js` to replay the public blocks into a temporary PGlite database and check the receipt against the finalized chain. This read-only check requires network access and no wallet. The original payment used the [deployment script](scripts/sepolia.js).

## Run the first local payment

With Node.js 22 LTS and npm installed, run `npm ci` and then `npm test` in this directory. Hardhat starts an isolated local EVM, compiles the checkout with the pinned Solidity compiler, and runs a one-USDC payment plus failure cases. The tests use disposable local accounts. See [the checkout contract](contracts/ReplayReceipt.sol) and [the runnable payment examples](test/checkout.js).

## Open the wallet checkout

After `npm ci`, run `npx hardhat node --hostname 127.0.0.1` in one terminal. In a second PowerShell terminal, set `$env:BUYER_ADDRESS` to your test wallet's public address, then run `npm run checkout:local`. Without that variable, the second Hardhat account receives the tokens.

Open the printed invoice link in a wallet-enabled browser. Select the local network at `http://127.0.0.1:8545` with chain ID 31337 and symbol ETH. Connect the funded account, approve 1 test USDC and pay. This command creates a fresh contract and temporary PGlite database on each launch. Stop both processes with Ctrl+C. The [offline preview](preview/index.html) still simulates the flow when opened as a file.

For a persistent setup, start the worker below and run `npm run checkout` in a second terminal with the same DATABASE_URL. Open `http://127.0.0.1:4173/?invoice=<id>` using a registered 0x-prefixed 32-byte ID. The [checkout](preview/live.js) polls `GET /api/receipts/<id>` every three seconds. The [read API](worker/server.ts) returns the invoice ID, exact base-unit amount as a string, status, transaction hash, chain ID and checkout address. The wallet signs on Hardhat or Base Sepolia. The page reads the token address from the checkout contract.

## Index payments with the TypeScript worker

`npm test` also runs the [restart test](test/worker.js) using Hardhat and a temporary disk-backed PostgreSQL database (PGlite). It closes the database, pays while indexing is offline, forces a failed SQL write, retries and replays the payment block. The expected result is one observed receipt.

For a running chain, set these environment variables in your shell and run `npm run worker`.

| Variable | Value |
| --- | --- |
| DATABASE_URL | PostgreSQL connection URL for a clean database dedicated to one checkout |
| RPC_URL | HTTP endpoint supporting log queries by block hash |
| CHECKOUT_ADDRESS | Deployed ReplayReceipt contract address |
| DEPLOYMENT_BLOCK | Block number where the checkout was deployed |

Use `npm run worker -- --once` to catch up and exit or `npm run worker -- --replay-last` to include the last saved block. Run `SELECT * FROM rr_receipts;` in PostgreSQL to inspect the invoice amount in base units, status, payer and transaction hash.

The [indexer](worker/indexer.ts) commits each block with its events. The highest committed height and hash serve as the checkpoint. The [receipt view](worker/schema.sql) derives unpaid and observed status from registered invoices and payments. When a block disappears or its hash changes, the worker walks back to the last matching block. One SQL transaction archives the displaced blocks and events in `rr_displaced_blocks` and removes them from the active history. This rewinds the checkpoint and updates the receipt view together. The worker then scans the replacement branch. After every scan the worker reads the RPC finalized block. The worker verifies the hash at the lower of the indexed and finalized heights before finalizing covered payments. Missing or conflicting data leaves provisional payments observed.

See the [seven system design diagrams](diagrams.md) for the checkout, receipt lifecycle and recovery workflow.

ReplayReceipt is a single-merchant USDC checkout with a local Hardhat deployment and a verified Base Sepolia payment. Its central question is simple. If a payment disappears from the chain after the checkout has shown it, can the receipt correct itself and survive a worker restart?

## Feasibility

**Buildable as a solo testnet portfolio project.** Circle lists a Base Sepolia USDC deployment, Base documents the distinction between inclusion and finality, and Hardhat supplies a controlled local chain. The main implementation risk is keeping PostgreSQL consistent with the chain during recovery. Prove that behavior before polishing checkout. [Circle token addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses) · [Base finality](https://docs.base.org/specifications/transactions/transaction-finality)

## Build sequence

| Milestone | What to implement | Done when |
|---|---|---|
| 1. Local payment | Start the Hardhat local chain. Deploy a six-decimal test token and a Solidity checkout with a fixed merchant and token. Only the merchant can register an invoice ID and amount. The buyer approves that amount and calls pay(invoiceId). Mark the invoice paid, use SafeERC20 to transfer the exact amount directly to the merchant, then emit InvoicePaid with ID, payer and amount. | A 1 USDC invoice credits the merchant 1,000,000 base units and emits one event. A second payment or failed transfer produces no additional credit. |
| 2. Durable receipt | Write a single TypeScript worker using viem. Scan from the deployment block, including empty blocks. Store block height, hash and parent hash. Key each event by chain ID, block hash and log index. Commit each block, its events, invoice status and the cursor in one SQL transaction. | Stop and restart the worker, then rescan the last block. One payment still appears. |
| 3. Recovery | At startup and each poll, compare the saved tip with the canonical block at that height, even if the height has stayed the same or fallen. On mismatch, walk back to the common ancestor. Atomically retire displaced blocks and receipts, recompute affected invoice states and rewind the cursor. Resume scanning with parent-hash checks. | The local demo below passes twice from a clean fixture. |
| 4. Finality and checkout | Expose invoice amount, status and current transaction hash through a read API. Build one checkout page with wallet approval, payment and a polling receipt. Promote an observed payment only after its canonical block is covered by the RPC finalized head. If the provider cannot report finality, leave it observed. | The page shows unpaid, observed and finalized. A rolled-back receipt returns to unpaid. |
| 5. Public proof | Check the RPC supports historical log reads and the finalized tag. Obtain test ETH for gas and Circle test USDC for payment. Deploy the same checkout configured with Circle's Base Sepolia token, register one invoice and pay it. | Save the contract and payment explorer links, invoice ID, and the receipt before and after finality. |

## Repeatable local demo

Run `npm run demo:reorg` after `npm ci`. The [demo](test/reorg.js) runs two independent scenarios on Hardhat with disposable accounts and temporary PGlite databases. It simulates worker downtime by closing the database between sync calls and reopening the same files. Both scenarios check that the original transaction is archived and the replacement appears once.

1. Register one invoice, fund Alice and Bob, approve both allowances and snapshot Hardhat.
2. Pay from Alice. Wait for the worker to show **observed** and record the payment block hash.
3. Revert only Hardhat to the snapshot. Mine a different empty block at the old payment height. Wait for **unpaid** and verify Alice's event no longer contributes to the balance.
4. Stop the worker. Pay the same invoice from Bob while the worker is offline. Restart it with the same database. It should catch up and show Bob's transaction.
5. Replay the replacement block. Assert one active payment for this invoice, one invoice amount credited on-chain and in the database, and a saved block hash matching the node. Also run a variation with the worker offline during the rollback to exercise startup recovery.

## SWOT

| | Assessment | Implication |
|---|---|---|
| Strength | A visible rollback and an exact payment count demonstrate backend correctness in a short demo. | Show the checkout status beside the block hash and database count. |
| Weakness | Solidity, wallets, RPC reads and SQL introduce several places where a missing receipt can originate. | Verify the transfer, event and database row separately before adding the UI. |
| Opportunity | The same worker demonstrates historical backfill and recovery from downtime, both relevant to data engineering. | Use the offline replacement payment as the interview example. |
| Threat | Faucet availability, RPC limits and finality delays can interrupt a live presentation. | Keep the deterministic local demo and a recorded testnet receipt available. |
