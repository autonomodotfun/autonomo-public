// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PrivatePass} from "../src/PrivatePass.sol";
import {BuybackBurner} from "../src/BuybackBurner.sol";
import {Robinhood} from "../script/Robinhood.sol";

/// PrivatePass against a fork of Robinhood Chain: the real USDG and the deployed BuybackBurner, all the way to the burn.
/// Skipped unless ROBINHOOD_RPC_URL is set. Tokens are dealt on the fork.
contract PrivatePassForkTest is Test {
    BuybackBurner constant BURNER = BuybackBurner(0x4d0D18a0EcbA457a4A8DB093553EaDEC37D08464);
    IERC20 constant USDG = IERC20(Robinhood.USDG);
    IERC20 constant AUTONOMO = IERC20(Robinhood.AUTONOMO);

    function test_aPassPaidInRealUsdgEndsInARealBurn() public {
        string memory rpc = vm.envOr("ROBINHOOD_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        address safe = makeAddr("safe");
        address buyer = makeAddr("buyer");
        PrivatePass pass = new PrivatePass(USDG, address(BURNER), safe, safe, address(0), 2e6);

        deal(address(USDG), buyer, 200e6);
        uint256 burnerBefore = USDG.balanceOf(address(BURNER));
        vm.startPrank(buyer);
        USDG.approve(address(pass), 200e6);
        for (uint256 i = 1; i <= 100; i++) {
            pass.buy(i, 2e6);
        }
        vm.stopPrank();
        assertEq(USDG.balanceOf(buyer), 0);
        assertEq(USDG.balanceOf(safe), 100e6);
        assertEq(USDG.balanceOf(address(BURNER)) - burnerBefore, 100e6);
        assertEq(USDG.balanceOf(address(pass)), 0);
        assertEq(pass.commitments(0, 1000).length, 100);

        uint256 deadBefore = AUTONOMO.balanceOf(BURNER.DEAD());
        vm.prank(BURNER.keeper());
        uint256 burned = BURNER.buyAndBurn(100e6, 1);
        assertEq(AUTONOMO.balanceOf(BURNER.DEAD()) - deadBefore, burned);
        emit log_named_decimal_uint("AUTONOMO burned for 100 passes", burned, 18);
        assertGt(burned, 0);
    }
}
