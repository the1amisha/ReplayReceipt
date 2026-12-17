# ReplayReceipt

## Run the first local payment

With Node.js 22 LTS and npm installed, run `npm ci` and then `npm test` in this directory. Hardhat starts an isolated local EVM, compiles the checkout with the pinned Solidity compiler, and runs a one-USDC payment plus failure cases. The tests use disposable local accounts. See [the checkout contract](contracts/ReplayReceipt.sol) and [the runnable payment examples](test/checkout.js).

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

The [indexer](worker/indexer.ts) commits each block with its events. The highest committed height and hash serve as the checkpoint. The [receipt view](worker/schema.sql) derives unpaid and observed status from registered invoices and payments. If the checkpoint hash changes, the worker stops. Automatic rollback and finality are planned for later milestones.

See the [seven system design diagrams](diagrams.md) for the checkout, receipt lifecycle and recovery workflow.

ReplayReceipt is a planned USDC invoice checkout for one merchant on Base Sepolia. Its central question is simple. If a payment disappears from the chain after the checkout has shown it, can the receipt correct itself and survive a worker restart?

## Feasibility

**Buildable as a solo testnet portfolio project.** Circle lists a Base Sepolia USDC deployment, Base documents the distinction between inclusion and finality, and Foundry provides Anvil for a controlled local chain. The main implementation risk is keeping PostgreSQL consistent with the chain during recovery. Prove that behavior before polishing checkout. [Circle token addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses) · [Base finality](https://docs.base.org/specifications/transactions/transaction-finality) · [Anvil reference](https://getfoundry.sh/anvil/reference/)

## Build sequence

| Milestone | What to implement | Done when |
|---|---|---|
| 1. Local payment | Start Anvil and PostgreSQL. Deploy a six-decimal test token and a Solidity checkout with a fixed merchant and token. Only the merchant can register an invoice ID and amount. The buyer approves that amount and calls pay(invoiceId). Mark the invoice paid, use SafeERC20 to transfer the exact amount directly to the merchant, then emit InvoicePaid with ID, payer and amount. | A 1 USDC invoice credits the merchant 1,000,000 base units and emits one event. A second payment or failed transfer produces no additional credit. |
| 2. Durable receipt | Write a single TypeScript worker using viem. Scan from the deployment block, including empty blocks. Store block height, hash and parent hash. Key each event by chain ID, block hash and log index. Commit each block, its events, invoice status and the cursor in one SQL transaction. | Stop and restart the worker, then rescan the last block. One payment still appears. |
| 3. Recovery | At startup and each poll, compare the saved tip with the canonical block at that height, even if the height has stayed the same or fallen. On mismatch, walk back to the common ancestor. Atomically retire displaced blocks and receipts, recompute affected invoice states and rewind the cursor. Resume scanning with parent-hash checks. | The local demo below passes twice from a clean fixture. |
| 4. Finality and checkout | Expose invoice amount, status and current transaction hash through a read API. Build one checkout page with wallet approval, payment and a polling receipt. Promote an observed payment only after its canonical block is covered by the RPC finalized head. If the provider cannot report finality, leave it observed. | The page shows unpaid, observed and finalized. A rolled-back receipt returns to unpaid. |
| 5. Public proof | Check the RPC supports historical log reads and the finalized tag. Obtain test ETH for gas and Circle test USDC for payment. Deploy the same checkout configured with Circle's Base Sepolia token, register one invoice and pay it. | Save the contract and payment explorer links, invoice ID, and the receipt before and after finality. |

## Repeatable local demo

1. Register the invoice, approve funds for two funded local buyers, and snapshot Anvil. Keep PostgreSQL running throughout. Use a controlled local finality boundary below the snapshot to keep the demo payment provisional.
2. Pay from buyer A. Wait for the worker to show **observed** and record the payment block hash.
3. Revert only Anvil to the snapshot. Mine a different empty block at the old payment height. Wait for **unpaid** and verify buyer A's event no longer contributes to the balance.
4. Stop the worker. Pay the same invoice from buyer B while the worker is offline. Restart it with the same database. It should catch up and show buyer B's transaction.
5. Replay the replacement block. Assert one active payment for this invoice, one invoice amount credited on-chain and in the database, and a saved block hash matching the node. Also run a variation with the worker offline during the rollback to exercise startup recovery.

## SWOT

| | Assessment | Implication |
|---|---|---|
| Strength | A visible rollback and an exact payment count demonstrate backend correctness in a short demo. | Show the checkout status beside the block hash and database count. |
| Weakness | Solidity, wallets, RPC reads and SQL introduce several places where a missing receipt can originate. | Verify the transfer, event and database row separately before adding the UI. |
| Opportunity | The same worker demonstrates historical backfill and recovery from downtime, both relevant to data engineering. | Use the offline replacement payment as the interview example. |
| Threat | Faucet availability, RPC limits and finality delays can interrupt a live presentation. | Keep the deterministic local demo and a recorded testnet receipt available. |
