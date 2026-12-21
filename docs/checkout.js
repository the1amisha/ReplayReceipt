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

showStep("start");
