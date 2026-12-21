// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {AgentKeys, ISplitterFactory} from "../src/AgentKeys.sol";
import {BurnSplitterFactoryV2} from "../src/BurnSplitterV2.sol";
import {Robinhood} from "../script/Robinhood.sol";

interface IERC20 {
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address) external view returns (uint256);
}

/// AgentKeys against a fork of Robinhood Chain: the deployed BurnSplitterFactoryV2, the real USDG (an upgradeable
/// proxy) and the real $AUTONOMO. Skipped unless ROBINHOOD_RPC_URL is set. Tokens are dealt on the fork.
contract AgentKeysForkTest is Test {
    /// BurnSplitterFactoryV2 as deployed on Robinhood Chain.
    address constant FACTORY = 0x8691b73eBE4064FbAaeF05Ea893cD2e5584b2C37;
    address constant USDG = Robinhood.USDG;
    address constant AUTONOMO = Robinhood.AUTONOMO;

    AgentKeys ak;
    address safe = makeAddr("safe");
    address operator = makeAddr("operator");
    address guardian = makeAddr("guardian");
    address dev = makeAddr("dev");
    address api = makeAddr("api");
    bool forked;

    modifier onFork() {
        // Without ROBINHOOD_RPC_URL these show as skipped, not as passed.
        if (!forked) {
            vm.skip(true);
            return;
        }
        _;
    }

    function setUp() public {
        string memory rpc = vm.envOr("ROBINHOOD_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        forked = true;
        address[] memory payees = new address[](1);
        payees[0] = api;
        ak = new AgentKeys(ISplitterFactory(FACTORY), safe, operator, guardian, 50e6, 1_000_000e18, payees);
    }

    function test_readsTheRealTokensFromTheFactory() public onFork {
        assertEq(ak.usdg(), USDG);
        assertEq(ak.autonomo(), AUTONOMO);
    }

    function _openAndCharge(address token, uint128 total, uint128 perCall, uint128 amount)
        internal
        returns (address splitter)
    {
        deal(token, dev, total);
        vm.startPrank(dev);
        IERC20(token).approve(address(ak), total);
        bytes32 id = ak.open(
            keccak256(abi.encode(token)),
            token,
            total,
            perCall,
            total,
            uint64(block.timestamp + 30 days),
            uint64(block.timestamp)
        );
        vm.stopPrank();
        assertEq(ak.chargeable(id), perCall);
        vm.prank(operator);
        splitter = ak.charge(id, api, amount, "call-1");
        assertEq(splitter, BurnSplitterFactoryV2(FACTORY).splitterOf(api));
        assertEq(IERC20(token).balanceOf(splitter), amount);
        assertEq(IERC20(token).balanceOf(dev), total - amount);
        assertEq(IERC20(token).balanceOf(address(ak)), 0);
    }

    /// A USDG charge lands in the payee's splitter, which then pays 95% to the payee and buys back with 5%.
    function test_usdgChargeReachesTheSplitterAndSplits() public onFork {
        address splitter = _openAndCharge(USDG, 10e6, 1e6, 0.2e6);
        BurnSplitterFactoryV2(FACTORY).deploy(api);
        uint256 before = IERC20(USDG).balanceOf(api);
        (bool ok,) = splitter.call(abi.encodeWithSignature("flush(address)", USDG));
        assertTrue(ok, "flush failed");
        assertEq(IERC20(USDG).balanceOf(api) - before, 0.19e6);
    }

    function test_autonomoChargeReachesTheSplitter() public onFork {
        _openAndCharge(AUTONOMO, 100_000e18, 5_000e18, 1_442e18);
    }

    /// With the real USDG: a payee listed after an allowance was opened isn't paid from it, one opened after is,
    /// and the older one is too once its developer accepts the payees.
    function test_aPayeeListedLaterIsPaidOnlyOnceTheDeveloperAccepts() public onFork {
        address outside = makeAddr("outside payee");
        deal(USDG, dev, 10e6);
        vm.startPrank(dev);
        IERC20(USDG).approve(address(ak), 10e6);
        bytes32 id = ak.open(
            keccak256("older"), USDG, 5e6, 1e6, 5e6, uint64(block.timestamp + 30 days), uint64(block.timestamp)
        );
        vm.stopPrank();
        vm.prank(safe);
        ak.setPayee(outside, true);
        vm.warp(block.timestamp + 1 days);
        assertTrue(ak.isPayee(outside));
        assertFalse(ak.canPay(id, outside));
        vm.prank(operator);
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(id, outside, 1e6, "call-1");
        assertEq(IERC20(USDG).balanceOf(dev), 10e6);

        vm.prank(dev);
        bytes32 newer = ak.open(
            keccak256("newer"), USDG, 5e6, 1e6, 5e6, uint64(block.timestamp + 30 days), uint64(block.timestamp)
        );
        vm.prank(operator);
        address splitter = ak.charge(newer, outside, 1e6, "call-1");
        assertEq(IERC20(USDG).balanceOf(splitter), 1e6);
        assertEq(IERC20(USDG).balanceOf(dev), 9e6);

        vm.prank(dev);
        ak.acceptPayees(id, uint64(block.timestamp));
        assertTrue(ak.canPay(id, outside));
        vm.prank(operator);
        ak.charge(id, outside, 1e6, "call-1");
        assertEq(IERC20(USDG).balanceOf(splitter), 2e6);
        assertEq(IERC20(USDG).balanceOf(dev), 8e6);
    }

    /// The developer revoking the USDG approval stops charges at once, with the real token's own error.
    function test_revokingTheRealApprovalStopsCharges() public onFork {
        deal(USDG, dev, 10e6);
        vm.startPrank(dev);
        IERC20(USDG).approve(address(ak), 10e6);
        bytes32 id =
            ak.open(keccak256("r"), USDG, 10e6, 1e6, 10e6, uint64(block.timestamp + 1 days), uint64(block.timestamp));
        IERC20(USDG).approve(address(ak), 0);
        vm.stopPrank();
        assertEq(ak.chargeable(id), 0);
        vm.prank(operator);
        vm.expectRevert();
        ak.charge(id, api, 1e6, "call-1");
    }
}
