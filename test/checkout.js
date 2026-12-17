const assert = require("node:assert/strict");
const { ethers } = require("hardhat");

describe("ReplayReceipt local checkout", function () {
  const id = ethers.id("invoice-001");
  const amount = 1_000_000n;
  let merchant, buyer, token, checkout;

  beforeEach(async function () {
    [merchant, buyer] = await ethers.getSigners();
    token = await ethers.deployContract("TestUSDC", [buyer.address]);
    await token.waitForDeployment();
    checkout = await ethers.deployContract("ReplayReceipt", [token.target, merchant.address]);
    await checkout.waitForDeployment();
  });

  it("records one payment and credits exactly one USDC", async function () {
    await checkout.registerInvoice(id, amount);
    await token.connect(buyer).approve(checkout.target, amount);
    await checkout.connect(buyer).pay(id);
    await assert.rejects(checkout.connect(buyer).pay(id), /Invoice unavailable/);
    const payments = await checkout.queryFilter(checkout.filters.InvoicePaid(id));
    assert.equal(payments.length, 1);
    assert.equal(payments[0].args.payer, buyer.address);
    assert.equal(payments[0].args.amount, amount);
    assert.equal(await token.balanceOf(merchant.address), amount);
    assert.equal((await checkout.invoices(id)).paid, true);
  });

  it("leaves the invoice unpaid when the transfer fails", async function () {
    await checkout.registerInvoice(id, amount);
    await assert.rejects(checkout.connect(buyer).pay(id), /ERC20InsufficientAllowance/);
    assert.equal((await checkout.invoices(id)).paid, false);
    assert.equal(await token.balanceOf(merchant.address), 0n);
    assert.equal((await checkout.queryFilter(checkout.filters.InvoicePaid(id))).length, 0);
  });

  it("requires merchant registration and preserves the original price", async function () {
    await assert.rejects(checkout.connect(buyer).registerInvoice(id, amount), /Merchant only/);
    await assert.rejects(checkout.connect(buyer).pay(id), /Invoice unavailable/);
    await assert.rejects(checkout.registerInvoice(id, 0), /Invalid or existing invoice/);
    await checkout.registerInvoice(id, amount);
    await assert.rejects(checkout.registerInvoice(id, 2n * amount), /Invalid or existing invoice/);
    const [registered] = await checkout.queryFilter(checkout.filters.InvoiceRegistered(id));
    assert.equal(registered.args.amount, amount);
  });
});
