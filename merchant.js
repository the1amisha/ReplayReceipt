const checkout = "0x7d6a53c5D92085e633B96eb36fB16dA34B646af8";
const abi = [
  "function merchant() view returns (address)",
  "function registerInvoice(bytes32,uint256)",
  "function invoices(bytes32) view returns (uint256 amount,bool paid)"
];
const initial = [
  "0x5ef1e689398502837428bc8465fb225fb6823bd0078b5fd3163a65ee9ec3f169",
  "0x5e3cabac07491d0aac7734a01dc36e97fcaccf75808557b5c638c48ae3a1b7f5"
];
const key = "ReplayReceipt:84532:" + checkout;
const el = id => document.getElementById(id);
let contract;
let ids = initial.slice();
try {
  const stored = JSON.parse(localStorage.getItem(key) || "[]");
  ids = [...new Set([...stored.filter(id => ethers.isHexString(id, 32)), ...initial])];
} catch { /* Storage can be disabled in private browsing. */ }

function errorMessage(error) {
  el("message").textContent = error.code === "ACTION_REJECTED" ? "Wallet request cancelled." : error.shortMessage || error.message;
}

async function refresh() {
  const rows = [];
  for (const id of ids) {
    const invoice = await contract.invoices(id);
    if (!invoice.amount) continue;
    const final = invoice.paid && await contract.invoices(id, { blockTag: "finalized" }).catch(() => null);
    const status = final && final.paid ? "Finalized" : invoice.paid ? "Observed" : "Unpaid";
    const row = document.createElement("li");
    const link = document.createElement("a");
    link.href = new URL("index.html?invoice=" + id, location.href);
    link.textContent = ethers.formatUnits(invoice.amount, 6) + " USDC · " + status + " ↗";
    const copy = document.createElement("button");
    copy.textContent = "Copy link";
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(link.href); copy.textContent = "Copied"; }
      catch { el("message").textContent = link.href; }
    };
    row.append(link, copy);
    rows.push(row);
  }
  el("list").replaceChildren(...rows);
}

el("refresh").onclick = () => refresh().catch(errorMessage);
el("action").onclick = async () => {
  if (contract) { location.reload(); return; }
  el("action").disabled = true;
  try {
    if (!window.ethereum) throw Error("Open this page in a wallet-enabled browser.");
    const provider = new ethers.BrowserProvider(window.ethereum);
    await provider.send("eth_requestAccounts", []);
    if ((await provider.getNetwork()).chainId !== 84532n) throw Error("Switch your wallet to Base Sepolia and sign in again.");
    const signer = await provider.getSigner();
    const connected = new ethers.Contract(checkout, abi, signer);
    const merchant = await connected.merchant();
    if (signer.address !== merchant) throw Error("Select the merchant account " + merchant + " in your wallet.");
    const challenge = ["Sign in to ReplayReceipt merchant dashboard", location.origin, "Chain ID 84532", merchant,
      "Nonce " + ethers.hexlify(ethers.randomBytes(16)), new Date().toISOString()].join("\n");
    if (ethers.verifyMessage(challenge, await signer.signMessage(challenge)) !== merchant) throw Error("Signature verification failed.");
    contract = connected;
    el("workspace").hidden = false;
    el("action").textContent = "Sign out";
    el("message").textContent = "Signed in as " + merchant;
    await refresh();
  } catch (error) { errorMessage(error); }
  finally { el("action").disabled = false; }
};

el("create").onsubmit = async event => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  if (!contract || button.disabled) return;
  button.disabled = true;
  try {
    const value = el("amount").value.trim();
    if (!/^\d+(\.\d{1,6})?$/.test(value)) throw Error("Enter a positive amount with up to six decimal places.");
    const amount = ethers.parseUnits(value, 6);
    if (amount <= 0n || amount > ethers.MaxUint256) throw Error("Amount out of range.");
    const id = ethers.hexlify(ethers.randomBytes(32));
    el("message").textContent = "Confirm invoice registration in your wallet.";
    const tx = await contract.registerInvoice(id, amount);
    ids = [id, ...ids];
    try { localStorage.setItem(key, JSON.stringify(ids)); } catch { /* Keep the current session usable. */ }
    el("message").textContent = "Waiting for registration " + tx.hash;
    await tx.wait();
    el("message").textContent = "Invoice created. Copy its checkout link below.";
    el("amount").value = "";
    await refresh();
  } catch (error) { errorMessage(error); }
  finally { button.disabled = false; }
};
window.ethereum?.on?.("accountsChanged", () => { if (contract) location.reload(); });
window.ethereum?.on?.("chainChanged", () => location.reload());
