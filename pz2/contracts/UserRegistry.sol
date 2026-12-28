// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IUserRegistry} from "./interfaces/IUserRegistry.sol";

/// @title Реєстр користувачів і їхньої репутації
/// @notice Репутацію змінює лише контракт угод: накрутити її вручну не може навіть адміністратор без зміни ролей
contract UserRegistry is AccessControl, IUserRegistry {
    bytes32 public constant MODERATOR_ROLE = keccak256("MODERATOR_ROLE");
    bytes32 public constant ESCROW_ROLE = keccak256("ESCROW_ROLE");

    uint256 public constant MAX_NAME_BYTES = 32;
    uint256 public constant MAX_PAGE = 100;

    struct Profile {
        bool registered;
        bool blocked;
        uint32 completed;
        uint32 failed;
        uint32 disputesWon;
        uint32 disputesLost;
        string name;
    }

    mapping(address user => Profile) private _profiles;
    address[] private _users;

    event Registered(address indexed user, string name);
    event BlockedSet(address indexed user, bool blocked);
    event ReputationChanged(address indexed user, uint32 completed, uint32 failed, uint32 disputesWon, uint32 disputesLost);

    error AlreadyRegistered();
    error NotRegistered(address user);
    error BadName();
    error BlockedUnchanged();

    constructor(address admin) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MODERATOR_ROLE, admin);
    }

    /// @notice Реєстрація. Ім'я публічне, тому це псевдонім, а не персональні дані
    function register(string calldata name) external {
        Profile storage p = _profiles[msg.sender];
        if (p.registered) revert AlreadyRegistered();
        uint256 size = bytes(name).length;
        if (size == 0 || size > MAX_NAME_BYTES) revert BadName();
        p.registered = true;
        p.name = name;
        _users.push(msg.sender);
        emit Registered(msg.sender, name);
    }

    /// @notice Заборонити або дозволити користувачеві нові угоди. Уже відкриті угоди він може завершити
    function setBlocked(address user, bool blocked) external onlyRole(MODERATOR_ROLE) {
        Profile storage p = _profiles[user];
        if (!p.registered) revert NotRegistered(user);
        if (p.blocked == blocked) revert BlockedUnchanged();
        p.blocked = blocked;
        emit BlockedSet(user, blocked);
    }

    /// @inheritdoc IUserRegistry
    function recordCompleted(address customer, address contractor) external onlyRole(ESCROW_ROLE) {
        _profiles[customer].completed += 1;
        _profiles[contractor].completed += 1;
        _emitReputation(customer);
        _emitReputation(contractor);
    }

    /// @inheritdoc IUserRegistry
    function recordFailed(address contractor) external onlyRole(ESCROW_ROLE) {
        _profiles[contractor].failed += 1;
        _emitReputation(contractor);
    }

    /// @inheritdoc IUserRegistry
    function recordDispute(address winner, address loser) external onlyRole(ESCROW_ROLE) {
        _profiles[winner].disputesWon += 1;
        _profiles[loser].disputesLost += 1;
        _emitReputation(winner);
        _emitReputation(loser);
    }

    /// @inheritdoc IUserRegistry
    function canTrade(address user) external view returns (bool) {
        Profile storage p = _profiles[user];
        return p.registered && !p.blocked;
    }

    /// @notice Профіль користувача
    function getProfile(address user) external view returns (Profile memory) {
        return _profiles[user];
    }

    /// @notice Кількість зареєстрованих
    function userCount() external view returns (uint256) {
        return _users.length;
    }

    /// @notice Користувачі частинами: не більше MAX_PAGE за один виклик
    function getUsers(uint256 offset, uint256 limit) external view returns (address[] memory users, Profile[] memory profiles) {
        uint256 size = _pageSize(_users.length, offset, limit);
        users = new address[](size);
        profiles = new Profile[](size);
        for (uint256 i = 0; i < size; ++i) {
            users[i] = _users[offset + i];
            profiles[i] = _profiles[users[i]];
        }
    }

    function _pageSize(uint256 total, uint256 offset, uint256 limit) private pure returns (uint256) {
        if (offset >= total) return 0;
        uint256 rest = total - offset;
        if (limit > MAX_PAGE) limit = MAX_PAGE;
        return limit < rest ? limit : rest;
    }

    function _emitReputation(address user) private {
        Profile storage p = _profiles[user];
        emit ReputationChanged(user, p.completed, p.failed, p.disputesWon, p.disputesLost);
    }
}
