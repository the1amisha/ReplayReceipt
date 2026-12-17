const action = document.querySelector("#action");
const alternate = document.querySelector("#alternate");
const badge = document.querySelector("#status");
const hint = document.querySelector("#hint");

document.querySelector("#help").onclick = () => document.querySelector("dialog").showModal();

const steps = {
  start: ["Unpaid", "Connect demo wallet", "Test tokens only. No real funds move.", "connected"],
  connected: ["Unpaid", "Approve 1.00 USDC", "Demo wallet connected. Approve the invoice amount.", "approved"],
  approved: ["Unpaid", "Pay 1.00 USDC", "Approved. Your simulated payment is ready.", "observed"],
  observed: ["Observed", "Simulate finality", "Payment seen in a block. Waiting for finality.", "finalized"],
  replaced: ["Unpaid", "Pay again", "Block replaced. The original payment was rolled back.", "observed"],
  finalized: ["Finalized", "Start over", "Payment finalized. One receipt for 1.00 USDC.", "start"]
};

function showStep(step) {
  const [status, label, message, next] = steps[step];
  badge.textContent = status;
  badge.className = status.toLowerCase();
  action.textContent = label;
  hint.textContent = message;
  action.onclick = () => showStep(next);
  alternate.hidden = step === "start" || step === "finalized";
  alternate.textContent = step === "observed" ? "Simulate block replacement" : "Disconnect demo wallet";
  alternate.onclick = () => showStep(step === "observed" ? "replaced" : "start");
}

if (location.protocol === "file:" || location.pathname.endsWith("/preview/index.html")) {
  showStep("start");
} else {
  document.title = "ReplayReceipt · Checkout";
  document.querySelector(".demo").textContent = "Test network";
  document.querySelector(".invoice").textContent = "Invoice";
  document.querySelector(".value").hidden = true;
  document.querySelector("h1").firstChild.textContent = "— ";
  document.querySelector(".total strong").textContent = "—";
  document.querySelector("dt").lastChild.textContent = "Checkout";
  document.querySelectorAll("dd")[0].textContent = "—";
  document.querySelectorAll("dd")[2].textContent = "—";
  document.querySelector("dialog h2").textContent = "Pay a test invoice";
  const paragraphs = document.querySelectorAll("dialog p");
  paragraphs[0].textContent = "Connect your wallet on the listed network. Approve the invoice amount if needed, then confirm payment in your wallet.";
  paragraphs[1].textContent = "Observed means the payment is in a block. The receipt becomes final when the network confirms finality. A replaced block can reopen the invoice.";
  action.disabled = true;
  action.textContent = "Loading invoice…";
  badge.textContent = "Loading";
  hint.textContent = "";
  for (const src of ["/ethers.js", "/live.js"]) {
    const script = document.createElement("script");
    script.async = false;
    script.src = src;
    script.onerror = () => { hint.textContent = "Checkout failed to load. Refresh the page."; };
    document.head.append(script);
  }
}
