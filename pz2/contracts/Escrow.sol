// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IEscrow} from "./interfaces/IEscrow.sol";
import {IUserRegistry} from "./interfaces/IUserRegistry.sol";

/// @title Ескроу: гроші замовника лежать у контракті, доки роботу не прийнято або спір не вирішено
/// @notice Кожна угода – скінченний автомат. Виплати отримувачі забирають самі через withdraw()
contract Escrow is AccessControl, Pausable, ReentrancyGuard, IEscrow {
    using SafeERC20 for IERC20;

    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    uint16 public constant BPS = 10_000;
    uint16 public constant MAX_FEE_BPS = 500;
    uint256 public constant MIN_PERIOD = 1 minutes;
    uint256 public constant MAX_PERIOD = 365 days;
    uint256 public constant MAX_TEXT_BYTES = 280;
    uint256 public constant MAX_PAGE = 100;

    enum State { None, Funded, Active, Submitted, Disputed, Completed, Refunded, Resolved }

    /// @dev Поля розставлено так, щоб сторони, сума, термін, комісія і стан займали два слоти.
    ///      dueAt – термін поточного стану: здачі роботи, перевірки або рішення арбітра.
    struct Deal {
        address customer; // слот 1: 20 + 12 байтів
        uint96 amount;
        address contractor; // слот 2: 20 + 5 + 2 + 1 байт
        uint40 dueAt;
        uint16 feeBps;
        State state;
        bytes32 descriptionHash; // самі тексти є в подіях, у сховищі лишаються тільки хеші
        bytes32 resultHash;
    }

    IERC20 public immutable token;
    IUserRegistry public immutable registry;

    address public treasury;
    uint16 public feeBps;
    uint40 public reviewPeriod;
    uint40 public arbitrationPeriod;

    uint256 public dealCount;
    /// @notice Сума всіх незавершених угод
    uint256 public totalLocked;
    /// @notice Сума всього, що користувачі можуть забрати
    uint256 public totalCredits;
    /// @notice Скільки може забрати адреса
    mapping(address user => uint256 amount) public credits;
    mapping(uint256 id => Deal) private _deals;

    event DealCreated(uint256 indexed id, address indexed customer, address indexed contractor, uint256 amount, uint256 deadline, string description);
    event DealAccepted(uint256 indexed id);
    event WorkSubmitted(uint256 indexed id, uint256 reviewDeadline, string result);
    event DisputeOpened(uint256 indexed id, uint256 arbitrationDeadline, string reason);
    event DealClosed(uint256 indexed id, State state, uint256 toContractor, uint256 toCustomer, uint256 fee, string note);
    event Withdrawn(address indexed user, uint256 amount);
    event SettingsChanged(address indexed treasury, uint16 feeBps, uint40 reviewPeriod, uint40 arbitrationPeriod);

    error ZeroAddress();
    error CannotTrade(address user);
    error SelfDeal();
    error BadAmount();
    error BadPeriod();
    error BadText();
    error BadFee();
    error BadShare();
    error UnknownDeal(uint256 id);
    error WrongState(uint256 id, State state);
    error NotCustomer();
    error NotContractor();
    error DeadlinePassed(uint256 deadline);
    error DeadlineNotReached(uint256 deadline);
    error ArbiterIsParty();
    error NothingToWithdraw();

    constructor(IERC20 token_, IUserRegistry registry_, address admin, address treasury_, uint16 feeBps_, uint40 reviewPeriod_, uint40 arbitrationPeriod_) {
        if (address(token_) == address(0) || address(registry_) == address(0) || admin == address(0)) revert ZeroAddress();
        token = token_;
        registry = registry_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
        _setSettings(treasury_, feeBps_, reviewPeriod_, arbitrationPeriod_);
    }

    // ---------- угода ----------

    /// @notice Замовник створює угоду і одразу вносить гроші. Перед цим потрібен approve на суму угоди
    /// @param deadline крайній термін здачі роботи, секунди Unix
    /// @param description короткий опис роботи, до 280 байтів
    function createDeal(address contractor, uint256 amount, uint256 deadline, string calldata description) external whenNotPaused nonReentrant returns (uint256 id) {
        if (contractor == msg.sender) revert SelfDeal();
        if (!registry.canTrade(msg.sender)) revert CannotTrade(msg.sender);
        if (!registry.canTrade(contractor)) revert CannotTrade(contractor);
        if (amount == 0 || amount > type(uint96).max) revert BadAmount();
        if (deadline < block.timestamp + MIN_PERIOD || deadline > block.timestamp + MAX_PERIOD) revert BadPeriod();
        _checkText(description);

        id = ++dealCount;
        Deal storage d = _deals[id];
        d.customer = msg.sender;
        d.amount = uint96(amount); // межу перевірено вище
        d.contractor = contractor;
        d.dueAt = uint40(deadline);
        d.feeBps = feeBps;
        d.state = State.Funded;
        d.descriptionHash = keccak256(bytes(description));
        totalLocked += amount;
        emit DealCreated(id, msg.sender, contractor, amount, deadline, description);

        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Виконавець погоджується на умови
    function accept(uint256 id) external whenNotPaused {
        Deal storage d = _inState(id, State.Funded);
        if (msg.sender != d.contractor) revert NotContractor();
        if (block.timestamp > d.dueAt) revert DeadlinePassed(d.dueAt);
        d.state = State.Active;
        emit DealAccepted(id);
    }

    /// @notice Замовник скасовує угоду, доки виконавець її не прийняв
    function cancel(uint256 id) external {
        Deal storage d = _inState(id, State.Funded);
        if (msg.sender != d.customer) revert NotCustomer();
        _close(id, d, State.Refunded, 0, "cancelled");
    }

    /// @notice Виконавець здає роботу. Від цього моменту замовник має reviewPeriod на перевірку
    function submitWork(uint256 id, string calldata result) external {
        Deal storage d = _inState(id, State.Active);
        if (msg.sender != d.contractor) revert NotContractor();
        if (block.timestamp > d.dueAt) revert DeadlinePassed(d.dueAt);
        _checkText(result);
        d.state = State.Submitted;
        uint40 dueAt = uint40(block.timestamp) + reviewPeriod;
        d.dueAt = dueAt;
        d.resultHash = keccak256(bytes(result));
        emit WorkSubmitted(id, dueAt, result);
    }

    /// @notice Замовник приймає роботу, гроші стають доступні виконавцю
    function approveWork(uint256 id) external {
        Deal storage d = _inState(id, State.Submitted);
        if (msg.sender != d.customer) revert NotCustomer();
        _close(id, d, State.Completed, BPS, "approved");
        registry.recordCompleted(d.customer, d.contractor);
    }

    /// @notice Замовник не згоден з результатом і передає угоду арбітру
    function openDispute(uint256 id, string calldata reason) external {
        Deal storage d = _inState(id, State.Submitted);
        if (msg.sender != d.customer) revert NotCustomer();
        if (block.timestamp > d.dueAt) revert DeadlinePassed(d.dueAt);
        _checkText(reason);
        d.state = State.Disputed;
        uint40 dueAt = uint40(block.timestamp) + arbitrationPeriod;
        d.dueAt = dueAt;
        emit DisputeOpened(id, dueAt, reason);
    }

    /// @notice Арбітр ділить суму між сторонами
    /// @param contractorBps частка виконавця, 0–10000 (100 % = 10000)
    function resolveDispute(uint256 id, uint16 contractorBps, string calldata verdict) external virtual onlyRole(ARBITER_ROLE) whenNotPaused {
        _resolve(id, contractorBps, verdict);
    }

    /// @notice Завершує угоду, у якій хтось пропустив свій термін. Викликати може будь-хто
    /// @dev Active: роботу не здано – повернення замовнику. Submitted: замовник мовчить – оплата виконавцю.
    ///      Disputed: арбітр мовчить – порівну. Тому гроші не можуть застрягти в жодному стані.
    function settleExpired(uint256 id) external whenNotPaused {
        Deal storage d = _existing(id);
        State state = d.state;
        if (state != State.Active && state != State.Submitted && state != State.Disputed) revert WrongState(id, state);
        if (block.timestamp <= d.dueAt) revert DeadlineNotReached(d.dueAt);

        if (state == State.Active) {
            _close(id, d, State.Refunded, 0, "work deadline missed");
            registry.recordFailed(d.contractor);
        } else if (state == State.Submitted) {
            _close(id, d, State.Completed, BPS, "review deadline missed");
            registry.recordCompleted(d.customer, d.contractor);
        } else {
            _close(id, d, State.Resolved, BPS / 2, "arbitration deadline missed");
        }
    }

    /// @notice Забрати всі свої гроші. Працює навіть під час паузи
    function withdraw() external nonReentrant {
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        // спочатку стан, потім зовнішній виклик
        credits[msg.sender] = 0;
        totalCredits -= amount;
        emit Withdrawn(msg.sender, amount);
        token.safeTransfer(msg.sender, amount);
    }

    // ---------- адміністрування ----------

    /// @notice Нові умови діють лише для нових угод, комісія старих зафіксована під час створення
    function setSettings(address treasury_, uint16 feeBps_, uint40 reviewPeriod_, uint40 arbitrationPeriod_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setSettings(treasury_, feeBps_, reviewPeriod_, arbitrationPeriod_);
    }

    /// @notice Аварійна зупинка: нові угоди, рішення арбітра і завершення за терміном
    /// @dev Здати роботу, прийняти її і забрати гроші можна й під час паузи, щоб зупинка не шкодила сторонам
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    // ---------- читання ----------

    function getDeal(uint256 id) external view returns (Deal memory) {
        return _existing(id);
    }

    /// @notice Угоди частинами, offset = 0 відповідає угоді № 1
    function getDeals(uint256 offset, uint256 limit) external view returns (Deal[] memory page) {
        uint256 total = dealCount;
        if (offset >= total) return page;
        uint256 size = total - offset;
        if (limit > MAX_PAGE) limit = MAX_PAGE;
        if (limit < size) size = limit;
        page = new Deal[](size);
        for (uint256 i = 0; i < size; ++i) page[i] = _deals[offset + i + 1];
    }

    // ---------- внутрішнє ----------

    function _resolve(uint256 id, uint16 contractorBps, string calldata verdict) internal {
        Deal storage d = _inState(id, State.Disputed);
        if (contractorBps > BPS) revert BadShare();
        if (msg.sender == d.customer || msg.sender == d.contractor) revert ArbiterIsParty();
        _checkText(verdict);
        _close(id, d, State.Resolved, contractorBps, verdict);
        if (contractorBps > BPS / 2) registry.recordDispute(d.contractor, d.customer);
        else if (contractorBps < BPS / 2) registry.recordDispute(d.customer, d.contractor);
    }

    /// @dev Єдине місце, де гроші угоди розподіляються. Комісію платить лише виконавець зі своєї частки
    function _close(uint256 id, Deal storage d, State state, uint16 contractorBps, string memory note) private {
        uint256 amount = d.amount;
        uint256 gross = (amount * contractorBps) / BPS;
        uint256 fee = (gross * d.feeBps) / BPS;
        d.state = state;
        totalLocked -= amount;
        totalCredits += amount;
        _credit(d.contractor, gross - fee);
        _credit(d.customer, amount - gross);
        _credit(treasury, fee);
        emit DealClosed(id, state, gross - fee, amount - gross, fee, note);
    }

    function _credit(address user, uint256 amount) private {
        if (amount != 0) credits[user] += amount;
    }

    function _existing(uint256 id) private view returns (Deal storage d) {
        d = _deals[id];
        if (d.state == State.None) revert UnknownDeal(id);
    }

    function _inState(uint256 id, State expected) private view returns (Deal storage d) {
        d = _existing(id);
        if (d.state != expected) revert WrongState(id, d.state);
    }

    function _checkText(string calldata text) private pure {
        uint256 size = bytes(text).length;
        if (size == 0 || size > MAX_TEXT_BYTES) revert BadText();
    }

    function _setSettings(address treasury_, uint16 feeBps_, uint40 reviewPeriod_, uint40 arbitrationPeriod_) private {
        if (treasury_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert BadFee();
        if (reviewPeriod_ < MIN_PERIOD || reviewPeriod_ > MAX_PERIOD || arbitrationPeriod_ < MIN_PERIOD || arbitrationPeriod_ > MAX_PERIOD) revert BadPeriod();
        treasury = treasury_;
        feeBps = feeBps_;
        reviewPeriod = reviewPeriod_;
        arbitrationPeriod = arbitrationPeriod_;
        emit SettingsChanged(treasury_, feeBps_, reviewPeriod_, arbitrationPeriod_);
    }
}
