const { ethers } = require("ethers");
const fs = require("node:fs");
const path = require("node:path");
const artifact = require("../artifacts/contracts/ReplayReceipt.sol/ReplayReceipt.json");

const endpoint = "https://sepolia.base.org";
const provider = new ethers.JsonRpcProvider(endpoint, undefined, { batchMaxCount: 1 });
const usdc = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const amount = 1_000_000n;
const invoiceId = ethers.id("ReplayReceipt-Base-Sepolia-0042");
const explorer = "https://base-sepolia.blockscout.com";
const stateFile = path.join(process.env.LOCALAPPDATA, "ReplayReceipt", "sepolia.json");

function save(state) {
  fs.writeFileSync(stateFile + ".tmp", JSON.stringify(state, null, 2));
  fs.renameSync(stateFile + ".tmp", stateFile);
}

async function main() {
  const [merchant, buyer] = fs.readFileSync(0, "utf8").trim().split(/\s+/).map(key => new ethers.Wallet(key, provider));
  if (merchant.address === buyer.address) throw new Error("Two distinct wallets required");
  const network = await provider.getNetwork();
  if (network.chainId !== 84532n) throw new Error("Expected Base Sepolia");
  const token = new ethers.Contract(usdc, [
    "function decimals() view returns(uint8)",
    "function balanceOf(address) view returns(uint256)",
    "function allowance(address,address) view returns(uint256)",
    "function approve(address,uint256) returns(bool)",
    "event Transfer(address indexed from,address indexed to,uint256 value)"
  ], buyer);
  if (await token.decimals() !== 6n) throw new Error("Unexpected token decimals");
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) :
    { merchant: merchant.address, buyer: buyer.address, invoiceId };
  if (state.merchant !== merchant.address || state.buyer !== buyer.address || state.invoiceId !== invoiceId) {
    throw new Error("Saved deployment belongs to a different run");
  }

  async function confirm(step, send) {
    if (!state[step]) {
      const tx = await send();
      state[step] = tx.hash;
      save(state);
    }
    console.log(step, explorer + "/tx/" + state[step]);
    const receipt = await provider.waitForTransaction(state[step], 1, 120000);
    if (receipt?.status !== 1) throw new Error("Check transaction before continuing: " + step);
    return receipt;
  }

  const merchantGas = await provider.getBalance(merchant.address);
  const buyerGas = await provider.getBalance(buyer.address);
  const balance = await token.balanceOf(buyer.address);
  console.log("Merchant", merchant.address, ethers.formatEther(merchantGas), "test ETH");
  console.log("Buyer", buyer.address, ethers.formatEther(buyerGas), "test ETH,", ethers.formatUnits(balance, 6), "test USDC");
  if (!merchantGas && !state.registration) throw new Error("Merchant needs Base Sepolia ETH");
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, merchant);
  const deployment = await confirm("deployment", async () =>
    (await factory.deploy(usdc, merchant.address)).deploymentTransaction());
  const checkout = new ethers.Contract(deployment.contractAddress, artifact.abi, merchant);
  if ((await checkout.token()) !== usdc || (await checkout.merchant()) !== merchant.address) {
    throw new Error("Unexpected contract configuration");
  }
  console.log("Contract", explorer + "/address/" + checkout.target);
  console.log("Deployment block", deployment.blockNumber, "Invoice", invoiceId);
  await confirm("registration", () => checkout.registerInvoice(invoiceId, amount));
  const invoice = await checkout.invoices(invoiceId);
  if (invoice.amount !== amount) throw new Error("Unexpected amount");
  if (!state.payment) {
    if (invoice.paid) throw new Error("Invoice already paid externally");
    if (!buyerGas || balance < amount) throw new Error("Buyer needs Base Sepolia ETH and one test USDC");
    if (await token.allowance(buyer.address, checkout.target) < amount) {
      await confirm("approval", () => token.approve(checkout.target, amount));
    }
  }
  const payment = await confirm("payment", () => checkout.connect(buyer).pay(invoiceId));
  const paid = payment.logs.filter(log => log.address === checkout.target)
    .map(log => checkout.interface.parseLog(log)).filter(event => event?.name === "InvoicePaid");
  const credited = payment.logs.filter(log => log.address === usdc)
    .map(log => token.interface.parseLog(log)).some(event => event?.name === "Transfer" &&
      event.args.from === buyer.address && event.args.to === merchant.address && event.args.value === amount);
  if (!credited || paid.length !== 1 || paid[0].args.invoiceId !== invoiceId ||
      paid[0].args.payer !== buyer.address || paid[0].args.amount !== amount) throw new Error("Payment verification failed");
  const finalized = await provider.getBlock("finalized");
  if ((await provider.getBlock(payment.blockNumber)).hash !== payment.blockHash) throw new Error("Payment block replaced");
  console.log("Verified one test USDC", finalized?.number >= payment.blockNumber ? "finalized" : "observed");
}

main().catch(error => {
  console.error(error.shortMessage || error.message);
  process.exitCode = 1;
}).finally(() => provider.destroy());
