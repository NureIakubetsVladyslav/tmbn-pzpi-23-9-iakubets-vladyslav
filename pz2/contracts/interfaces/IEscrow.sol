// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Функції угоди, якими користуються інші контракти
interface IEscrow {
    function accept(uint256 id) external;
    function submitWork(uint256 id, string calldata result) external;
    function resolveDispute(uint256 id, uint16 contractorBps, string calldata verdict) external;
    function withdraw() external;
}
