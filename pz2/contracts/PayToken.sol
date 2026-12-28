// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @title Навчальний платіжний токен, яким розраховуються за послуги
contract PayToken is ERC20, AccessControl {
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");

    /// @notice Скільки токенів видає claim() і як часто
    uint256 public constant CLAIM_AMOUNT = 1_000 ether;
    uint256 public constant CLAIM_INTERVAL = 1 days;

    /// @notice Коли адреса востаннє брала тестові токени
    mapping(address user => uint256 at) public lastClaim;

    event Claimed(address indexed user, uint256 amount);

    error ClaimTooEarly(uint256 availableAt);

    constructor(address admin) ERC20("Service Pay", "SPAY") {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MINTER_ROLE, admin);
    }

    /// @notice Випуск токенів
    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        _mint(to, amount);
    }

    /// @notice Безкоштовні токени для тестової мережі, раз на добу на адресу
    function claim() external {
        uint256 last = lastClaim[msg.sender];
        if (last != 0 && block.timestamp < last + CLAIM_INTERVAL) revert ClaimTooEarly(last + CLAIM_INTERVAL);
        lastClaim[msg.sender] = block.timestamp;
        _mint(msg.sender, CLAIM_AMOUNT);
        emit Claimed(msg.sender, CLAIM_AMOUNT);
    }
}
