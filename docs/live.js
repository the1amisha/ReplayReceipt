const action = document.querySelector("#action");
const alternate = document.querySelector("#alternate");
const badge = document.querySelector("#status");
const hint = document.querySelector("#hint");
action.disabled = true;
document.querySelector("#help").onclick = () => document.querySelector("dialog").showModal();
const featured = "0x5ef1e689398502837428bc8465fb225fb6823bd0078b5fd3163a65ee9ec3f169";
const invoiceId = new URLSearchParams(location.search).get("invoice") || featured;
const checkoutAddress = "0x7d6a53c5D92085e633B96eb36fB16dA34B646af8";
const paymentHash = "0x71933738a47c54b8be17c5225436b59d39ff2ca54a9e490c7c989ce4327f1d7d";
const rpc = new ethers.JsonRpcProvider("https://sepolia.base.org", 84532, {batchMaxCount: 1});
const reader = new ethers.Contract(checkoutAddress, [
  "function invoices(bytes32) view returns (uint256 amount, bool paid)"
], rpc);

async function loadReceipt() {
  const invoice = await reader.invoices(invoiceId);
  if (!invoice.amount) throw new Error("Unknown invoice");
  let status = "unpaid";
  if (invoice.paid) {
    const final = await reader.invoices(invoiceId, {blockTag: "finalized"}).catch(() => null);
    status = final?.paid && final.amount === invoice.amount ? "finalized" : "observed";
  }
  return {
    checkout: checkoutAddress, chain_id: "84532", status,
    amount: invoice.amount.toString(),
    tx_hash: invoice.paid && invoiceId.toLowerCase() === featured ? paymentHash : null
  };
}
const networkNames = { "84532": "Base Sepolia", "31337": "Hardhat" };
const details = document.querySelectorAll("dd");
const total = document.querySelector(".total strong");
const transaction = document.createElement("p");
transaction.className = "transaction";
hint.after(transaction);
let receipt;
let account;
let busy = false;
let approved = false;
let message = "";
let amount;

function short(value) {
  return value.slice(0, 8) + "…" + value.slice(-6);
}

function render() {
  action.disabled = busy || !receipt;
  alternate.hidden = true;
  transaction.textContent = "";
  if (!receipt) {
    badge.textContent = "Offline";
    badge.className = "";
    action.textContent = "Waiting for receipt";
    hint.textContent = message;
    return;
  }

  const { status, tx_hash, chain_id, checkout } = receipt;
  const network = networkNames[chain_id];
  const [whole, fraction] = ethers.formatUnits(receipt.amount, 6).split(".");
  amount = whole + "." + fraction.padEnd(2, "0");
  document.querySelector("h1").className = amount.length > 5 ? "compact" : "";
  document.querySelector("h1").firstChild.textContent = amount + " ";
  total.textContent = amount + " USDC";
  details[0].textContent = "0x08dab5…5F6f";
  details[0].title = "0x08dab5FCbEc76291917a1cE4fC593a80270F5F6f";
  details[2].textContent = network || "Unsupported";
  badge.textContent = status[0].toUpperCase() + status.slice(1);
  badge.className = status;
  if (status !== "unpaid") {
    const link = document.createElement("a");
    link.href = "https://base-sepolia.blockscout.com/" + (tx_hash ? "tx/" + tx_hash : "address/" + checkout);
    link.textContent = tx_hash ? "View payment on Blockscout ↗" : "View contract ↗";
    transaction.append(link);
    action.textContent = status === "finalized" ? "Payment finalized" : "Waiting for finality";
    action.disabled = true;
    hint.textContent = status === "finalized" ? "Your receipt is final." : "Payment observed on the network.";
    return;
  }
  if (!network) {
    action.disabled = true;
    action.textContent = "Unsupported network";
  } else if (busy) {
    action.textContent = "Waiting for wallet…";
  } else if (!account) {
    action.textContent = "Connect wallet";
  } else {
    action.textContent = (approved ? "Pay " : "Approve ") + amount + " USDC";
  }
  hint.textContent = message || (account ? "Connected · " + short(account) : "Test tokens only. No real funds move.");
}

async function refresh() {
  try {
    const next = await loadReceipt();
    if (receipt && receipt.status !== "unpaid" && next.status === "unpaid") {
      message = "Payment rolled back. Check your wallet before paying again.";
      approved = false;
    }
    if (!receipt || next.checkout !== receipt.checkout || next.amount !== receipt.amount || next.chain_id !== receipt.chain_id) {
      account = null;
      approved = false;
      message = "";
    }
    receipt = next;
  } catch (error) {
    receipt = null;
    message = error.message === "Unknown invoice" ? "Invoice not found." : "Network unavailable. Retrying…";
  }
  render();
  if (receipt?.status !== "finalized") setTimeout(refresh, 10000);
}

async function interact() {
  if (!window.ethereum) throw new Error("Open this page in a browser with a wallet.");
  const current = receipt;
  const provider = new ethers.BrowserProvider(window.ethereum);
  const accounts = await provider.send(account ? "eth_accounts" : "eth_requestAccounts", []);
  if (!accounts.length) {
    resetWallet();
    return;
  }
  const network = await provider.getNetwork();
  if (network.chainId !== BigInt(current.chain_id)) {
    throw new Error("Switch your wallet to " + networkNames[current.chain_id] + ".");
  }
  const signer = await provider.getSigner(accounts[0]);
  const contract = new ethers.Contract(current.checkout, [
    "function token() view returns (address)",
    "function invoices(bytes32) view returns (uint256 amount, bool paid)",
    "function pay(bytes32)"
  ], signer);
  const invoice = await contract.invoices(invoiceId);
  if (invoice.paid) throw new Error("Already paid. Waiting for the receipt.");
  if (invoice.amount !== BigInt(current.amount)) throw new Error("Invoice amount changed. Refresh the page.");
  const token = new ethers.Contract(await contract.token(), [
    "function allowance(address,address) view returns (uint256)",
    "function approve(address,uint256) returns (bool)",
    "function decimals() view returns (uint8)"
  ], signer);
  if (await token.decimals() !== 6n) throw new Error("Unexpected token precision.");
  const allowed = await token.allowance(signer.address, current.checkout) >= invoice.amount;
  if (account !== signer.address || approved !== allowed) {
    account = signer.address;
    approved = allowed;
    return;
  }
  if (approved) {
    const payment = await contract.pay(invoiceId);
    await payment.wait(1, 120000);
    message = "Payment sent. Waiting for the receipt.";
  } else {
    const approval = await token.approve(current.checkout, invoice.amount);
    await approval.wait(1, 120000);
    approved = true;
  }
}

action.onclick = async () => {
  if (busy || !receipt || receipt.status !== "unpaid") return;
  busy = true;
  message = "";
  render();
  try {
    await interact();
  } catch (error) {
    message = error.code === "ACTION_REJECTED" ? "Wallet request cancelled." : error.shortMessage || error.message;
  } finally {
    busy = false;
    render();
  }
};

function resetWallet() {
  account = null;
  approved = false;
  message = "";
  render();
}
window.ethereum?.on?.("accountsChanged", resetWallet);
window.ethereum?.on?.("chainChanged", resetWallet);
if (/^0x[0-9a-fA-F]{64}$/.test(invoiceId)) {
  document.querySelector(".invoice").textContent = "Invoice " + short(invoiceId);
  document.querySelector(".invoice").title = invoiceId;
  document.title = "ReplayReceipt · " + short(invoiceId);
  refresh();
} else {
  message = "Open the invoice link provided by the merchant.";
  render();
}

