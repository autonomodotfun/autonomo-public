// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ProviderBondV2} from "../../src/ProviderBondV2.sol";

/// Kann's three ProviderBond PoCs (issues 2, 4, 5), same steps and amounts, run on v2 without a fork
/// (a plain ERC20 stands in for $AUTONOMO). Each asserts the fixed outcome.
contract MockAut is ERC20 {
    constructor() ERC20("AUTONOMO", "AUT") {}
    function mint(address to, uint256 a) external { _mint(to, a); }
}

contract OwnerSafeBatch {
    function run(ProviderBondV2 bond, address newSlasher, uint256[] calldata cancelIds) external {
        if (newSlasher != address(0)) bond.setSlasher(newSlasher);
        for (uint256 i; i < cancelIds.length; i++) bond.cancelSlash(cancelIds[i]);
    }
}

contract KannPocsFixedTest is Test {
    MockAut AUT;
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;

    function setUp() public { AUT = new MockAut(); }

    function _bond(ProviderBondV2 bond, address who, uint256 amt) internal {
        AUT.mint(who, amt);
        vm.startPrank(who);
        AUT.approve(address(bond), amt);
        bond.deposit(amt);
        vm.stopPrank();
    }

    /// Issue 2 PoC: early, late and twoStep now all leave with 400,000 (one slash, nothing more).
    function test_issue2_lateOrTwoStepExitNoLongerCostsASecondSlash() public {
        address slasher = makeAddr("slasher");
        address payer = makeAddr("payer");
        ProviderBondV2 bond = new ProviderBondV2(IERC20(address(AUT)), makeAddr("owner"), slasher, 100_000e18, 14 days, 3 days, 2_000, 5_000);
        address early = makeAddr("asksAtTheDeadline");
        address late = makeAddr("asksOneSecondLater");
        address twoStep = makeAddr("asksEarlyInTwoSteps");
        address[3] memory creators = [early, late, twoStep];
        uint256[3] memory firstSlash;
        for (uint256 i; i < 3; i++) _bond(bond, creators[i], 500_000e18);
        for (uint256 i; i < 3; i++) {
            vm.prank(slasher);
            firstSlash[i] = bond.proposeSlash(creators[i], 100_000e18, payer, "first");
        }
        vm.warp(block.timestamp + 3 days);
        for (uint256 i; i < 3; i++) bond.executeSlash(firstSlash[i]);
        uint256 next = bond.nextSlashAt(early);
        uint256 slashedAt = next - 30 days;

        vm.warp(slashedAt + 10 days);
        vm.prank(twoStep); bond.requestWithdraw(150_000e18);
        vm.warp(next - 14 days);
        vm.prank(early); bond.requestWithdraw(400_000e18);
        vm.warp(next - 14 days + 1);
        vm.prank(late); bond.requestWithdraw(400_000e18);
        vm.warp(slashedAt + 24 days);
        vm.prank(twoStep); bond.withdraw();
        vm.prank(twoStep); bond.requestWithdraw(250_000e18);

        // at nextSlashAt nobody has anything left in reach of a second slash
        vm.warp(next);
        for (uint256 i; i < 3; i++) {
            vm.expectRevert(ProviderBondV2.AmountTooHigh.selector);
            vm.prank(slasher);
            bond.proposeSlash(creators[i], 1, payer, "second");
        }
        for (uint256 i; i < 3; i++) { vm.prank(creators[i]); bond.withdraw(); }
        assertEq(AUT.balanceOf(early), 400_000e18);
        assertEq(AUT.balanceOf(late), 400_000e18);
        assertEq(AUT.balanceOf(twoStep), 400_000e18);
    }

    /// Issue 4 PoC: the expired slash no longer holds the withdrawal, and no longer blocks a new proposal.
    function test_issue4_expiredSlashNoLongerHoldsTheWithdrawal() public {
        address slasher = makeAddr("slasher");
        ProviderBondV2 bond = new ProviderBondV2(IERC20(address(AUT)), makeAddr("owner"), slasher, 100_000e18, 14 days, 3 days, 2_000, 5_000);
        address creator = makeAddr("creator");
        _bond(bond, creator, 200_000e18);
        vm.prank(creator); bond.requestWithdraw(200_000e18);
        (,, uint64 readyAt) = bond.bonds(creator);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(slasher);
        uint256 id = bond.proposeSlash(creator, 40_000e18, address(0), "lapsed");
        (,,,,, uint64 executableAt,) = bond.slashes(id);   // same 7-field getter as v1
        vm.warp(readyAt);
        assertGt(block.timestamp, uint256(executableAt) + 7 days);
        vm.expectRevert(ProviderBondV2.NotReady.selector);
        bond.executeSlash(id);
        assertEq(bond.activeSlashOf(creator), 0);
        vm.prank(creator); bond.withdraw();                   // no cancel needed
        assertEq(AUT.balanceOf(creator), 200_000e18);
    }

    /// Issue 5 PoC: replacing the slasher alone now leaves the thief with nothing.
    function test_issue5_replacingTheSlasherVoidsItsSlashes() public {
        OwnerSafeBatch safe = new OwnerSafeBatch();
        address thief = makeAddr("stolenSlasherKey");
        address newSlasher = makeAddr("newSlasher");
        ProviderBondV2 bond = new ProviderBondV2(IERC20(address(AUT)), address(safe), thief, 100_000e18, 14 days, 3 days, 2_000, 5_000);
        address[5] memory creators;
        uint256[] memory ids = new uint256[](5);
        for (uint256 i; i < 5; i++) {
            creators[i] = makeAddr(string.concat("creator", vm.toString(i)));
            _bond(bond, creators[i], 500_000e18);
        }
        for (uint256 i; i < 5; i++) {
            vm.prank(thief);
            ids[i] = bond.proposeSlash(creators[i], 100_000e18, thief, "fabricated");
        }
        // A: the owner only replaces the slasher
        vm.warp(block.timestamp + 1 hours);
        safe.run(bond, newSlasher, new uint256[](0));
        vm.warp(block.timestamp + 3 days);
        for (uint256 i; i < 5; i++) {
            vm.expectRevert(ProviderBondV2.StaleSlash.selector);
            vm.prank(thief);
            bond.executeSlash(ids[i]);
            (uint128 amount,,) = bond.bonds(creators[i]);
            assertEq(amount, 500_000e18);
            assertEq(bond.activeSlashOf(creators[i]), 0);
        }
        assertEq(AUT.balanceOf(thief), 0);
        assertEq(AUT.balanceOf(DEAD), 0);
    }
}
