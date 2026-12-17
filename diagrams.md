# ReplayReceipt design diagrams

These seven views describe the planned single-merchant checkout. Base Sepolia hosts the public payment. Hardhat supplies the controlled block replacement for the local demo.

## 1. Use case diagram

```mermaid
flowchart LR
  M[Merchant]
  B[Buyer]
  O[Demo operator]
  subgraph RR[ReplayReceipt]
    R([Register invoice and amount])
    P([Pay invoice])
    V([View receipt status])
    D([Demonstrate rollback and restart recovery])
  end
  M --- R
  M --- V
  B --- P
  B --- V
  O --- D
```

## 2. Sequence diagram

The local demo starts with a registered invoice, both buyers' allowances and a snapshot. Buyer B pays while the worker is offline.

```mermaid
sequenceDiagram
  actor A as Buyer A
  participant C as Checkout contract
  participant T as Test USDC
  participant N as Hardhat RPC
  participant W as Worker
  participant DB as PostgreSQL
  actor O as Demo operator
  actor B as Buyer B
  A->>C: pay(invoiceId)
  C->>T: transferFrom(A, merchant, amount)
  T-->>C: Success
  C-->>N: InvoicePaid in block H
  W->>N: Read header and logs
  W->>DB: Commit H, payment A, observed status and cursor
  O->>N: Restore snapshot and mine empty block H2 at H's height
  W->>N: Check saved height and find common ancestor
  W->>DB: Retire H and payment A, restore unpaid, rewind cursor atomically
  W->>DB: Commit empty block H2 and cursor
  O->>W: Stop worker
  B->>C: pay(same invoiceId)
  C->>T: transferFrom(B, merchant, amount)
  T-->>C: Success
  C-->>N: InvoicePaid in replacement history
  O->>W: Restart worker
  W->>DB: Load durable cursor
  W->>N: Validate cursor hash and fetch missing blocks
  W->>DB: Commit payment B, observed status and cursor
  O->>W: Request rescan of payment block
  W->>DB: Upsert same event key
  DB-->>O: Verification query returns one active payment, from B
```

## 3. Class diagram

The contract owns the payment rules. The worker maintains a database representation of what the chain currently says. One invoice can have several historical events across competing blocks, with at most one active payment.

```mermaid
classDiagram
  class CheckoutContract {
    address merchant
    address token
    registerInvoice(id, amount)
    pay(id)
  }
  class ContractInvoice {
    bytes32 id
    uint256 amount
    bool paid
  }
  class Worker {
    reconcileTip()
    indexBlock()
    updateFinality()
  }
  class ChainBlock {
    chainId
    height
    hash
    parentHash
    canonical
  }
  class PaymentEvent {
    chainId
    blockHash
    logIndex
    txHash
    invoiceId
    payer
    amount
  }
  class InvoiceReceipt {
    invoiceId
    amount
    status
    currentTxHash
  }
  class Cursor {
    chainId
    height
    blockHash
  }
  CheckoutContract "1" *-- "0..*" ContractInvoice
  ChainBlock "1" -- "0..*" PaymentEvent : contains
  InvoiceReceipt "1" -- "0..*" PaymentEvent : reconciles
  Worker ..> ChainBlock : indexes
  Worker ..> InvoiceReceipt : updates
  Worker ..> Cursor : checkpoints
```

## 4. State chart diagram

These states belong to the receipt for a registered invoice. Wallet approval alone leaves it unpaid.

```mermaid
stateDiagram-v2
  [*] --> Unpaid : Invoice registered
  Unpaid --> Observed : Canonical payment indexed
  Observed --> Unpaid : Payment block displaced and no active payment remains
  Observed --> Observed : Event replayed or finality unavailable
  Observed --> Finalized : Verified finalized head covers payment block
  Finalized --> [*]
```

## 5. Activity diagram

The worker runs this cycle at startup and on every poll. It checks the saved block even when the chain height has stayed the same.

```mermaid
flowchart TD
  S([Start or poll]) --> C{Saved cursor exists?}
  C -- No --> I[Begin at deployment block]
  C -- Yes --> V{Saved hash still canonical at its height?}
  V -- Yes --> B
  V -- No --> R[Find common ancestor and atomically retire displaced data, rebuild affected receipts and rewind cursor]
  R --> B
  I --> B{Next block available?}
  B -- Yes --> H[Read header and checkout logs for that block hash]
  H --> P{Parent matches prior indexed hash or initial anchor?}
  P -- No --> S
  P -- Yes --> T[In one transaction save block, upsert events, update receipts and advance cursor]
  T --> B
  B -- No --> F{Verified finalized head available?}
  F -- Yes --> U[Finalize covered canonical payments]
  F -- No --> W([Wait for next poll])
  U --> W
  W --> S
```

## 6. Data flow diagram

Level 1 shows what crosses each boundary. The three database stores are logical groups within one PostgreSQL database.

```mermaid
flowchart LR
  M[Merchant] -->|Invoice ID and amount| P1([1. Register invoice])
  P1 -->|Signed registration| L[(Chain state and logs)]
  B[Buyer] -->|Signed approval and payment| P2([2. Process checkout])
  L -->|Invoice terms and allowance| P2
  P2 -->|Balance updates and payment event| L
  L -->|Invoice terms, headers, logs and finalized head| P3([3. Reconcile chain history])
  D1[(Indexed blocks and cursor)] -->|Saved tip and ancestry| P3
  P3 -->|Canonical history and checkpoint| D1
  P3 -->|Payment event records| D2[(Payment history)]
  D2 -->|Events for affected invoices| P3
  P3 -->|Amount, status and active transaction| D3[(Invoice receipts)]
  D3 -->|Receipt fields| P4([4. Serve receipt])
  B -->|Invoice ID| P4
  M -->|Invoice ID| P4
  P4 -->|Receipt| B
  P4 -->|Receipt| M
```

## 7. Component diagram

The browser starts payments through the wallet and reads receipt status through the API. The worker owns database updates.

```mermaid
flowchart LR
  UI[Checkout page] -->|Request approval and payment| Wallet[Buyer wallet]
  CLI[Merchant registration CLI] -->|Signed registration| RPC
  Wallet -->|Signed transactions| RPC
  subgraph Chain[Base Sepolia or local Hardhat]
    RPC[Node RPC]
    Contract[Solidity checkout]
    Token[USDC or local test token]
    RPC -->|Register or pay| Contract
    RPC -->|Approve allowance| Token
    Contract -->|Transfer buyer funds to merchant| Token
  end
  Worker[TypeScript worker with viem] -->|Read headers, logs, invoice terms and finality| RPC
  Worker -->|Atomic reconciliation writes| DB[(PostgreSQL)]
  UI -->|Poll receipt by invoice ID| API[Read API]
  API -->|Query receipt| DB
  Demo[Local demo script] -->|Snapshot, revert and mine on Hardhat| RPC
  Demo -->|Stop and restart| Worker
```

**Registration design choice.** Emit an `InvoiceRegistered` event containing the ID and amount so the worker can create the unpaid receipt before a buyer pays. Index registrations using the same block history as payments. If the registration itself rolls back, remove its receipt from the active invoice list.
