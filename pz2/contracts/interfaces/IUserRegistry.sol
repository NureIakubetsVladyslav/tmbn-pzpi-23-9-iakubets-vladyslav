// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Те, що потрібно контракту угод від реєстру користувачів
interface IUserRegistry {
    /// @notice Чи може користувач укладати нові угоди: зареєстрований і не заблокований
    function canTrade(address user) external view returns (bool);

    /// @notice Записати успішно завершену угоду обом сторонам
    function recordCompleted(address customer, address contractor) external;

    /// @notice Записати, що виконавець не здав роботу вчасно
    function recordFailed(address contractor) external;

    /// @notice Записати результат спору
    function recordDispute(address winner, address loser) external;
}
