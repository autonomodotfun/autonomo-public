// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ProviderBondV2} from "../src/ProviderBondV2.sol";

contract Tok2 is ERC20 {
    constructor() ERC20("AUTONOMO", "AUTONOMO") { _mint(msg.sender, 1_000_000_000e18); }
}

/// Regression tests for the Kann audit findings 2, 4 and 5.
contract AuditFixesTest is Test {
    Tok2 tok;
    ProviderBondV2 bond;
    address owner = address(0xA11CE);
    address slasher = address(0x51A5);
    address newSlasher = address(0x51A6);
    address prov = address(0xBEEF);
    address payer = address(0xFA7E);
    address rando = address(0xBAD);

    uint64 constant COOLDOWN = 14 days;
    uint64 constant WINDOW = 3 days;

    function setUp() public {
        tok = new Tok2();
        bond = new ProviderBondV2(IERC20(address(tok)), owner, slasher, 100_000e18, COOLDOWN, WINDOW, 2_000, 5_000);
        tok.transfer(prov, 1_000_000e18);
        vm.prank(prov); tok.approve(address(bond), type(uint256).max);
        vm.prank(prov); bond.deposit(100_000e18);
    }

    function _slashNow(uint256 amount) internal returns (uint256 t) {
        vm.prank(slasher); uint256 id = bond.proposeSlash(prov, amount, payer, "x");
        vm.warp(block.timestamp + WINDOW);
        bond.executeSlash(id);
        return block.timestamp; // nextSlashAt = t + 30 days
    }

    // ---------------------------------------------------------------- finding 2

    /// Late exit: the provider asks to leave 20 days after a slash. Before the fix the cooldown ended at
    /// day 34, a second slash could be opened at day 30 and block the exit.
    function test_F2_late_exit_gets_out_before_second_slash() public {
        uint256 t = _slashNow(20_000e18);
        vm.warp(t + 20 days);
        vm.prank(prov); bond.requestWithdraw(80_000e18);
        (,, uint64 readyAt) = bond.bonds(prov);
        assertEq(readyAt, t + 30 days);                      // capped at nextSlashAt
        vm.warp(t + 30 days);
        vm.prank(slasher); vm.expectRevert(ProviderBondV2.AmountTooHigh.selector);
        bond.proposeSlash(prov, 1, payer, "second");         // nothing left in reach
        uint256 before = tok.balanceOf(prov);
        vm.prank(prov); bond.withdraw();
        assertEq(tok.balanceOf(prov) - before, 80_000e18);   // one slash, nothing more
    }

    /// Two-step exit (dashboard path): partial request right after the slash, then "everything" later.
    function test_F2_two_step_exit_gets_out_before_second_slash() public {
        uint256 t = _slashNow(20_000e18);
        vm.prank(prov); bond.requestWithdraw(10_000e18);
        vm.warp(t + 25 days);
        vm.prank(prov); bond.requestWithdraw(80_000e18);     // replaces the partial request
        (,, uint64 readyAt) = bond.bonds(prov);
        assertEq(readyAt, t + 30 days);
        vm.warp(t + 30 days);
        vm.prank(slasher); vm.expectRevert(ProviderBondV2.AmountTooHigh.selector);
        bond.proposeSlash(prov, 1, payer, "second");
        vm.prank(prov); bond.withdraw();
        assertEq(tok.balanceOf(address(bond)), 0);
    }

    /// The cap only applies inside the interval: with no recent slash the normal cooldown stays.
    function test_F2_no_cap_without_recent_slash() public {
        vm.prank(prov); bond.requestWithdraw(50_000e18);
        (,, uint64 readyAt) = bond.bonds(prov);
        assertEq(readyAt, block.timestamp + COOLDOWN);
        uint256 t = _slashNow(20_000e18);
        vm.warp(t + 31 days);                                // interval over
        vm.prank(prov); bond.requestWithdraw(10_000e18);
        (,, readyAt) = bond.bonds(prov);
        assertEq(readyAt, block.timestamp + COOLDOWN);
    }

    // ---------------------------------------------------------------- finding 4

    /// An expired, never-executed slash must not hold the withdrawal, even if nobody cleared it.
    function test_F4_expired_slash_does_not_hold_withdrawal() public {
        vm.prank(prov); bond.requestWithdraw(50_000e18);
        uint256 ready = block.timestamp + COOLDOWN;
        vm.warp(ready - 1);
        vm.prank(slasher); bond.proposeSlash(prov, 20_000e18, payer, "x");
        vm.warp(ready - 1 + WINDOW + 7 days + 1);            // expired, not cleared
        assertEq(bond.activeSlashOf(prov), 0);
        uint256 before = tok.balanceOf(prov);
        vm.prank(prov); bond.withdraw();
        assertEq(tok.balanceOf(prov) - before, 50_000e18);
    }

    /// An expired slash left in storage does not stop the slasher from opening a new one.
    function test_F4_expired_slash_is_replaced_by_new_one() public {
        vm.prank(slasher); uint256 old = bond.proposeSlash(prov, 20_000e18, payer, "x");
        vm.warp(block.timestamp + WINDOW + 7 days + 1);
        vm.prank(slasher); uint256 id = bond.proposeSlash(prov, 10_000e18, payer, "y");
        assertEq(bond.activeSlashOf(prov), id);
        (address p,,,,,,) = bond.slashes(old);
        assertEq(p, address(0));                             // old one cleared
    }

    // ---------------------------------------------------------------- finding 5

    /// Replacing the slasher voids its open slash in the same call: it cannot run, cannot hold a withdrawal.
    function test_F5_replaced_slasher_slash_is_void() public {
        vm.prank(prov); bond.requestWithdraw(50_000e18);
        uint256 ready = block.timestamp + COOLDOWN;
        vm.warp(ready - 1);
        vm.prank(slasher); uint256 id = bond.proposeSlash(prov, 20_000e18, payer, "x");
        vm.prank(owner); bond.setSlasher(newSlasher);
        assertEq(bond.activeSlashOf(prov), 0);
        vm.warp(ready - 1 + WINDOW);
        vm.expectRevert(ProviderBondV2.StaleSlash.selector); bond.executeSlash(id);
        vm.warp(ready);
        vm.prank(prov); bond.withdraw();                     // not held
        vm.prank(rando); bond.cancelSlash(id);               // anyone can clear the leftover
        assertEq(bond.openSlashOf(prov), 0);
    }

    /// The new slasher can open a fresh slash right away, and the old one has no power left.
    function test_F5_new_slasher_works_old_one_does_not() public {
        vm.prank(slasher); bond.proposeSlash(prov, 20_000e18, payer, "x");
        vm.prank(owner); bond.setSlasher(newSlasher);
        vm.prank(slasher); vm.expectRevert(ProviderBondV2.NotSlasher.selector); bond.proposeSlash(prov, 1, payer, "y");
        vm.prank(newSlasher); uint256 id = bond.proposeSlash(prov, 20_000e18, payer, "z");
        vm.warp(block.timestamp + WINDOW);
        bond.executeSlash(id);
        assertEq(bond.activeBond(prov), 80_000e18);
    }

    /// voidOpenSlashes: owner only, voids without changing the slasher.
    function test_F5_void_open_slashes() public {
        vm.prank(slasher); uint256 id = bond.proposeSlash(prov, 20_000e18, payer, "x");
        vm.prank(rando); vm.expectRevert(); bond.voidOpenSlashes();
        vm.prank(owner); bond.voidOpenSlashes();
        assertEq(bond.slasherEpoch(), 1);
        assertEq(bond.slasher(), slasher);
        vm.warp(block.timestamp + WINDOW);
        vm.expectRevert(ProviderBondV2.StaleSlash.selector); bond.executeSlash(id);
        vm.prank(slasher); bond.proposeSlash(prov, 20_000e18, payer, "again"); // stale one cleared on propose
    }

    // ---------------------------------------------------------------- review extras

    /// Kann's scenario B on v2: the thief swaps a slash id before the owner acts. setSlasher alone still
    /// voids everything, including the swapped id.
    function test_extra_setSlasher_alone_beats_the_id_swap() public {
        vm.prank(slasher); uint256 id = bond.proposeSlash(prov, 20_000e18, payer, "x");
        vm.prank(slasher); bond.cancelSlash(id);
        vm.prank(slasher); uint256 swapped = bond.proposeSlash(prov, 20_000e18, payer, "x2");
        vm.prank(owner); bond.setSlasher(newSlasher);
        vm.warp(block.timestamp + WINDOW);
        vm.expectRevert(ProviderBondV2.StaleSlash.selector); bond.executeSlash(swapped);
        // a batch that still lists the old id reverts, which is why the procedure is setSlasher alone
        vm.prank(owner); vm.expectRevert(ProviderBondV2.NoSlash.selector); bond.cancelSlash(id);
    }

    /// Asking again after a matured request restarts the cooldown and puts the amount back in reach.
    /// The dashboard should offer "withdraw" first when a request has matured.
    function test_extra_rerequest_after_maturity_restarts_cooldown() public {
        vm.prank(prov); bond.requestWithdraw(50_000e18);
        vm.warp(block.timestamp + COOLDOWN);
        assertEq(bond.slashable(prov), 50_000e18);           // matured part out of reach
        vm.prank(prov); bond.requestWithdraw(100_000e18);    // asks for everything instead of withdrawing
        assertEq(bond.slashable(prov), 100_000e18);          // all back in reach
        vm.prank(prov); vm.expectRevert(ProviderBondV2.NotReady.selector); bond.withdraw();
    }

    /// Retiring v1: a huge minBond makes isBonded false for everyone, so v1 gives no benefit; deposits
    /// already made stay withdrawable.
    function test_extra_retire_by_max_minBond() public {
        assertTrue(bond.isBonded(prov));
        vm.prank(owner); bond.setParams(type(uint128).max, COOLDOWN, WINDOW, 2_000, 5_000);
        assertFalse(bond.isBonded(prov));
        vm.prank(prov); bond.requestWithdraw(100_000e18);
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(prov); bond.withdraw();
        assertEq(tok.balanceOf(address(bond)), 0);
    }
}
