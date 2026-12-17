// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract TestUSDC is ERC20 {
    constructor(address buyer) ERC20("Local USDC", "tUSDC") {
        _mint(buyer, 100_000_000);
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }
}
