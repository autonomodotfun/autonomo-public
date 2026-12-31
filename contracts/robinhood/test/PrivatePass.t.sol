// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {PrivatePass} from "../src/PrivatePass.sol";

contract MockUsdg is ERC20("USDG", "USDG") {
    PrivatePass public target;
    uint256 public reenterWith;

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 v) external {
        _mint(to, v);
    }

    /// Calls back into the sale during a transfer, as a hostile token would.
    function arm(PrivatePass t, uint256 c) external {
        (target, reenterWith) = (t, c);
    }

    function transferFrom(address from, address to, uint256 v) public override returns (bool) {
        if (reenterWith != 0) {
            uint256 c = reenterWith;
            reenterWith = 0;
            target.buy(c, type(uint256).max);
        }
        return super.transferFrom(from, to, v);
    }
}

contract PrivatePassTest is Test {
    uint256 constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    MockUsdg usdg;
    PrivatePass pass;
    address safe = makeAddr("safe");
    address treasury = makeAddr("treasury");
    address burner = makeAddr("burner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address pricer;
    uint256 pricerKey;

    function setUp() public {
        vm.warp(1_800_000_000);
        (pricer, pricerKey) = makeAddrAndKey("pricer");
        usdg = new MockUsdg();
        pass = new PrivatePass(usdg, burner, safe, treasury, pricer, 2e6);
        address[2] memory w = [alice, bob];
        for (uint256 i; i < 2; i++) {
            usdg.mint(w[i], 1_000e6);
            vm.prank(w[i]);
            usdg.approve(address(pass), type(uint256).max);
        }
    }

    function _sign(uint256 key, address buyer, uint256 until, address target, uint256 chain) internal pure returns (bytes memory) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Autonomo Private Pass"),
                keccak256("1"),
                chain,
                target
            )
        );
        bytes32 s = keccak256(abi.encode(keccak256("HolderPrice(address buyer,uint256 until)"), buyer, until));
        (uint8 v, bytes32 r, bytes32 ss) = vm.sign(key, keccak256(abi.encodePacked("\x19\x01", domain, s)));
        return abi.encodePacked(r, ss, v);
    }

    function _sig(address buyer, uint256 until) internal view returns (bytes memory) {
        return _sign(pricerKey, buyer, until, address(pass), block.chainid);
    }

    function test_buySplitsTheMoneyAtOnceAndKeepsNothing() public {
        vm.expectEmit(address(pass));
        emit PrivatePass.PassSold(0, 11, alice, 2e6, 1e6);
        vm.prank(alice);
        assertEq(pass.buy(11, 2e6), 0);
        assertEq(usdg.balanceOf(burner), 1e6);
        assertEq(usdg.balanceOf(treasury), 1e6);
        assertEq(usdg.balanceOf(address(pass)), 0);
        assertEq(usdg.balanceOf(alice), 998e6);
        assertEq(pass.count(), 1);
        assertTrue(pass.listed(11));
    }

    function test_holderPaysHalfAndHalfOfThatBurns() public {
        uint256 until = block.timestamp + 1 hours;
        bytes memory sig = _sig(alice, until);
        vm.prank(alice);
        pass.buyAsHolder(12, 1e6, until, sig);
        assertEq(usdg.balanceOf(burner), 0.5e6);
        assertEq(usdg.balanceOf(treasury), 0.5e6);
        // The same signature buys again until it ends: it says who has the price, not how many.
        vm.prank(alice);
        pass.buyAsHolder(13, 1e6, until, sig);
    }

    function test_aHolderSignatureIsOnlyForItsWalletTimeContractAndChain() public {
        uint256 until = block.timestamp + 1 hours;
        bytes memory good = _sig(alice, until);
        vm.prank(bob);
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(1, 1e6, until, good);

        vm.startPrank(alice);
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(1, 1e6, until + 1, good);
        bytes memory otherContract = _sign(pricerKey, alice, until, address(this), block.chainid);
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(1, 1e6, until, otherContract);
        bytes memory otherChain = _sign(pricerKey, alice, until, address(pass), 1);
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(1, 1e6, until, otherChain);
        (, uint256 k) = makeAddrAndKey("stranger");
        bytes memory otherKey = _sign(k, alice, until, address(pass), block.chainid);
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(1, 1e6, until, otherKey);
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(1, 1e6, until, "");
        // Too far ahead, then too late. The last second still works.
        uint256 far = block.timestamp + 2 days + 1;
        bytes memory farSig = _sig(alice, far);
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(1, 1e6, far, farSig);
        vm.warp(until);
        pass.buyAsHolder(1, 1e6, until, good);
        vm.warp(until + 1);
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(2, 1e6, until, good);
        vm.stopPrank();
    }

    function test_withoutAPricerNoSignatureWorks() public {
        vm.prank(safe);
        pass.setPricer(address(0));
        uint256 until = block.timestamp + 1;
        bytes memory sig = _sig(alice, until);
        vm.startPrank(alice);
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(1, 1e6, until, sig);
        // A signature that recovers to nobody must not pass for the zero pricer.
        vm.expectRevert(PrivatePass.BadHolderSignature.selector);
        pass.buyAsHolder(1, 1e6, until, new bytes(65));
        vm.stopPrank();
    }

    function test_refusesBadOrRepeatedCommitments() public {
        vm.startPrank(alice);
        vm.expectRevert(PrivatePass.BadCommitment.selector);
        pass.buy(0, 2e6);
        vm.expectRevert(PrivatePass.BadCommitment.selector);
        pass.buy(FIELD, 2e6);
        vm.expectRevert(PrivatePass.BadCommitment.selector);
        pass.buy(type(uint256).max, 2e6);
        pass.buy(FIELD - 1, 2e6);
        vm.expectRevert(PrivatePass.AlreadyListed.selector);
        pass.buy(FIELD - 1, 2e6);
        vm.stopPrank();
        vm.prank(bob);
        vm.expectRevert(PrivatePass.AlreadyListed.selector);
        pass.buy(FIELD - 1, 2e6);
    }

    function test_aPriceChangeCantSurpriseABuyer() public {
        vm.prank(safe);
        pass.setPrice(3e6);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(PrivatePass.PriceAboveMax.selector, 3e6, 2e6));
        pass.buy(1, 2e6);
        pass.buy(1, 3e6);
        vm.stopPrank();
        assertEq(usdg.balanceOf(burner), 1.5e6);
    }

    function test_theListIsReadInPages() public {
        for (uint256 i = 1; i <= 5; i++) {
            vm.prank(alice);
            pass.buy(i * 10, 2e6);
        }
        uint256[] memory p = pass.commitments(0, 2);
        assertEq(p.length, 2);
        assertEq(p[1], 20);
        p = pass.commitments(3, type(uint256).max);
        assertEq(p.length, 2);
        assertEq(p[0], 40);
        assertEq(p[1], 50);
        assertEq(pass.commitments(5, 10).length, 0);
        assertEq(pass.commitments(type(uint256).max, 10).length, 0);
        assertEq(pass.commitments(0, 0).length, 0);
    }

    function test_stoppedSalesSellNothingAndCanStartAgain() public {
        vm.prank(safe);
        pass.setStopped(true);
        uint256 until = block.timestamp + 1;
        bytes memory sig = _sig(alice, until);
        vm.startPrank(alice);
        vm.expectRevert(PrivatePass.SalesStopped.selector);
        pass.buy(1, 2e6);
        vm.expectRevert(PrivatePass.SalesStopped.selector);
        pass.buyAsHolder(1, 2e6, until, sig);
        vm.stopPrank();
        vm.prank(safe);
        pass.setStopped(false);
        vm.prank(alice);
        pass.buy(1, 2e6);
    }

    function test_theListEndsAtTheCircuitsSize() public {
        // Set the array's length to one below the end instead of selling 65,535 passes.
        bytes32 slot = bytes32(uint256(8));
        vm.prank(alice);
        pass.buy(1, 2e6);
        assertEq(uint256(vm.load(address(pass), slot)), 1, "slot of the list");
        vm.store(address(pass), slot, bytes32(uint256((1 << 16) - 1)));
        vm.startPrank(alice);
        assertEq(pass.buy(2, 2e6), (1 << 16) - 1);
        vm.expectRevert(PrivatePass.Full.selector);
        pass.buy(3, 2e6);
        vm.stopPrank();
    }

    function test_onlyTheOwnerSetsThings() public {
        bytes memory no = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice);
        vm.startPrank(alice);
        vm.expectRevert(no);
        pass.setPrice(1e6);
        vm.expectRevert(no);
        pass.setTreasury(alice);
        vm.expectRevert(no);
        pass.setPricer(alice);
        vm.expectRevert(no);
        pass.setStopped(true);
        vm.stopPrank();
        vm.startPrank(safe);
        vm.expectRevert(PrivatePass.RenounceDisabled.selector);
        pass.renounceOwnership();
        vm.expectRevert(PrivatePass.BadPrice.selector);
        pass.setPrice(1);
        vm.expectRevert(PrivatePass.BadPrice.selector);
        pass.setPrice(1_000e6 + 1);
        vm.expectRevert(PrivatePass.ZeroAddress.selector);
        pass.setTreasury(address(0));
        pass.setTreasury(bob);
        pass.transferOwnership(alice);
        assertEq(pass.owner(), safe);
        vm.stopPrank();
        vm.prank(alice);
        pass.buy(1, 2e6);
        assertEq(usdg.balanceOf(bob), 1_001e6);
    }

    function test_badDeploymentsFail() public {
        vm.expectRevert(PrivatePass.ZeroAddress.selector);
        new PrivatePass(IERC20(address(0)), burner, safe, treasury, pricer, 2e6);
        vm.expectRevert(PrivatePass.ZeroAddress.selector);
        new PrivatePass(usdg, address(0), safe, treasury, pricer, 2e6);
        vm.expectRevert(PrivatePass.ZeroAddress.selector);
        new PrivatePass(usdg, burner, safe, address(0), pricer, 2e6);
        vm.expectRevert(PrivatePass.BadPrice.selector);
        new PrivatePass(usdg, burner, safe, treasury, pricer, 0);
        vm.expectRevert();
        new PrivatePass(usdg, burner, address(0), treasury, pricer, 2e6);
    }

    function test_noMoneyNoPass() public {
        address poor = makeAddr("poor");
        vm.startPrank(poor);
        usdg.approve(address(pass), type(uint256).max);
        vm.expectRevert();
        pass.buy(1, 2e6);
        vm.stopPrank();
        // Enough for the burn half only: nothing is sold and nothing is taken.
        usdg.mint(poor, 1.5e6);
        vm.prank(poor);
        vm.expectRevert();
        pass.buy(1, 2e6);
        assertEq(usdg.balanceOf(poor), 1.5e6);
        assertEq(pass.count(), 0);
        assertFalse(pass.listed(1));
    }

    function test_aTokenThatCallsBackCantRepeatAnEntryOrSkipAPayment() public {
        usdg.mint(address(usdg), 10e6);
        vm.prank(address(usdg));
        usdg.approve(address(pass), type(uint256).max);
        // The same commitment from inside the payment: refused.
        usdg.arm(pass, 7);
        vm.prank(alice);
        vm.expectRevert(PrivatePass.AlreadyListed.selector);
        pass.buy(7, 2e6);
        // Another one: sold and paid in full like any other.
        usdg.arm(pass, 8);
        vm.prank(alice);
        pass.buy(7, 2e6);
        assertEq(pass.count(), 2);
        assertEq(usdg.balanceOf(burner) + usdg.balanceOf(treasury), 4e6);
    }

    /// Whatever the price, every unit paid reaches the burner or the treasury, at least half of it the burner.
    function testFuzz_everyUnitIsAccountedFor(uint256 p, uint256 c, bool holder) public {
        p = bound(p, 2, 1_000e6);
        c = bound(c, 1, FIELD - 1);
        vm.prank(safe);
        pass.setPrice(p);
        uint256 before = usdg.balanceOf(alice);
        uint256 until = block.timestamp + 1;
        bytes memory sig = _sig(alice, until);
        vm.prank(alice);
        holder ? pass.buyAsHolder(c, p, until, sig) : pass.buy(c, p);
        uint256 paid = before - usdg.balanceOf(alice);
        assertEq(paid, holder ? (p + 1) / 2 : p);
        assertEq(usdg.balanceOf(burner) + usdg.balanceOf(treasury), paid);
        assertGe(usdg.balanceOf(burner), usdg.balanceOf(treasury));
        assertLe(usdg.balanceOf(burner) - usdg.balanceOf(treasury), 1);
        assertEq(usdg.balanceOf(address(pass)), 0);
    }
}
