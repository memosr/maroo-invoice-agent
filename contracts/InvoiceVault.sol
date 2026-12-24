// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @title InvoiceVault
/// @notice Holds native tOKRW and lets an AI agent pay invoices from it, within rules set by the owner.
/// @dev The agent is untrusted: it may be wrong, or tricked by a fake invoice. Whatever it asks for,
///      it can only pay approved payees, up to `maxPayment` each and `dailyLimit` per UTC day.
///      The day is a fixed window, so up to twice `dailyLimit` can leave the vault around midnight UTC.
///      Designed to run behind a Maroo PCL proxy, so chain-level policies can be added on top.
contract InvoiceVault is Initializable, Ownable2StepUpgradeable, PausableUpgradeable, ReentrancyGuardTransient {
    uint256 public constant MAX_INVOICE_ID_LENGTH = 32;

    /// @notice The only account that can pay invoices. Zero means no agent.
    address public agent;
    /// @notice Upper bound for one invoice, in wei of tOKRW.
    uint256 public maxPayment;
    /// @notice Upper bound for all invoices paid in one UTC day, in wei of tOKRW.
    uint256 public dailyLimit;

    mapping(address payee => bool) public isPayee;
    mapping(uint256 day => uint256) public spentOn;
    mapping(bytes32 invoiceKey => bool) private _paid;

    event Funded(address indexed from, uint256 amount);
    event InvoicePaid(address indexed payee, bytes32 indexed invoiceKey, string invoiceId, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event AgentUpdated(address indexed previous, address indexed current);
    event LimitsUpdated(uint256 maxPayment, uint256 dailyLimit);
    event PayeeUpdated(address indexed payee, bool allowed);

    error NotAgent(address caller);
    error AgentIsOwner();
    error InvalidPayee(address payee);
    error PayeeNotAllowed(address payee);
    error InvalidInvoiceId();
    error InvoiceAlreadyPaid(address payee, string invoiceId);
    error InvalidLimits(uint256 maxPayment, uint256 dailyLimit);
    error ZeroAmount();
    error AmountAboveMax(uint256 amount, uint256 maxPayment);
    error DailyLimitExceeded(uint256 amount, uint256 remaining);
    error InsufficientFunds(uint256 amount, uint256 balance);
    error TransferFailed();
    error RenounceDisabled();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Called once by the proxy at deployment.
    function initialize(address initialOwner, address initialAgent, uint256 maxPayment_, uint256 dailyLimit_)
        external
        initializer
    {
        __Ownable_init(initialOwner);
        __Pausable_init();
        _setAgent(initialAgent);
        _setLimits(maxPayment_, dailyLimit_);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    // --- Agent ---

    /// @notice Pay `amount` to an approved payee for one invoice. Each payee's invoice ID can be paid once.
    /// @param invoiceId 1 to 32 characters from A-Z, 0-9 and '-', so that case or spacing cannot disguise a repeat.
    function payInvoice(address payable payee, uint256 amount, string calldata invoiceId)
        external
        whenNotPaused
        nonReentrant
    {
        if (msg.sender != agent) revert NotAgent(msg.sender);
        if (!isPayee[payee]) revert PayeeNotAllowed(payee);
        if (amount == 0) revert ZeroAmount();
        if (amount > maxPayment) revert AmountAboveMax(amount, maxPayment);

        bytes32 key = invoiceKey(payee, invoiceId);
        if (_paid[key]) revert InvoiceAlreadyPaid(payee, invoiceId);

        uint256 remaining = remainingToday();
        if (amount > remaining) revert DailyLimitExceeded(amount, remaining);
        if (amount > address(this).balance) revert InsufficientFunds(amount, address(this).balance);

        // Effects before interaction.
        _paid[key] = true;
        spentOn[today()] += amount;

        (bool ok,) = payee.call{value: amount}("");
        if (!ok) revert TransferFailed();

        emit InvoicePaid(payee, key, invoiceId, amount);
    }

    // --- Views ---

    function today() public view returns (uint256) {
        return block.timestamp / 1 days;
    }

    /// @notice What the agent can still spend today under the daily limit, ignoring the vault balance.
    function remainingToday() public view returns (uint256) {
        uint256 spent = spentOn[today()];
        // The owner may have lowered the limit below what was already spent.
        return spent >= dailyLimit ? 0 : dailyLimit - spent;
    }

    function isPaid(address payee, string calldata invoiceId) external view returns (bool) {
        return _paid[invoiceKey(payee, invoiceId)];
    }

    /// @notice Identifies an invoice. Reverts if the ID is not in the accepted format.
    function invoiceKey(address payee, string calldata invoiceId) public pure returns (bytes32) {
        bytes calldata id = bytes(invoiceId);
        if (id.length == 0 || id.length > MAX_INVOICE_ID_LENGTH) revert InvalidInvoiceId();
        for (uint256 i; i < id.length; ++i) {
            bytes1 c = id[i];
            bool valid = (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c == "-";
            if (!valid) revert InvalidInvoiceId();
        }
        return keccak256(abi.encode(payee, invoiceId));
    }

    // --- Owner ---

    /// @notice Replace the agent, or pass zero to remove it.
    function setAgent(address newAgent) external onlyOwner {
        _setAgent(newAgent);
    }

    function setLimits(uint256 newMaxPayment, uint256 newDailyLimit) external onlyOwner {
        _setLimits(newMaxPayment, newDailyLimit);
    }

    function setPayee(address payee, bool allowed) external onlyOwner {
        if (payee == address(0) || payee == address(this)) revert InvalidPayee(payee);
        isPayee[payee] = allowed;
        emit PayeeUpdated(payee, allowed);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Take funds back. Works while paused.
    function withdraw(uint256 amount) external onlyOwner nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (amount > address(this).balance) revert InsufficientFunds(amount, address(this).balance);
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(msg.sender, amount);
    }

    /// @dev Without an owner the funds could never be withdrawn.
    function renounceOwnership() public view override(OwnableUpgradeable) onlyOwner {
        revert RenounceDisabled();
    }

    /// @dev Keeps the owner and the agent separate when ownership moves.
    function _transferOwnership(address newOwner) internal override {
        if (newOwner != address(0) && newOwner == agent) revert AgentIsOwner();
        super._transferOwnership(newOwner);
    }

    function _setAgent(address newAgent) private {
        if (newAgent == owner()) revert AgentIsOwner();
        emit AgentUpdated(agent, newAgent);
        agent = newAgent;
    }

    function _setLimits(uint256 newMaxPayment, uint256 newDailyLimit) private {
        if (newMaxPayment == 0 || newMaxPayment > newDailyLimit) revert InvalidLimits(newMaxPayment, newDailyLimit);
        maxPayment = newMaxPayment;
        dailyLimit = newDailyLimit;
        emit LimitsUpdated(newMaxPayment, newDailyLimit);
    }
}
