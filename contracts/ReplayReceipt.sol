// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract ReplayReceipt {
    using SafeERC20 for IERC20;

    struct Invoice {
        uint256 amount;
        bool paid;
    }

    address public immutable merchant;
    IERC20 public immutable token;
    mapping(bytes32 => Invoice) public invoices;

    event InvoiceRegistered(bytes32 indexed invoiceId, uint256 amount);
    event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, uint256 amount);

    constructor(IERC20 paymentToken, address recipient) {
        require(address(paymentToken).code.length > 0 && recipient != address(0), "Invalid configuration");
        token = paymentToken;
        merchant = recipient;
    }

    function registerInvoice(bytes32 id, uint256 amount) external {
        require(msg.sender == merchant, "Merchant only");
        require(amount > 0 && invoices[id].amount == 0, "Invalid or existing invoice");
        invoices[id].amount = amount;
        emit InvoiceRegistered(id, amount);
    }

    function pay(bytes32 id) external {
        Invoice storage invoice = invoices[id];
        require(invoice.amount > 0 && !invoice.paid, "Invoice unavailable");
        invoice.paid = true;
        token.safeTransferFrom(msg.sender, merchant, invoice.amount);
        emit InvoicePaid(id, msg.sender, invoice.amount);
    }
}
