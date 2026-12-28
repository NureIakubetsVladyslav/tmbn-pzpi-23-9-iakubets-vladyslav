// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Escrow, IERC20, IUserRegistry} from "../Escrow.sol";

/// @title УВАГА: навмисно вразлива копія для навчальної атаки, не розгортати
/// @dev Єдина відмінність від Escrow: у resolveDispute «забули» onlyRole(ARBITER_ROLE)
contract VulnerableEscrow is Escrow {
    constructor(IERC20 token_, IUserRegistry registry_, address admin, address treasury_)
        Escrow(token_, registry_, admin, treasury_, 100, 1 days, 1 days) {}

    function resolveDispute(uint256 id, uint16 contractorBps, string calldata verdict) external override whenNotPaused {
        _resolve(id, contractorBps, verdict);
    }
}
