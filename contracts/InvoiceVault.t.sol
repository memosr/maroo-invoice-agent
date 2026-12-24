// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {TransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";

import {InvoiceVault} from "./InvoiceVault.sol";

/// Worst case: the agent is also an approved payee and re-enters when it is paid.
contract ReentrantAgent {
    InvoiceVault internal immutable vault;
    bytes public reentryError;

    constructor(InvoiceVault vault_) {
        vault = vault_;
    }

    function attack() external {
        vault.payInvoice(payable(address(this)), 1 ether, "INV-1");
    }

    receive() external payable {
        try vault.payInvoice(payable(address(this)), 1 ether, "INV-2") {}
        catch (bytes memory reason) {
            reentryError = reason;
        }
    }
}

contract RejectingPayee {}

contract InvoiceVaultTest is Test {
    uint256 internal constant MAX = 10 ether;
    uint256 internal constant DAILY = 25 ether;

    InvoiceVault internal vault;
    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");
    address internal stranger = makeAddr("stranger");
    address payable internal payee = payable(makeAddr("payee"));

    function setUp() public {
        vm.warp(1_800_000_000);
        InvoiceVault implementation = new InvoiceVault();
        bytes memory init = abi.encodeCall(InvoiceVault.initialize, (owner, agent, MAX, DAILY));
        vault = InvoiceVault(payable(address(new TransparentUpgradeableProxy(address(implementation), owner, init))));
        vm.prank(owner);
        vault.setPayee(payee, true);
        vm.deal(address(vault), 100 ether);
    }

    function pay(uint256 amount, string memory id) internal {
        vm.prank(agent);
        vault.payInvoice(payee, amount, id);
    }

    // --- Paying ---

    function test_PaysApprovedInvoice() public {
        vm.expectEmit(address(vault));
        emit InvoiceVault.InvoicePaid(payee, vault.invoiceKey(payee, "INV-2026-001"), "INV-2026-001", 4 ether);
        pay(4 ether, "INV-2026-001");

        assertEq(payee.balance, 4 ether);
        assertEq(vault.remainingToday(), DAILY - 4 ether);
        assertTrue(vault.isPaid(payee, "INV-2026-001"));
    }

    function test_OnlyAgentPays() public {
        address[2] memory callers = [owner, stranger];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(InvoiceVault.NotAgent.selector, callers[i]));
            vault.payInvoice(payee, 1 ether, "INV-1");
        }
    }

    function test_RejectsUnknownPayee() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.PayeeNotAllowed.selector, stranger));
        vault.payInvoice(payable(stranger), 1 ether, "INV-1");
    }

    function test_RejectsRemovedPayee() public {
        vm.prank(owner);
        vault.setPayee(payee, false);
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.PayeeNotAllowed.selector, payee));
        pay(1 ether, "INV-1");
    }

    function test_RejectsZeroAndAboveMax() public {
        vm.expectRevert(InvoiceVault.ZeroAmount.selector);
        pay(0, "INV-1");
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.AmountAboveMax.selector, MAX + 1, MAX));
        pay(MAX + 1, "INV-1");
        pay(MAX, "INV-1");
    }

    function test_SameInvoiceIsPaidOnce() public {
        pay(1 ether, "INV-1");
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.InvoiceAlreadyPaid.selector, payee, "INV-1"));
        pay(2 ether, "INV-1");
    }

    function test_InvoiceIdsAreSeparatePerPayee() public {
        vm.prank(owner);
        vault.setPayee(stranger, true);
        pay(1 ether, "INV-1");
        vm.prank(agent);
        vault.payInvoice(payable(stranger), 1 ether, "INV-1");
        assertEq(stranger.balance, 1 ether);
    }

    function test_RejectsInvoiceIdsThatCouldDisguiseARepeat() public {
        string[6] memory ids = ["", "inv-1", "INV-1 ", "INV_1", unicode"INV-１", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456"];
        for (uint256 i; i < ids.length; ++i) {
            vm.expectRevert(InvoiceVault.InvalidInvoiceId.selector);
            pay(1 ether, ids[i]);
        }
        pay(1 ether, "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345");
    }

    function test_DailyLimitResetsNextDay() public {
        pay(10 ether, "INV-1");
        pay(10 ether, "INV-2");
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.DailyLimitExceeded.selector, 6 ether, 5 ether));
        pay(6 ether, "INV-3");

        vm.warp((vault.today() + 1) * 1 days);
        pay(6 ether, "INV-3");
        assertEq(vault.remainingToday(), DAILY - 6 ether);
    }

    function test_LoweringTheLimitBelowSpentLeavesZero() public {
        pay(10 ether, "INV-1");
        vm.prank(owner);
        vault.setLimits(1 ether, 5 ether);
        assertEq(vault.remainingToday(), 0);
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.DailyLimitExceeded.selector, 1, 0));
        pay(1, "INV-2");
    }

    function test_RejectsWhenVaultIsShort() public {
        vm.deal(address(vault), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.InsufficientFunds.selector, 2 ether, 1 ether));
        pay(2 ether, "INV-1");
    }

    function test_FailedTransferLeavesInvoiceUnpaid() public {
        address payable rejecting = payable(address(new RejectingPayee()));
        vm.prank(owner);
        vault.setPayee(rejecting, true);
        vm.prank(agent);
        vm.expectRevert(InvoiceVault.TransferFailed.selector);
        vault.payInvoice(rejecting, 1 ether, "INV-1");
        assertFalse(vault.isPaid(rejecting, "INV-1"));
        assertEq(vault.remainingToday(), DAILY);
    }

    function test_ReentrancyIsBlocked() public {
        ReentrantAgent attacker = new ReentrantAgent(vault);
        vm.startPrank(owner);
        vault.setAgent(address(attacker));
        vault.setPayee(address(attacker), true);
        vm.stopPrank();

        attacker.attack();
        assertEq(attacker.reentryError(), abi.encodeWithSelector(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector));
        assertEq(address(attacker).balance, 1 ether);
        assertFalse(vault.isPaid(address(attacker), "INV-2"));
    }

    /// Whatever amounts the agent tries, one day never costs more than the daily limit.
    function testFuzz_DayNeverExceedsLimit(uint256[12] memory amounts) public {
        for (uint256 i; i < amounts.length; ++i) {
            uint256 amount = bound(amounts[i], 0, MAX * 2);
            vm.prank(agent);
            try vault.payInvoice(payee, amount, string.concat("INV-", vm.toString(i))) {} catch {}
        }
        assertLe(payee.balance, DAILY);
        assertEq(payee.balance, vault.spentOn(vault.today()));
        assertEq(address(vault).balance, 100 ether - payee.balance);
    }

    // --- Owner controls ---

    function test_PauseStopsPaymentsButNotWithdrawals() public {
        vm.prank(owner);
        vault.pause();
        vm.expectRevert(PausableUpgradeable.EnforcedPause.selector);
        pay(1 ether, "INV-1");

        vm.prank(owner);
        vault.withdraw(100 ether);
        assertEq(owner.balance, 100 ether);

        vm.prank(owner);
        vault.unpause();
    }

    function test_RemovedAgentCannotPay() public {
        vm.prank(owner);
        vault.setAgent(address(0));
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.NotAgent.selector, agent));
        pay(1 ether, "INV-1");
    }

    function test_AgentHasNoOwnerPowers() public {
        bytes[7] memory calls = [
            abi.encodeCall(InvoiceVault.setAgent, (stranger)),
            abi.encodeCall(InvoiceVault.setLimits, (100 ether, 100 ether)),
            abi.encodeCall(InvoiceVault.setPayee, (stranger, true)),
            abi.encodeCall(InvoiceVault.pause, ()),
            abi.encodeCall(InvoiceVault.unpause, ()),
            abi.encodeCall(InvoiceVault.withdraw, (1 ether)),
            abi.encodeWithSignature("transferOwnership(address)", agent)
        ];
        for (uint256 i; i < calls.length; ++i) {
            vm.prank(agent);
            (bool ok, bytes memory reason) = address(vault).call(calls[i]);
            assertFalse(ok);
            assertEq(reason, abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, agent));
        }
    }

    function test_OwnerAndAgentStaySeparate() public {
        vm.startPrank(owner);
        vm.expectRevert(InvoiceVault.AgentIsOwner.selector);
        vault.setAgent(owner);
        vault.transferOwnership(agent);
        vm.stopPrank();

        vm.prank(agent);
        vm.expectRevert(InvoiceVault.AgentIsOwner.selector);
        vault.acceptOwnership();
        assertEq(vault.owner(), owner);
    }

    function test_RejectsInvalidSettings() public {
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.InvalidLimits.selector, 0, 1 ether));
        vault.setLimits(0, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.InvalidLimits.selector, 2 ether, 1 ether));
        vault.setLimits(2 ether, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.InvalidPayee.selector, address(0)));
        vault.setPayee(address(0), true);
        vm.expectRevert(abi.encodeWithSelector(InvoiceVault.InvalidPayee.selector, address(vault)));
        vault.setPayee(address(vault), true);
        vm.expectRevert(InvoiceVault.RenounceDisabled.selector);
        vault.renounceOwnership();
        vm.stopPrank();
    }

    function test_CannotBeInitializedAgain() public {
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        vault.initialize(stranger, agent, MAX, DAILY);
        InvoiceVault implementation = new InvoiceVault();
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        implementation.initialize(stranger, agent, MAX, DAILY);
    }

    function test_AcceptsFunding() public {
        vm.deal(stranger, 1 ether);
        vm.expectEmit(address(vault));
        emit InvoiceVault.Funded(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(vault).call{value: 1 ether}("");
        assertTrue(ok);
        assertEq(address(vault).balance, 101 ether);
    }
}
