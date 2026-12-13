// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {AgentAllowance, ISplitterFactory, SafeTransferFrom} from "../src/AgentAllowance.sol";
import {BurnSplitterFactoryV2} from "../src/BurnSplitterV2.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// A plain ERC-20 for the tests.
contract Token {
    string public name;
    uint8 public decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory name_, uint8 decimals_) {
        name = name_;
        decimals = decimals_;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) public virtual returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// A token whose transferFrom calls back into charge(), as a hostile token would.
contract ReenteringToken is Token {
    AgentAllowance public target;
    bytes public callback;

    constructor() Token("Reenter", 6) {}

    function arm(AgentAllowance target_, bytes calldata callback_) external {
        target = target_;
        callback = callback_;
    }

    function transferFrom(address from, address to, uint256 amount) public override returns (bool) {
        if (address(target) != address(0)) {
            (bool ok, bytes memory ret) = address(target).call(callback);
            if (!ok) {
                assembly {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }
        return super.transferFrom(from, to, amount);
    }
}

/// A token whose transferFrom returns false instead of reverting.
contract FalseToken is Token {
    constructor() Token("False", 6) {}

    function transferFrom(address, address, uint256) public pure override returns (bool) {
        return false;
    }
}

/// A token whose functions return nothing.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external {
        allowance[msg.sender][spender] = amount;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

contract AgentAllowanceTest is Test {
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;

    Token usdg;
    Token autonomo;
    BurnSplitterFactoryV2 factory;
    AgentAllowance aa;

    address safe = makeAddr("safe"); // owner
    address operator = makeAddr("operator");
    address guardian = makeAddr("guardian"); // can only pause
    address buyback = makeAddr("buyback");
    address registry = makeAddr("registry");
    address dev = makeAddr("dev"); // the developer who opens an allowance
    address api = makeAddr("api"); // a listed API payee
    address thief = makeAddr("thief");

    bytes32 constant KEY_HASH = keccak256("agent key");
    uint128 constant MAX_USDG = 50e6; // $50
    uint128 constant MAX_AUTONOMO = 1_000_000e18;
    uint128 constant TOTAL = 20e6; // $20
    uint128 constant PER_CALL = 0.5e6; // $0.50
    uint64 expiry;
    bytes32 id;

    event Opened(
        bytes32 indexed id,
        address indexed owner,
        bytes32 keyHash,
        address token,
        uint128 totalCap,
        uint128 perCallCap,
        uint128 dailyCap,
        uint64 expiry
    );
    event Charged(
        bytes32 indexed id,
        address indexed owner,
        address indexed recipient,
        address token,
        uint128 amount,
        bytes32 callId,
        address splitter
    );

    function setUp() public {
        vm.warp(1_800_000_000);
        usdg = new Token("USDG", 6);
        autonomo = new Token("AUTONOMO", 18);
        factory = new BurnSplitterFactoryV2(address(autonomo), address(usdg), buyback, registry);
        aa = new AgentAllowance(
            ISplitterFactory(address(factory)), safe, operator, guardian, MAX_USDG, MAX_AUTONOMO, _one(api)
        );

        expiry = uint64(block.timestamp + 30 days);
        usdg.mint(dev, 100e6);
        vm.startPrank(dev);
        usdg.approve(address(aa), TOTAL);
        id = aa.open(KEY_HASH, address(usdg), TOTAL, PER_CALL, TOTAL, expiry);
        vm.stopPrank();
    }

    function _one(address a) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = a;
    }

    function _charge(uint128 amount, bytes32 callId) internal returns (address) {
        vm.prank(operator);
        return aa.charge(id, api, amount, callId);
    }

    // ------------------------------------------------------------------ constructor

    function test_constructor_readsTokensFromFactory() public view {
        assertEq(aa.usdg(), address(usdg));
        assertEq(aa.autonomo(), address(autonomo));
        assertEq(address(aa.factory()), address(factory));
        assertEq(aa.owner(), safe);
        assertEq(aa.operator(), operator);
        assertEq(aa.maxTotalCap(address(usdg)), MAX_USDG);
        assertEq(aa.maxTotalCap(address(autonomo)), MAX_AUTONOMO);
    }

    function test_constructor_revertsOnZero() public {
        vm.expectRevert(AgentAllowance.ZeroAddress.selector);
        new AgentAllowance(ISplitterFactory(address(0)), safe, operator, guardian, 1, 1, _one(api));
        vm.expectRevert(AgentAllowance.ZeroAddress.selector);
        new AgentAllowance(ISplitterFactory(address(factory)), safe, address(0), guardian, 1, 1, _one(api));
        vm.expectRevert(AgentAllowance.ZeroAddress.selector);
        new AgentAllowance(ISplitterFactory(address(factory)), safe, operator, guardian, 1, 1, _one(address(0)));
    }

    function test_constructor_payeesArePayableAtOnce() public view {
        assertTrue(aa.isPayee(api));
        assertEq(aa.payeeFrom(api), block.timestamp);
        assertFalse(aa.isPayee(thief));
    }

    // ------------------------------------------------------------------ open

    function test_open_storesAndEmits() public {
        bytes32 kh = keccak256("second");
        bytes32 expected = aa.idOf(dev, kh);
        vm.expectEmit();
        emit Opened(expected, dev, kh, address(usdg), 5e6, 1e6, 5e6, expiry);
        vm.prank(dev);
        bytes32 got = aa.open(kh, address(usdg), 5e6, 1e6, 5e6, expiry);
        assertEq(got, expected);
        AgentAllowance.Allowance memory a = aa.allowanceOf(got);
        assertEq(a.owner, dev);
        assertEq(a.token, address(usdg));
        assertEq(a.totalCap, 5e6);
        assertEq(a.perCallCap, 1e6);
        assertEq(a.spent, 0);
        assertEq(a.expiry, expiry);
        assertFalse(a.closed);
    }

    function test_open_inAutonomo() public {
        vm.prank(dev);
        bytes32 got = aa.open(keccak256("a"), address(autonomo), 100_000e18, 5_000e18, 100_000e18, expiry);
        assertEq(aa.allowanceOf(got).token, address(autonomo));
    }

    function test_open_revertsOnOtherToken() public {
        Token other = new Token("X", 18);
        vm.prank(dev);
        vm.expectRevert(AgentAllowance.BadToken.selector);
        aa.open(keccak256("a"), address(other), 1, 1, 1, expiry);
    }

    function test_open_revertsOnBadCaps() public {
        vm.startPrank(dev);
        vm.expectRevert(AgentAllowance.BadCaps.selector);
        aa.open(keccak256("a"), address(usdg), 1e6, 0, 1e6, expiry); // no cap per call
        vm.expectRevert(AgentAllowance.BadCaps.selector);
        aa.open(keccak256("a"), address(usdg), 1e6, 2e6, 1e6, expiry); // cap per call over the total
        vm.expectRevert(AgentAllowance.BadCaps.selector);
        aa.open(keccak256("a"), address(usdg), MAX_USDG + 1, 1e6, MAX_USDG + 1, expiry); // over the contract's ceiling
        vm.expectRevert(AgentAllowance.BadCaps.selector);
        aa.open(keccak256("a"), address(usdg), 0, 0, 0, expiry);
        vm.stopPrank();
    }

    function test_open_revertsOnBadExpiry() public {
        vm.startPrank(dev);
        vm.expectRevert(AgentAllowance.BadExpiry.selector);
        aa.open(keccak256("a"), address(usdg), 1e6, 1e6, 1e6, uint64(block.timestamp));
        vm.expectRevert(AgentAllowance.BadExpiry.selector);
        aa.open(keccak256("a"), address(usdg), 1e6, 1e6, 1e6, uint64(block.timestamp + 365 days + 1));
        vm.stopPrank();
    }

    function test_open_revertsWhenAlreadyOpen() public {
        vm.prank(dev);
        vm.expectRevert(AgentAllowance.AlreadyOpen.selector);
        aa.open(KEY_HASH, address(usdg), TOTAL, PER_CALL, TOTAL, expiry);
    }

    /// Someone who sees a key hash in a pending transaction and opens it first gets another id: the developer's
    /// own open still works, and the two allowances are separate.
    function test_open_sameKeyHashFromAnotherWalletIsAnotherAllowance() public {
        vm.prank(thief);
        bytes32 theirs = aa.open(KEY_HASH, address(usdg), 1e6, 1e6, 1e6, expiry);
        assertTrue(theirs != id);
        assertEq(aa.allowanceOf(id).owner, dev);
        assertEq(aa.allowanceOf(theirs).owner, thief);
    }

    function test_open_revertsWhenTokenCeilingIsZero() public {
        vm.prank(safe);
        aa.setMaxTotalCap(address(autonomo), 0);
        vm.prank(dev);
        vm.expectRevert(AgentAllowance.BadCaps.selector);
        aa.open(keccak256("a"), address(autonomo), 1e18, 1e18, 1e18, expiry);
    }

    // ------------------------------------------------------------------ charge

    function test_charge_movesFromOwnerToSplitter() public {
        address splitter = factory.splitterOf(api);
        vm.expectEmit();
        emit Charged(id, dev, api, address(usdg), 0.2e6, "call-1", splitter);
        address got = _charge(0.2e6, "call-1");
        assertEq(got, splitter);
        assertEq(usdg.balanceOf(dev), 100e6 - 0.2e6);
        assertEq(usdg.balanceOf(splitter), 0.2e6);
        assertEq(usdg.balanceOf(address(aa)), 0, "the contract never holds funds");
        assertEq(aa.allowanceOf(id).spent, 0.2e6);
        assertTrue(aa.charged(id, "call-1"));
    }

    /// End to end with the real factory: the charge lands in the payee's splitter, and a flush splits it 95/5.
    function test_charge_thenFlush_splitsUsdg() public {
        _charge(0.4e6, "call-1");
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdg);
        factory.flush(api, tokens);
        assertEq(usdg.balanceOf(api), 0.38e6); // 95%
        assertEq(usdg.balanceOf(buyback), 0.02e6); // 5% to the buyback
    }

    function test_charge_thenFlush_burnsAutonomo() public {
        autonomo.mint(dev, 10_000e18);
        vm.startPrank(dev);
        autonomo.approve(address(aa), 10_000e18);
        bytes32 aid = aa.open(keccak256("a"), address(autonomo), 10_000e18, 1_000e18, 10_000e18, expiry);
        vm.stopPrank();
        vm.prank(operator);
        aa.charge(aid, api, 1_000e18, "call-1");
        address[] memory tokens = new address[](1);
        tokens[0] = address(autonomo);
        factory.flush(api, tokens);
        assertEq(autonomo.balanceOf(api), 950e18);
        assertEq(autonomo.balanceOf(DEAD), 50e18);
    }

    function test_charge_onlyOperator() public {
        vm.prank(dev);
        vm.expectRevert(AgentAllowance.NotOperator.selector);
        aa.charge(id, api, 0.1e6, "c");
        vm.prank(safe); // not even the owner
        vm.expectRevert(AgentAllowance.NotOperator.selector);
        aa.charge(id, api, 0.1e6, "c");
    }

    function test_charge_revertsOnUnknownAllowance() public {
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.UnknownAllowance.selector);
        aa.charge(keccak256("nope"), api, 0.1e6, "c");
    }

    function test_charge_revertsOnZeroAmount() public {
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.ZeroAmount.selector);
        aa.charge(id, api, 0, "c");
    }

    function test_charge_revertsOverPerCallCap() public {
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.OverPerCallCap.selector);
        aa.charge(id, api, PER_CALL + 1, "c");
    }

    function test_charge_revertsOverTotalCap() public {
        // 40 calls at the cap per call use the $20 exactly; the 41st is refused whatever its size.
        for (uint256 i; i < 40; i++) {
            _charge(PER_CALL, bytes32(i + 1));
        }
        assertEq(aa.allowanceOf(id).spent, TOTAL);
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.OverTotalCap.selector);
        aa.charge(id, api, 1, "last");
    }

    function test_charge_revertsAfterExpiry() public {
        vm.warp(expiry); // the last second still works
        _charge(0.1e6, "c1");
        vm.warp(uint256(expiry) + 1);
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.AllowanceExpired.selector);
        aa.charge(id, api, 0.1e6, "c2");
    }

    function test_charge_revertsOnSameCallIdTwice() public {
        _charge(0.1e6, "c1");
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.AlreadyCharged.selector);
        aa.charge(id, api, 0.1e6, "c1");
    }

    /// The same call id on another allowance is another call.
    function test_charge_sameCallIdOnAnotherAllowance() public {
        vm.startPrank(dev);
        usdg.approve(address(aa), TOTAL * 2);
        bytes32 other = aa.open(keccak256("b"), address(usdg), TOTAL, PER_CALL, TOTAL, expiry);
        vm.stopPrank();
        _charge(0.1e6, "c1");
        vm.prank(operator);
        aa.charge(other, api, 0.1e6, "c1");
        assertEq(aa.allowanceOf(other).spent, 0.1e6);
    }

    /// A stolen operator key cannot pay itself: only listed payees' splitters can receive.
    function test_charge_revertsOnUnlistedPayee() public {
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.PayeeNotListed.selector);
        aa.charge(id, thief, 0.1e6, "c");
        assertEq(usdg.balanceOf(dev), 100e6);
    }

    function test_charge_revertsOnceApiIsUnlisted() public {
        vm.prank(safe);
        aa.setPayee(api, false);
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.PayeeNotListed.selector);
        aa.charge(id, api, 0.1e6, "c");
    }

    function test_charge_revertsWithoutTokenApproval() public {
        vm.prank(dev);
        usdg.approve(address(aa), 0); // the developer's own off switch
        vm.prank(operator);
        vm.expectRevert();
        aa.charge(id, api, 0.1e6, "c");
        assertEq(aa.allowanceOf(id).spent, 0, "a failed charge spends nothing");
        assertFalse(aa.charged(id, "c"));
    }

    function test_charge_revertsWithoutBalance() public {
        vm.prank(dev);
        usdg.transfer(thief, 100e6);
        vm.prank(operator);
        vm.expectRevert();
        aa.charge(id, api, 0.1e6, "c");
    }

    function test_charge_revertsWhenPaused() public {
        vm.prank(safe);
        aa.pause();
        vm.prank(operator);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        aa.charge(id, api, 0.1e6, "c");
    }

    // ------------------------------------------------------------------ close

    function test_close_stopsCharges() public {
        _charge(0.1e6, "c1");
        vm.prank(dev);
        aa.close(id);
        assertTrue(aa.allowanceOf(id).closed);
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.AllowanceClosed.selector);
        aa.charge(id, api, 0.1e6, "c2");
    }

    function test_close_onlyAllowanceOwner() public {
        vm.prank(thief);
        vm.expectRevert(AgentAllowance.NotAllowanceOwner.selector);
        aa.close(id);
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.NotAllowanceOwner.selector);
        aa.close(id);
        vm.prank(safe);
        vm.expectRevert(AgentAllowance.NotAllowanceOwner.selector);
        aa.close(id);
    }

    function test_close_revertsOnUnknownOrTwice() public {
        vm.prank(dev);
        vm.expectRevert(AgentAllowance.UnknownAllowance.selector);
        aa.close(keccak256("nope"));
        vm.startPrank(dev);
        aa.close(id);
        vm.expectRevert(AgentAllowance.AllowanceClosed.selector);
        aa.close(id);
        vm.stopPrank();
    }

    function test_close_worksWhilePaused() public {
        vm.prank(safe);
        aa.pause();
        vm.prank(dev);
        aa.close(id);
        assertTrue(aa.allowanceOf(id).closed);
    }

    function test_closedIdCannotBeOpenedAgain() public {
        vm.startPrank(dev);
        aa.close(id);
        vm.expectRevert(AgentAllowance.AlreadyOpen.selector);
        aa.open(KEY_HASH, address(usdg), TOTAL, PER_CALL, TOTAL, expiry);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ chargeable

    function test_chargeable_isTheLowestLimit() public {
        assertEq(aa.chargeable(id), PER_CALL); // the cap per call
        vm.prank(dev);
        usdg.approve(address(aa), 0.3e6);
        assertEq(aa.chargeable(id), 0.3e6); // the approval
        vm.prank(dev);
        usdg.approve(address(aa), TOTAL);
        vm.prank(dev);
        usdg.transfer(thief, 100e6 - 0.2e6);
        assertEq(aa.chargeable(id), 0.2e6); // the balance
    }

    function test_chargeable_followsWhatIsLeft() public {
        vm.prank(dev);
        usdg.approve(address(aa), type(uint256).max);
        for (uint256 i; i < 39; i++) {
            _charge(PER_CALL, bytes32(i + 1));
        }
        _charge(0.3e6, "x");
        assertEq(aa.chargeable(id), 0.2e6); // $20 - 39 * $0.50 - $0.30
    }

    function test_chargeable_zeroWhenClosedExpiredPausedOrUnknown() public {
        assertEq(aa.chargeable(keccak256("nope")), 0);
        vm.prank(safe);
        aa.pause();
        assertEq(aa.chargeable(id), 0);
        vm.prank(safe);
        aa.unpause();
        assertEq(aa.chargeable(id), PER_CALL);
        uint256 snap = vm.snapshotState();
        vm.warp(uint256(expiry) + 1);
        assertEq(aa.chargeable(id), 0);
        vm.revertToState(snap);
        vm.prank(dev);
        aa.close(id);
        assertEq(aa.chargeable(id), 0);
    }

    // ------------------------------------------------------------------ owner

    /// A new operator charges only a day after it is named; the old one keeps charging until then, then stops.
    function test_setOperator_takesEffectAfterTheDelay() public {
        address next = makeAddr("next");
        vm.prank(safe);
        aa.setOperator(next);
        assertEq(aa.operator(), operator);
        assertEq(aa.pendingOperator(), next);
        vm.prank(next);
        vm.expectRevert(AgentAllowance.NotOperator.selector);
        aa.charge(id, api, 0.1e6, "c0");
        _charge(0.1e6, "c1"); // no gap for a planned change

        vm.warp(block.timestamp + 1 days - 1);
        assertEq(aa.operator(), operator);
        vm.warp(block.timestamp + 1);
        assertEq(aa.operator(), next);
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.NotOperator.selector);
        aa.charge(id, api, 0.1e6, "c2");
        vm.prank(next);
        aa.charge(id, api, 0.1e6, "c2");
    }

    /// Naming another operator before the delay has passed replaces the pending one and restarts the wait.
    function test_setOperator_replacesAPendingOne() public {
        address a1 = makeAddr("a1");
        address a2 = makeAddr("a2");
        vm.prank(safe);
        aa.setOperator(a1);
        vm.warp(block.timestamp + 12 hours);
        vm.prank(safe);
        aa.setOperator(a2);
        vm.warp(block.timestamp + 12 hours); // a1's day has passed, but it was replaced
        assertEq(aa.operator(), operator);
        vm.warp(block.timestamp + 12 hours);
        assertEq(aa.operator(), a2);
    }

    /// Once a new operator is active, naming a third keeps the second in place meanwhile (not the first).
    function test_setOperator_afterAnActiveChangeKeepsTheActiveOne() public {
        address a1 = makeAddr("a1");
        address a2 = makeAddr("a2");
        vm.prank(safe);
        aa.setOperator(a1);
        vm.warp(block.timestamp + 1 days);
        vm.prank(safe);
        aa.setOperator(a2);
        assertEq(aa.operator(), a1);
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.NotOperator.selector);
        aa.charge(id, api, 0.1e6, "c");
    }

    /// The case that matters: the owner is itself a listed payee, as the Safe is for the official APIs. A stolen
    /// owner key names itself operator, but cannot charge for a day, and the developer closes in time.
    function test_stolenOwnerKey_cannotChargeAtOnce_evenAsAListedPayee() public {
        AgentAllowance a = new AgentAllowance(
            ISplitterFactory(address(factory)), safe, operator, guardian, MAX_USDG, MAX_AUTONOMO, _one(safe)
        );
        vm.startPrank(dev);
        usdg.approve(address(a), TOTAL);
        bytes32 aid = a.open(KEY_HASH, address(usdg), TOTAL, PER_CALL, TOTAL, expiry);
        vm.stopPrank();

        vm.startPrank(safe); // the thief holds the owner key
        a.setOperator(safe);
        vm.expectRevert(AgentAllowance.NotOperator.selector);
        a.charge(aid, safe, PER_CALL, "c");
        vm.stopPrank();

        vm.prank(dev);
        a.close(aid);
        vm.warp(block.timestamp + 1 days);
        vm.prank(safe);
        vm.expectRevert(AgentAllowance.AllowanceClosed.selector);
        a.charge(aid, safe, PER_CALL, "c");
        assertEq(usdg.balanceOf(dev), 100e6);
    }

    /// Pausing is immediate: the answer to a lost operator key.
    function test_pause_stopsACompromisedOperatorAtOnce() public {
        _charge(0.1e6, "c1");
        vm.prank(safe);
        aa.pause();
        vm.prank(operator);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        aa.charge(id, api, 0.1e6, "c2");
    }

    function test_ownerFunctions_onlyOwner() public {
        vm.startPrank(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        aa.setOperator(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        aa.setPayee(thief, true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        aa.setMaxTotalCap(address(usdg), type(uint128).max);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        aa.setGuardian(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        aa.unpause();
        // Pausing is the owner's or the guardian's, never the operator's.
        vm.expectRevert(AgentAllowance.NotPauser.selector);
        aa.pause();
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ guardian

    function test_guardian_canPauseAndNothingElse() public {
        assertEq(aa.guardian(), guardian);
        vm.startPrank(guardian);
        vm.expectRevert(AgentAllowance.NotOperator.selector);
        aa.charge(id, api, PER_CALL, "g1");
        aa.pause();
        assertTrue(aa.paused());
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        aa.unpause();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        aa.setOperator(guardian);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        aa.setPayee(guardian, true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        aa.setGuardian(thief);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        aa.setMaxTotalCap(address(usdg), 1);
        vm.stopPrank();
        // A pause by the guardian stops charges, and only the owner lifts it.
        vm.prank(operator);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        aa.charge(id, api, PER_CALL, "c1");
        assertEq(aa.chargeable(id), 0);
        vm.prank(safe);
        aa.unpause();
        _charge(PER_CALL, "c1");
    }

    function test_guardian_ownerReplacesOrRemovesIt() public {
        vm.prank(safe);
        aa.setGuardian(thief);
        vm.prank(guardian);
        vm.expectRevert(AgentAllowance.NotPauser.selector);
        aa.pause();
        vm.prank(safe);
        aa.setGuardian(address(0));
        vm.prank(thief);
        vm.expectRevert(AgentAllowance.NotPauser.selector);
        aa.pause();
        // With no guardian, the owner still pauses.
        vm.prank(safe);
        aa.pause();
        assertTrue(aa.paused());
    }

    function test_guardian_zeroAtDeployIsNone() public {
        AgentAllowance a = new AgentAllowance(
            ISplitterFactory(address(factory)), safe, operator, address(0), MAX_USDG, MAX_AUTONOMO, _one(api)
        );
        assertEq(a.guardian(), address(0));
        vm.prank(address(0));
        vm.expectRevert(AgentAllowance.NotPauser.selector);
        a.pause();
    }

    // ------------------------------------------------------------------ daily cap

    function _openDaily(uint128 total, uint128 perCall, uint128 daily) internal returns (bytes32 aid) {
        vm.startPrank(dev);
        usdg.approve(address(aa), total + TOTAL);
        aid = aa.open(keccak256("daily"), address(usdg), total, perCall, daily, expiry);
        vm.stopPrank();
    }

    function test_daily_capsEachUtcDayAndResetsAtMidnight() public {
        bytes32 aid = _openDaily(10e6, 1e6, 2e6);
        vm.warp((block.timestamp / 1 days + 1) * 1 days - 60); // one minute before 00:00 UTC
        vm.startPrank(operator);
        aa.charge(aid, api, 1e6, "d1");
        aa.charge(aid, api, 1e6, "d2");
        vm.expectRevert(AgentAllowance.OverDailyCap.selector);
        aa.charge(aid, api, 1, "d3");
        assertEq(aa.chargeable(aid), 0);
        vm.warp(block.timestamp + 60); // 00:00 UTC
        assertEq(aa.chargeable(aid), 1e6);
        aa.charge(aid, api, 1e6, "d3");
        aa.charge(aid, api, 0.5e6, "d4");
        assertEq(aa.chargeable(aid), 0.5e6);
        vm.expectRevert(AgentAllowance.OverDailyCap.selector);
        aa.charge(aid, api, 0.6e6, "d5");
        vm.stopPrank();
        AgentAllowance.Allowance memory a = aa.allowanceOf(aid);
        assertEq(a.spent, 3.5e6);
        assertEq(a.daySpent, 1.5e6);
        assertEq(a.day, block.timestamp / 1 days);
    }

    function test_daily_skippedDaysDontCarryOver() public {
        bytes32 aid = _openDaily(10e6, 1e6, 1e6);
        _chargeOn(aid, 1e6, "s1");
        vm.warp(block.timestamp + 5 days);
        // Five quiet days give one day's cap, not six.
        _chargeOn(aid, 1e6, "s2");
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.OverDailyCap.selector);
        aa.charge(aid, api, 1, "s3");
    }

    function test_daily_totalCapStillBinds() public {
        bytes32 aid = _openDaily(2e6, 1e6, 2e6);
        _chargeOn(aid, 1e6, "t1");
        _chargeOn(aid, 1e6, "t2");
        vm.warp(block.timestamp + 1 days);
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.OverTotalCap.selector);
        aa.charge(aid, api, 1, "t3");
    }

    function test_daily_openChecksItsPlace() public {
        vm.startPrank(dev);
        vm.expectRevert(AgentAllowance.BadCaps.selector);
        aa.open(keccak256("x"), address(usdg), 5e6, 1e6, 0.5e6, expiry); // under the cap per call
        vm.expectRevert(AgentAllowance.BadCaps.selector);
        aa.open(keccak256("x"), address(usdg), 5e6, 1e6, 6e6, expiry); // over the total
        aa.open(keccak256("x"), address(usdg), 5e6, 1e6, 1e6, expiry); // equal to the cap per call is fine
        vm.stopPrank();
    }

    function _chargeOn(bytes32 aid, uint128 amount, bytes32 callId) internal {
        vm.prank(operator);
        aa.charge(aid, api, amount, callId);
    }

    function test_ownerFunctions_revertOnZeroOrOtherToken() public {
        vm.startPrank(safe);
        vm.expectRevert(AgentAllowance.ZeroAddress.selector);
        aa.setOperator(address(0));
        vm.expectRevert(AgentAllowance.ZeroAddress.selector);
        aa.setPayee(address(0), true);
        vm.expectRevert(AgentAllowance.BadToken.selector);
        aa.setMaxTotalCap(address(1), 1);
        vm.stopPrank();
    }

    /// Lowering the ceiling does not touch allowances already open.
    function test_setMaxTotalCap_keepsOpenAllowances() public {
        vm.prank(safe);
        aa.setMaxTotalCap(address(usdg), 1e6);
        _charge(PER_CALL, "c1");
        assertEq(aa.allowanceOf(id).totalCap, TOTAL);
        vm.prank(dev);
        vm.expectRevert(AgentAllowance.BadCaps.selector);
        aa.open(keccak256("b"), address(usdg), 2e6, 1e6, 2e6, expiry);
    }

    function test_pause_blocksOpen() public {
        vm.prank(safe);
        aa.pause();
        vm.prank(dev);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        aa.open(keccak256("b"), address(usdg), 1e6, 1e6, 1e6, expiry);
    }

    function test_ownership_isTwoStepAndCannotBeRenounced() public {
        address next = makeAddr("nextSafe");
        vm.prank(safe);
        aa.transferOwnership(next);
        assertEq(aa.owner(), safe);
        vm.prank(next);
        aa.acceptOwnership();
        assertEq(aa.owner(), next);
        vm.prank(next);
        vm.expectRevert(AgentAllowance.RenounceDisabled.selector);
        aa.renounceOwnership();
    }

    // ------------------------------------------------------------------ payee delay

    /// A payee listed after deployment can't be paid for a day: a stolen owner key can't list itself and take funds
    /// at once, even holding the operator key too.
    function test_newPayee_waitsTheDelay() public {
        vm.prank(safe);
        aa.setPayee(thief, true);
        assertFalse(aa.isPayee(thief));
        vm.prank(operator); // the thief holds the operator key too
        vm.expectRevert(AgentAllowance.PayeeNotListed.selector);
        aa.charge(id, thief, PER_CALL, "c");

        vm.warp(block.timestamp + 1 days - 1);
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.PayeeNotListed.selector);
        aa.charge(id, thief, PER_CALL, "c");

        // The developer saw the listing and closed in time.
        vm.prank(dev);
        aa.close(id);
        vm.warp(block.timestamp + 1);
        assertTrue(aa.isPayee(thief));
        vm.prank(operator);
        vm.expectRevert(AgentAllowance.AllowanceClosed.selector);
        aa.charge(id, thief, PER_CALL, "c");
        assertEq(usdg.balanceOf(dev), 100e6);
    }

    function test_newPayee_payableAfterTheDelay() public {
        address api2 = makeAddr("api2");
        vm.prank(safe);
        aa.setPayee(api2, true);
        vm.warp(block.timestamp + 1 days);
        vm.prank(operator);
        aa.charge(id, api2, PER_CALL, "c");
        assertEq(usdg.balanceOf(factory.splitterOf(api2)), PER_CALL);
    }

    function test_setPayee_listingTwiceKeepsTheFirstDate() public {
        address api2 = makeAddr("api2");
        vm.prank(safe);
        aa.setPayee(api2, true);
        uint64 from = aa.payeeFrom(api2);
        vm.warp(block.timestamp + 12 hours);
        vm.prank(safe);
        aa.setPayee(api2, true);
        assertEq(aa.payeeFrom(api2), from);
        vm.prank(safe);
        aa.setPayee(api, true); // a deployment payee stays payable
        assertTrue(aa.isPayee(api));
    }

    function test_setPayee_removedAtOnceAndRelistedWaitsAgain() public {
        vm.prank(safe);
        aa.setPayee(api, false);
        assertFalse(aa.isPayee(api));
        assertEq(aa.payeeFrom(api), 0);
        vm.prank(safe);
        aa.setPayee(api, true);
        assertFalse(aa.isPayee(api));
        vm.warp(block.timestamp + 1 days);
        assertTrue(aa.isPayee(api));
    }

    // ------------------------------------------------------------------ hostile tokens

    function _deployWithRaw(address token) internal returns (AgentAllowance a, bytes32 aid) {
        BurnSplitterFactoryV2 f = new BurnSplitterFactoryV2(address(autonomo), token, buyback, registry);
        a = new AgentAllowance(
            ISplitterFactory(address(f)), safe, operator, guardian, MAX_USDG, MAX_AUTONOMO, _one(api)
        );
        vm.prank(dev);
        aid = a.open(KEY_HASH, token, TOTAL, PER_CALL, TOTAL, expiry);
    }

    function _deployWith(Token token) internal returns (AgentAllowance a, bytes32 aid) {
        (a, aid) = _deployWithRaw(address(token));
        token.mint(dev, 100e6);
        vm.prank(dev);
        token.approve(address(a), TOTAL);
    }

    /// A token that calls charge() again from inside transferFrom is stopped by the guard, even as the operator.
    function test_charge_cannotBeReentered() public {
        ReenteringToken bad = new ReenteringToken();
        (AgentAllowance a, bytes32 aid) = _deployWith(bad);
        vm.prank(safe);
        a.setOperator(address(bad)); // worst case: the token itself is the operator
        vm.warp(block.timestamp + 1 days);
        bad.arm(a, abi.encodeCall(AgentAllowance.charge, (aid, api, PER_CALL, "inner")));
        vm.prank(address(bad));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        a.charge(aid, api, PER_CALL, "outer");
        assertEq(a.allowanceOf(aid).spent, 0);
    }

    /// A token that answers false instead of reverting does not count as paid.
    function test_charge_revertsWhenTokenReturnsFalse() public {
        FalseToken bad = new FalseToken();
        (AgentAllowance a, bytes32 aid) = _deployWith(bad);
        vm.prank(operator);
        vm.expectRevert(SafeTransferFrom.TransferFailed.selector);
        a.charge(aid, api, PER_CALL, "c");
        assertEq(a.allowanceOf(aid).spent, 0);
    }

    /// A token that returns nothing at all (as USDT does) still pays.
    function test_charge_worksWithTokenThatReturnsNothing() public {
        NoReturnToken quiet = new NoReturnToken();
        (AgentAllowance a, bytes32 aid) = _deployWithRaw(address(quiet));
        quiet.mint(dev, 100e6);
        vm.prank(dev);
        quiet.approve(address(a), TOTAL);
        vm.prank(operator);
        address splitter = a.charge(aid, api, PER_CALL, "c");
        assertEq(quiet.balanceOf(splitter), PER_CALL);
    }

    // ------------------------------------------------------------------ fuzz

    /// Whatever the operator tries, the developer never loses more than the total cap, no charge is over the cap
    /// per call, what left the wallet is exactly what the allowance says was spent, and the contract holds nothing.
    function testFuzz_charges_neverExceedCaps(uint128[40] memory amounts, uint8[40] memory jumps) public {
        vm.prank(dev);
        usdg.approve(address(aa), type(uint256).max); // the worst case for the developer
        uint256 before = usdg.balanceOf(dev);
        address splitter = factory.splitterOf(api);
        uint256 sum;
        for (uint256 i; i < amounts.length; i++) {
            vm.warp(block.timestamp + uint256(jumps[i]) * 6 hours);
            uint128 amount = uint128(bound(amounts[i], 0, uint256(PER_CALL) * 2));
            vm.prank(operator);
            try aa.charge(id, api, amount, bytes32(i)) {
                assertGt(amount, 0);
                assertLe(amount, PER_CALL);
                assertLe(block.timestamp, expiry);
                sum += amount;
            } catch {}
        }
        assertLe(sum, TOTAL);
        assertEq(aa.allowanceOf(id).spent, sum);
        assertEq(before - usdg.balanceOf(dev), sum);
        assertEq(usdg.balanceOf(splitter), sum);
        assertEq(usdg.balanceOf(address(aa)), 0);
    }

    /// The same, with a daily cap that binds: whatever the operator sends, no UTC day is charged more than it.
    function testFuzz_charges_neverExceedTheDailyCap(uint128[40] memory amounts, uint8[40] memory jumps) public {
        uint128 daily = 1.2e6;
        vm.startPrank(dev);
        usdg.approve(address(aa), type(uint256).max);
        bytes32 aid = aa.open(keccak256("fuzz-daily"), address(usdg), TOTAL, PER_CALL, daily, expiry);
        vm.stopPrank();
        uint256[64] memory perDay;
        uint256 firstDay = block.timestamp / 1 days;
        uint256 sum;
        for (uint256 i; i < amounts.length; i++) {
            vm.warp(block.timestamp + uint256(jumps[i] % 8) * 3 hours);
            uint128 amount = uint128(bound(amounts[i], 0, uint256(PER_CALL) * 2));
            vm.prank(operator);
            try aa.charge(aid, api, amount, bytes32(i)) {
                perDay[block.timestamp / 1 days - firstDay] += amount;
                sum += amount;
            } catch {}
        }
        for (uint256 d; d < perDay.length; d++) {
            assertLe(perDay[d], daily);
        }
        assertLe(sum, TOTAL);
        assertEq(aa.allowanceOf(aid).spent, sum);
    }

    function testFuzz_open_capsAndExpiryRules(uint128 total, uint128 perCall, uint128 daily, uint64 exp) public {
        bool ok = perCall != 0 && perCall <= daily && daily <= total && total <= MAX_USDG && exp > block.timestamp
            && exp <= block.timestamp + 365 days;
        vm.prank(dev);
        if (ok) {
            bytes32 got = aa.open(keccak256("f"), address(usdg), total, perCall, daily, exp);
            assertEq(aa.allowanceOf(got).totalCap, total);
            assertEq(aa.allowanceOf(got).dailyCap, daily);
        } else {
            vm.expectRevert();
            aa.open(keccak256("f"), address(usdg), total, perCall, daily, exp);
        }
    }

    function testFuzz_idOf_bindsOwnerAndKey(address a, address b, bytes32 k1, bytes32 k2) public view {
        vm.assume(a != b || k1 != k2);
        assertTrue(aa.idOf(a, k1) != aa.idOf(b, k2));
    }
}
