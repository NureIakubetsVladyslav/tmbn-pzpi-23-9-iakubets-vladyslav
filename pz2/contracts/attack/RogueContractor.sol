// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IEscrow} from "../interfaces/IEscrow.sol";
import {UserRegistry} from "../UserRegistry.sol";

/// @title «Суддя у власній справі»: сам вирішує спір на користь спільника
contract Accomplice {
    /// @notice Викликає рішення спору з чужої для угоди адреси
    function judge(IEscrow escrow, uint256 id) external {
        escrow.resolveDispute(id, 10_000, "contractor is right");
    }
}

/// @title Нечесний виконавець: здає порожню роботу і забирає всі гроші, щойно замовник відкриє спір
contract RogueContractor {
    IEscrow private immutable _escrow;
    IERC20 private immutable _token;
    address private immutable _thief;
    Accomplice private immutable _judge;

    constructor(IEscrow escrow, IERC20 token, UserRegistry registry) {
        _escrow = escrow;
        _token = token;
        _thief = msg.sender;
        _judge = new Accomplice();
        registry.register("honest-studio");
    }

    /// @notice Прийняти угоду і здати «роботу», якої немає
    function takeJob(uint256 id) external {
        _escrow.accept(id);
        _escrow.submitWork(id, "done, trust me");
    }

    /// @notice Однією транзакцією: рішення спору, виплата, переказ злодію
    function steal(uint256 id) external {
        _judge.judge(_escrow, id);
        _escrow.withdraw();
        // slither-disable-next-line unchecked-transfer
        _token.transfer(_thief, _token.balanceOf(address(this)));
    }
}
