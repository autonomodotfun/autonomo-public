// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {AgentKeys, ISplitterFactory, SafeTransferFrom} from "../src/AgentKeys.sol";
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
    AgentKeys public target;
    bytes public callback;

    constructor() Token("Reenter", 6) {}

    function arm(AgentKeys target_, bytes calldata callback_) external {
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

/// A wallet whose owner signs a call once, and anyone can run it afterwards: as with a Safe, a signed transaction
/// stays good until it has run, and one that failed can be run again.
contract SignedOnceWallet {
    address public immutable owner;
    mapping(bytes32 => bool) public signed;

    constructor(address owner_) {
        owner = owner_;
    }

    function sign(address to, bytes calldata data) external {
        require(msg.sender == owner, "not the wallet's owner");
        signed[keccak256(abi.encode(to, data))] = true;
    }

    function run(address to, bytes calldata data) external {
        bytes32 h = keccak256(abi.encode(to, data));
        require(signed[h], "not signed");
        (bool ok, bytes memory ret) = to.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        signed[h] = false;
    }
}

contract AgentKeysTest is Test {
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;

    Token usdg;
    Token autonomo;
    BurnSplitterFactoryV2 factory;
    AgentKeys ak;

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
    event PayeeSet(address indexed recipient, uint64 payableFrom);
    event PayeesAccepted(bytes32 indexed id, address indexed owner, uint64 asOf);

    function setUp() public {
        vm.warp(1_800_000_000);
        usdg = new Token("USDG", 6);
        autonomo = new Token("AUTONOMO", 18);
        factory = new BurnSplitterFactoryV2(address(autonomo), address(usdg), buyback, registry);
        ak = new AgentKeys(
            ISplitterFactory(address(factory)), safe, operator, guardian, MAX_USDG, MAX_AUTONOMO, _one(api)
        );

        expiry = uint64(block.timestamp + 30 days);
        usdg.mint(dev, 100e6);
        vm.startPrank(dev);
        usdg.approve(address(ak), TOTAL);
        id = ak.open(KEY_HASH, address(usdg), TOTAL, PER_CALL, TOTAL, expiry, uint64(block.timestamp));
        vm.stopPrank();
    }

    function _one(address a) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = a;
    }

    function _charge(uint128 amount, bytes32 callId) internal returns (address) {
        vm.prank(operator);
        return ak.charge(id, api, amount, callId);
    }

    // ------------------------------------------------------------------ constructor

    function test_constructor_readsTokensFromFactory() public view {
        assertEq(ak.usdg(), address(usdg));
        assertEq(ak.autonomo(), address(autonomo));
        assertEq(address(ak.factory()), address(factory));
        assertEq(ak.owner(), safe);
        assertEq(ak.operator(), operator);
        assertEq(ak.maxTotalCap(address(usdg)), MAX_USDG);
        assertEq(ak.maxTotalCap(address(autonomo)), MAX_AUTONOMO);
    }

    function test_constructor_revertsOnZero() public {
        vm.expectRevert(AgentKeys.ZeroAddress.selector);
        new AgentKeys(ISplitterFactory(address(0)), safe, operator, guardian, 1, 1, _one(api));
        vm.expectRevert(AgentKeys.ZeroAddress.selector);
        new AgentKeys(ISplitterFactory(address(factory)), safe, address(0), guardian, 1, 1, _one(api));
        vm.expectRevert(AgentKeys.ZeroAddress.selector);
        new AgentKeys(ISplitterFactory(address(factory)), safe, operator, guardian, 1, 1, _one(address(0)));
    }

    function test_constructor_payeesArePayableAtOnce() public view {
        assertTrue(ak.isPayee(api));
        assertEq(ak.payeeFrom(api), block.timestamp);
        assertFalse(ak.isPayee(thief));
    }

    // ------------------------------------------------------------------ open

    function test_open_storesAndEmits() public {
        bytes32 kh = keccak256("second");
        bytes32 expected = ak.idOf(dev, kh);
        vm.expectEmit();
        emit Opened(expected, dev, kh, address(usdg), 5e6, 1e6, 5e6, expiry);
        vm.prank(dev);
        bytes32 got = ak.open(kh, address(usdg), 5e6, 1e6, 5e6, expiry, uint64(block.timestamp));
        assertEq(got, expected);
        AgentKeys.Allowance memory a = ak.allowanceOf(got);
        assertEq(a.owner, dev);
        assertEq(a.token, address(usdg));
        assertEq(a.totalCap, 5e6);
        assertEq(a.perCallCap, 1e6);
        assertEq(a.spent, 0);
        assertEq(a.expiry, expiry);
        assertFalse(a.closed);
        assertEq(a.payeesAsOf, block.timestamp);
    }

    function test_open_inAutonomo() public {
        vm.prank(dev);
        bytes32 got = ak.open(
            keccak256("a"), address(autonomo), 100_000e18, 5_000e18, 100_000e18, expiry, uint64(block.timestamp)
        );
        assertEq(ak.allowanceOf(got).token, address(autonomo));
    }

    function test_open_revertsOnOtherToken() public {
        Token other = new Token("X", 18);
        vm.prank(dev);
        vm.expectRevert(AgentKeys.BadToken.selector);
        ak.open(keccak256("a"), address(other), 1, 1, 1, expiry, uint64(block.timestamp));
    }

    function test_open_revertsOnBadCaps() public {
        vm.startPrank(dev);
        vm.expectRevert(AgentKeys.BadCaps.selector);
        ak.open(keccak256("a"), address(usdg), 1e6, 0, 1e6, expiry, uint64(block.timestamp)); // no cap per call
        vm.expectRevert(AgentKeys.BadCaps.selector);
        ak.open(keccak256("a"), address(usdg), 1e6, 2e6, 1e6, expiry, uint64(block.timestamp)); // cap per call over the total
        vm.expectRevert(AgentKeys.BadCaps.selector);
        ak.open(keccak256("a"), address(usdg), MAX_USDG + 1, 1e6, MAX_USDG + 1, expiry, uint64(block.timestamp)); // over the contract's ceiling
        vm.expectRevert(AgentKeys.BadCaps.selector);
        ak.open(keccak256("a"), address(usdg), 0, 0, 0, expiry, uint64(block.timestamp));
        vm.stopPrank();
    }

    function test_open_revertsOnBadExpiry() public {
        vm.startPrank(dev);
        vm.expectRevert(AgentKeys.BadExpiry.selector);
        ak.open(keccak256("a"), address(usdg), 1e6, 1e6, 1e6, uint64(block.timestamp), uint64(block.timestamp));
        vm.expectRevert(AgentKeys.BadExpiry.selector);
        ak.open(
            keccak256("a"),
            address(usdg),
            1e6,
            1e6,
            1e6,
            uint64(block.timestamp + 365 days + 1),
            uint64(block.timestamp)
        );
        vm.stopPrank();
    }

    function test_open_revertsWhenAlreadyOpen() public {
        vm.prank(dev);
        vm.expectRevert(AgentKeys.AlreadyOpen.selector);
        ak.open(KEY_HASH, address(usdg), TOTAL, PER_CALL, TOTAL, expiry, uint64(block.timestamp));
    }

    /// Someone who sees a key hash in a pending transaction and opens it first gets another id: the developer's
    /// own open still works, and the two allowances are separate.
    function test_open_sameKeyHashFromAnotherWalletIsAnotherAllowance() public {
        vm.prank(thief);
        bytes32 theirs = ak.open(KEY_HASH, address(usdg), 1e6, 1e6, 1e6, expiry, uint64(block.timestamp));
        assertTrue(theirs != id);
        assertEq(ak.allowanceOf(id).owner, dev);
        assertEq(ak.allowanceOf(theirs).owner, thief);
    }

    function test_open_revertsWhenTokenCeilingIsZero() public {
        vm.prank(safe);
        ak.setMaxTotalCap(address(autonomo), 0);
        vm.prank(dev);
        vm.expectRevert(AgentKeys.BadCaps.selector);
        ak.open(keccak256("a"), address(autonomo), 1e18, 1e18, 1e18, expiry, uint64(block.timestamp));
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
        assertEq(usdg.balanceOf(address(ak)), 0, "the contract never holds funds");
        assertEq(ak.allowanceOf(id).spent, 0.2e6);
        assertTrue(ak.charged(id, "call-1"));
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
        autonomo.approve(address(ak), 10_000e18);
        bytes32 aid =
            ak.open(keccak256("a"), address(autonomo), 10_000e18, 1_000e18, 10_000e18, expiry, uint64(block.timestamp));
        vm.stopPrank();
        vm.prank(operator);
        ak.charge(aid, api, 1_000e18, "call-1");
        address[] memory tokens = new address[](1);
        tokens[0] = address(autonomo);
        factory.flush(api, tokens);
        assertEq(autonomo.balanceOf(api), 950e18);
        assertEq(autonomo.balanceOf(DEAD), 50e18);
    }

    function test_charge_onlyOperator() public {
        vm.prank(dev);
        vm.expectRevert(AgentKeys.NotOperator.selector);
        ak.charge(id, api, 0.1e6, "c");
        vm.prank(safe); // not even the owner
        vm.expectRevert(AgentKeys.NotOperator.selector);
        ak.charge(id, api, 0.1e6, "c");
    }

    function test_charge_revertsOnUnknownAllowance() public {
        vm.prank(operator);
        vm.expectRevert(AgentKeys.UnknownAllowance.selector);
        ak.charge(keccak256("nope"), api, 0.1e6, "c");
    }

    function test_charge_revertsOnZeroAmount() public {
        vm.prank(operator);
        vm.expectRevert(AgentKeys.ZeroAmount.selector);
        ak.charge(id, api, 0, "c");
    }

    function test_charge_revertsOverPerCallCap() public {
        vm.prank(operator);
        vm.expectRevert(AgentKeys.OverPerCallCap.selector);
        ak.charge(id, api, PER_CALL + 1, "c");
    }

    function test_charge_revertsOverTotalCap() public {
        // 40 calls at the cap per call use the $20 exactly; the 41st is refused whatever its size.
        for (uint256 i; i < 40; i++) {
            _charge(PER_CALL, bytes32(i + 1));
        }
        assertEq(ak.allowanceOf(id).spent, TOTAL);
        vm.prank(operator);
        vm.expectRevert(AgentKeys.OverTotalCap.selector);
        ak.charge(id, api, 1, "last");
    }

    function test_charge_revertsAfterExpiry() public {
        vm.warp(expiry); // the last second still works
        _charge(0.1e6, "c1");
        vm.warp(uint256(expiry) + 1);
        vm.prank(operator);
        vm.expectRevert(AgentKeys.AllowanceExpired.selector);
        ak.charge(id, api, 0.1e6, "c2");
    }

    function test_charge_revertsOnSameCallIdTwice() public {
        _charge(0.1e6, "c1");
        vm.prank(operator);
        vm.expectRevert(AgentKeys.AlreadyCharged.selector);
        ak.charge(id, api, 0.1e6, "c1");
    }

    /// The same call id on another allowance is another call.
    function test_charge_sameCallIdOnAnotherAllowance() public {
        vm.startPrank(dev);
        usdg.approve(address(ak), TOTAL * 2);
        bytes32 other = ak.open(keccak256("b"), address(usdg), TOTAL, PER_CALL, TOTAL, expiry, uint64(block.timestamp));
        vm.stopPrank();
        _charge(0.1e6, "c1");
        vm.prank(operator);
        ak.charge(other, api, 0.1e6, "c1");
        assertEq(ak.allowanceOf(other).spent, 0.1e6);
    }

    /// A stolen operator key cannot pay itself: only listed payees' splitters can receive.
    function test_charge_revertsOnUnlistedPayee() public {
        vm.prank(operator);
        vm.expectRevert(AgentKeys.PayeeNotListed.selector);
        ak.charge(id, thief, 0.1e6, "c");
        assertEq(usdg.balanceOf(dev), 100e6);
    }

    function test_charge_revertsOnceApiIsUnlisted() public {
        vm.prank(safe);
        ak.setPayee(api, false);
        vm.prank(operator);
        vm.expectRevert(AgentKeys.PayeeNotListed.selector);
        ak.charge(id, api, 0.1e6, "c");
    }

    function test_charge_revertsWithoutTokenApproval() public {
        vm.prank(dev);
        usdg.approve(address(ak), 0); // the developer's own off switch
        vm.prank(operator);
        vm.expectRevert();
        ak.charge(id, api, 0.1e6, "c");
        assertEq(ak.allowanceOf(id).spent, 0, "a failed charge spends nothing");
        assertFalse(ak.charged(id, "c"));
    }

    function test_charge_revertsWithoutBalance() public {
        vm.prank(dev);
        usdg.transfer(thief, 100e6);
        vm.prank(operator);
        vm.expectRevert();
        ak.charge(id, api, 0.1e6, "c");
    }

    function test_charge_revertsWhenPaused() public {
        vm.prank(safe);
        ak.pause();
        vm.prank(operator);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        ak.charge(id, api, 0.1e6, "c");
    }

    // ------------------------------------------------------------------ close

    function test_close_stopsCharges() public {
        _charge(0.1e6, "c1");
        vm.prank(dev);
        ak.close(id);
        assertTrue(ak.allowanceOf(id).closed);
        vm.prank(operator);
        vm.expectRevert(AgentKeys.AllowanceClosed.selector);
        ak.charge(id, api, 0.1e6, "c2");
    }

    function test_close_onlyAllowanceOwner() public {
        vm.prank(thief);
        vm.expectRevert(AgentKeys.NotAllowanceOwner.selector);
        ak.close(id);
        vm.prank(operator);
        vm.expectRevert(AgentKeys.NotAllowanceOwner.selector);
        ak.close(id);
        vm.prank(safe);
        vm.expectRevert(AgentKeys.NotAllowanceOwner.selector);
        ak.close(id);
    }

    function test_close_revertsOnUnknownOrTwice() public {
        vm.prank(dev);
        vm.expectRevert(AgentKeys.UnknownAllowance.selector);
        ak.close(keccak256("nope"));
        vm.startPrank(dev);
        ak.close(id);
        vm.expectRevert(AgentKeys.AllowanceClosed.selector);
        ak.close(id);
        vm.stopPrank();
    }

    function test_close_worksWhilePaused() public {
        vm.prank(safe);
        ak.pause();
        vm.prank(dev);
        ak.close(id);
        assertTrue(ak.allowanceOf(id).closed);
    }

    function test_closedIdCannotBeOpenedAgain() public {
        vm.startPrank(dev);
        ak.close(id);
        vm.expectRevert(AgentKeys.AlreadyOpen.selector);
        ak.open(KEY_HASH, address(usdg), TOTAL, PER_CALL, TOTAL, expiry, uint64(block.timestamp));
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ chargeable

    function test_chargeable_isTheLowestLimit() public {
        assertEq(ak.chargeable(id), PER_CALL); // the cap per call
        vm.prank(dev);
        usdg.approve(address(ak), 0.3e6);
        assertEq(ak.chargeable(id), 0.3e6); // the approval
        vm.prank(dev);
        usdg.approve(address(ak), TOTAL);
        vm.prank(dev);
        usdg.transfer(thief, 100e6 - 0.2e6);
        assertEq(ak.chargeable(id), 0.2e6); // the balance
    }

    function test_chargeable_followsWhatIsLeft() public {
        vm.prank(dev);
        usdg.approve(address(ak), type(uint256).max);
        for (uint256 i; i < 39; i++) {
            _charge(PER_CALL, bytes32(i + 1));
        }
        _charge(0.3e6, "x");
        assertEq(ak.chargeable(id), 0.2e6); // $20 - 39 * $0.50 - $0.30
    }

    function test_chargeable_zeroWhenClosedExpiredPausedOrUnknown() public {
        assertEq(ak.chargeable(keccak256("nope")), 0);
        vm.prank(safe);
        ak.pause();
        assertEq(ak.chargeable(id), 0);
        vm.prank(safe);
        ak.unpause();
        assertEq(ak.chargeable(id), PER_CALL);
        uint256 snap = vm.snapshotState();
        vm.warp(uint256(expiry) + 1);
        assertEq(ak.chargeable(id), 0);
        vm.revertToState(snap);
        vm.prank(dev);
        ak.close(id);
        assertEq(ak.chargeable(id), 0);
    }

    // ------------------------------------------------------------------ owner

    /// A new operator charges only a day after it is named; the old one keeps charging until then, then stops.
    function test_setOperator_takesEffectAfterTheDelay() public {
        address next = makeAddr("next");
        vm.prank(safe);
        ak.setOperator(next);
        assertEq(ak.operator(), operator);
        assertEq(ak.pendingOperator(), next);
        vm.prank(next);
        vm.expectRevert(AgentKeys.NotOperator.selector);
        ak.charge(id, api, 0.1e6, "c0");
        _charge(0.1e6, "c1"); // no gap for a planned change

        vm.warp(block.timestamp + 1 days - 1);
        assertEq(ak.operator(), operator);
        vm.warp(block.timestamp + 1);
        assertEq(ak.operator(), next);
        vm.prank(operator);
        vm.expectRevert(AgentKeys.NotOperator.selector);
        ak.charge(id, api, 0.1e6, "c2");
        vm.prank(next);
        ak.charge(id, api, 0.1e6, "c2");
    }

    /// Naming another operator before the delay has passed replaces the pending one and restarts the wait.
    function test_setOperator_replacesAPendingOne() public {
        address a1 = makeAddr("a1");
        address a2 = makeAddr("a2");
        vm.prank(safe);
        ak.setOperator(a1);
        vm.warp(block.timestamp + 12 hours);
        vm.prank(safe);
        ak.setOperator(a2);
        vm.warp(block.timestamp + 12 hours); // a1's day has passed, but it was replaced
        assertEq(ak.operator(), operator);
        vm.warp(block.timestamp + 12 hours);
        assertEq(ak.operator(), a2);
    }

    /// Once a new operator is active, naming a third keeps the second in place meanwhile (not the first).
    function test_setOperator_afterAnActiveChangeKeepsTheActiveOne() public {
        address a1 = makeAddr("a1");
        address a2 = makeAddr("a2");
        vm.prank(safe);
        ak.setOperator(a1);
        vm.warp(block.timestamp + 1 days);
        vm.prank(safe);
        ak.setOperator(a2);
        assertEq(ak.operator(), a1);
        vm.prank(operator);
        vm.expectRevert(AgentKeys.NotOperator.selector);
        ak.charge(id, api, 0.1e6, "c");
    }

    /// The case that matters: the owner is itself a listed payee, as the Safe is for the official APIs. A stolen
    /// owner key names itself operator, but cannot charge for a day, and the developer closes in time.
    function test_stolenOwnerKey_cannotChargeAtOnce_evenAsAListedPayee() public {
        AgentKeys a = new AgentKeys(
            ISplitterFactory(address(factory)), safe, operator, guardian, MAX_USDG, MAX_AUTONOMO, _one(safe)
        );
        vm.startPrank(dev);
        usdg.approve(address(a), TOTAL);
        bytes32 aid = a.open(KEY_HASH, address(usdg), TOTAL, PER_CALL, TOTAL, expiry, uint64(block.timestamp));
        vm.stopPrank();

        vm.startPrank(safe); // the thief holds the owner key
        a.setOperator(safe);
        vm.expectRevert(AgentKeys.NotOperator.selector);
        a.charge(aid, safe, PER_CALL, "c");
        vm.stopPrank();

        vm.prank(dev);
        a.close(aid);
        vm.warp(block.timestamp + 1 days);
        vm.prank(safe);
        vm.expectRevert(AgentKeys.AllowanceClosed.selector);
        a.charge(aid, safe, PER_CALL, "c");
        assertEq(usdg.balanceOf(dev), 100e6);
    }

    /// Pausing is immediate: the answer to a lost operator key.
    function test_pause_stopsACompromisedOperatorAtOnce() public {
        _charge(0.1e6, "c1");
        vm.prank(safe);
        ak.pause();
        vm.prank(operator);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        ak.charge(id, api, 0.1e6, "c2");
    }

    function test_ownerFunctions_onlyOwner() public {
        vm.startPrank(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        ak.setOperator(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        ak.setPayee(thief, true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        ak.setMaxTotalCap(address(usdg), type(uint128).max);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        ak.setGuardian(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        ak.unpause();
        // Pausing is the owner's or the guardian's, never the operator's.
        vm.expectRevert(AgentKeys.NotPauser.selector);
        ak.pause();
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ guardian

    function test_guardian_canPauseAndNothingElse() public {
        assertEq(ak.guardian(), guardian);
        vm.startPrank(guardian);
        vm.expectRevert(AgentKeys.NotOperator.selector);
        ak.charge(id, api, PER_CALL, "g1");
        ak.pause();
        assertTrue(ak.paused());
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        ak.unpause();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        ak.setOperator(guardian);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        ak.setPayee(guardian, true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        ak.setGuardian(thief);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        ak.setMaxTotalCap(address(usdg), 1);
        vm.stopPrank();
        // A pause by the guardian stops charges, and only the owner lifts it.
        vm.prank(operator);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        ak.charge(id, api, PER_CALL, "c1");
        assertEq(ak.chargeable(id), 0);
        vm.prank(safe);
        ak.unpause();
        _charge(PER_CALL, "c1");
    }

    function test_guardian_ownerReplacesOrRemovesIt() public {
        vm.prank(safe);
        ak.setGuardian(thief);
        vm.prank(guardian);
        vm.expectRevert(AgentKeys.NotPauser.selector);
        ak.pause();
        vm.prank(safe);
        ak.setGuardian(address(0));
        vm.prank(thief);
        vm.expectRevert(AgentKeys.NotPauser.selector);
        ak.pause();
        // With no guardian, the owner still pauses.
        vm.prank(safe);
        ak.pause();
        assertTrue(ak.paused());
    }

    function test_guardian_zeroAtDeployIsNone() public {
        AgentKeys a = new AgentKeys(
            ISplitterFactory(address(factory)), safe, operator, address(0), MAX_USDG, MAX_AUTONOMO, _one(api)
        );
        assertEq(a.guardian(), address(0));
        vm.prank(address(0));
        vm.expectRevert(AgentKeys.NotPauser.selector);
        a.pause();
    }

    // ------------------------------------------------------------------ daily cap

    function _openDaily(uint128 total, uint128 perCall, uint128 daily) internal returns (bytes32 aid) {
        vm.startPrank(dev);
        usdg.approve(address(ak), total + TOTAL);
        aid = ak.open(keccak256("daily"), address(usdg), total, perCall, daily, expiry, uint64(block.timestamp));
        vm.stopPrank();
    }

    function test_daily_capsEachUtcDayAndResetsAtMidnight() public {
        bytes32 aid = _openDaily(10e6, 1e6, 2e6);
        vm.warp((block.timestamp / 1 days + 1) * 1 days - 60); // one minute before 00:00 UTC
        vm.startPrank(operator);
        ak.charge(aid, api, 1e6, "d1");
        ak.charge(aid, api, 1e6, "d2");
        vm.expectRevert(AgentKeys.OverDailyCap.selector);
        ak.charge(aid, api, 1, "d3");
        assertEq(ak.chargeable(aid), 0);
        vm.warp(block.timestamp + 60); // 00:00 UTC
        assertEq(ak.chargeable(aid), 1e6);
        ak.charge(aid, api, 1e6, "d3");
        ak.charge(aid, api, 0.5e6, "d4");
        assertEq(ak.chargeable(aid), 0.5e6);
        vm.expectRevert(AgentKeys.OverDailyCap.selector);
        ak.charge(aid, api, 0.6e6, "d5");
        vm.stopPrank();
        AgentKeys.Allowance memory a = ak.allowanceOf(aid);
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
        vm.expectRevert(AgentKeys.OverDailyCap.selector);
        ak.charge(aid, api, 1, "s3");
    }

    function test_daily_totalCapStillBinds() public {
        bytes32 aid = _openDaily(2e6, 1e6, 2e6);
        _chargeOn(aid, 1e6, "t1");
        _chargeOn(aid, 1e6, "t2");
        vm.warp(block.timestamp + 1 days);
        vm.prank(operator);
        vm.expectRevert(AgentKeys.OverTotalCap.selector);
        ak.charge(aid, api, 1, "t3");
    }

    function test_daily_openChecksItsPlace() public {
        vm.startPrank(dev);
        vm.expectRevert(AgentKeys.BadCaps.selector);
        ak.open(keccak256("x"), address(usdg), 5e6, 1e6, 0.5e6, expiry, uint64(block.timestamp)); // under the cap per call
        vm.expectRevert(AgentKeys.BadCaps.selector);
        ak.open(keccak256("x"), address(usdg), 5e6, 1e6, 6e6, expiry, uint64(block.timestamp)); // over the total
        ak.open(keccak256("x"), address(usdg), 5e6, 1e6, 1e6, expiry, uint64(block.timestamp)); // equal to the cap per call is fine
        vm.stopPrank();
    }

    function _chargeOn(bytes32 aid, uint128 amount, bytes32 callId) internal {
        vm.prank(operator);
        ak.charge(aid, api, amount, callId);
    }

    function test_ownerFunctions_revertOnZeroOrOtherToken() public {
        vm.startPrank(safe);
        vm.expectRevert(AgentKeys.ZeroAddress.selector);
        ak.setOperator(address(0));
        vm.expectRevert(AgentKeys.ZeroAddress.selector);
        ak.setPayee(address(0), true);
        vm.expectRevert(AgentKeys.BadToken.selector);
        ak.setMaxTotalCap(address(1), 1);
        vm.stopPrank();
    }

    /// Lowering the ceiling does not touch allowances already open.
    function test_setMaxTotalCap_keepsOpenAllowances() public {
        vm.prank(safe);
        ak.setMaxTotalCap(address(usdg), 1e6);
        _charge(PER_CALL, "c1");
        assertEq(ak.allowanceOf(id).totalCap, TOTAL);
        vm.prank(dev);
        vm.expectRevert(AgentKeys.BadCaps.selector);
        ak.open(keccak256("b"), address(usdg), 2e6, 1e6, 2e6, expiry, uint64(block.timestamp));
    }

    function test_pause_blocksOpen() public {
        vm.prank(safe);
        ak.pause();
        vm.prank(dev);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        ak.open(keccak256("b"), address(usdg), 1e6, 1e6, 1e6, expiry, uint64(block.timestamp));
    }

    function test_ownership_isTwoStepAndCannotBeRenounced() public {
        address next = makeAddr("nextSafe");
        vm.prank(safe);
        ak.transferOwnership(next);
        assertEq(ak.owner(), safe);
        vm.prank(next);
        ak.acceptOwnership();
        assertEq(ak.owner(), next);
        vm.prank(next);
        vm.expectRevert(AgentKeys.RenounceDisabled.selector);
        ak.renounceOwnership();
    }

    // ------------------------------------------------------------------ payee delay

    /// A payee listed after deployment can't be paid for a day by anyone, and after that not by an allowance that
    /// was already open, as long as its developer does nothing: a stolen owner key can't list itself and take funds,
    /// even holding the operator key too.
    function test_newPayee_waitsTheDelay() public {
        vm.prank(safe);
        ak.setPayee(thief, true);
        assertFalse(ak.isPayee(thief));
        vm.prank(operator); // the thief holds the operator key too
        vm.expectRevert(AgentKeys.PayeeNotListed.selector);
        ak.charge(id, thief, PER_CALL, "c");

        vm.warp(block.timestamp + 1 days - 1);
        assertFalse(ak.isPayee(thief));
        assertFalse(ak.canPay(id, thief));
        vm.prank(operator);
        vm.expectRevert(AgentKeys.PayeeNotListed.selector);
        ak.charge(id, thief, PER_CALL, "c");

        // The delay is over. The developer did nothing, and still can't be charged towards the new payee.
        vm.warp(block.timestamp + 1);
        assertTrue(ak.isPayee(thief));
        assertFalse(ak.canPay(id, thief));
        vm.prank(operator);
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(id, thief, PER_CALL, "c");
        assertEq(usdg.balanceOf(dev), 100e6);
    }

    /// A new payee is payable after the delay, by the allowances opened from then on.
    function test_newPayee_payableAfterTheDelay_byAllowancesOpenedSince() public {
        address api2 = makeAddr("api2");
        vm.prank(safe);
        ak.setPayee(api2, true);
        vm.warp(block.timestamp + 1 days);
        bytes32 later = _openLater(keccak256("later"));
        assertTrue(ak.canPay(later, api2));
        vm.prank(operator);
        ak.charge(later, api2, PER_CALL, "c");
        assertEq(usdg.balanceOf(factory.splitterOf(api2)), PER_CALL);
        // It still pays the payee that was there before.
        vm.prank(operator);
        ak.charge(later, api, PER_CALL, "d");
        assertEq(usdg.balanceOf(factory.splitterOf(api)), PER_CALL);
    }

    function test_setPayee_listingTwiceKeepsTheFirstDate() public {
        address api2 = makeAddr("api2");
        vm.prank(safe);
        ak.setPayee(api2, true);
        uint64 from = ak.payeeFrom(api2);
        vm.warp(block.timestamp + 12 hours);
        vm.prank(safe);
        ak.setPayee(api2, true);
        assertEq(ak.payeeFrom(api2), from);
        vm.prank(safe);
        ak.setPayee(api, true); // a deployment payee stays payable
        assertTrue(ak.isPayee(api));
    }

    function test_setPayee_removedAtOnceAndRelistedWaitsAgain() public {
        vm.prank(safe);
        ak.setPayee(api, false);
        assertFalse(ak.isPayee(api));
        assertEq(ak.payeeFrom(api), 0);
        assertFalse(ak.canPay(id, api));
        vm.prank(safe);
        ak.setPayee(api, true);
        assertFalse(ak.isPayee(api));
        vm.warp(block.timestamp + 1 days);
        assertTrue(ak.isPayee(api));
        // Listed again, it is a new payee to the allowances that could pay it before.
        assertFalse(ak.canPay(id, api));
        vm.prank(operator);
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(id, api, PER_CALL, "c");
        bytes32 later = _openLater(keccak256("later"));
        vm.prank(operator);
        ak.charge(later, api, PER_CALL, "c");
        assertEq(usdg.balanceOf(factory.splitterOf(api)), PER_CALL);
    }

    // ------------------------------------------------------------------ payees per allowance (new in AgentKeys)

    /// Another allowance of the developer's, opened now for the moment given.
    function _openAsOf(bytes32 keyHash, uint64 asOf) internal returns (bytes32 aid) {
        vm.prank(dev);
        aid = ak.open(keyHash, address(usdg), TOTAL, PER_CALL, TOTAL, uint64(vm.getBlockTimestamp() + 30 days), asOf);
    }

    /// Another allowance of the developer's, opened now.
    function _openLater(bytes32 keyHash) internal returns (bytes32 later) {
        vm.prank(dev);
        later = ak.open(
            keyHash, address(usdg), TOTAL, PER_CALL, TOTAL, uint64(block.timestamp + 30 days), uint64(block.timestamp)
        );
    }

    /// The auditor's case (I-02), turned around: an allowance opened while only the deployment payee was listed, and
    /// a second payee listed 14 days later. Once its delay is over the operator still can't charge the allowance
    /// towards it, that day or any later one, as long as the developer does nothing.
    function test_payeeListedLater_isNotPayableByAnOlderAllowance() public {
        address outside = makeAddr("outside payee");
        vm.warp(block.timestamp + 14 days);
        vm.prank(safe);
        ak.setPayee(outside, true);
        vm.warp(block.timestamp + 1 days);
        assertTrue(ak.isPayee(outside));
        assertFalse(ak.canPay(id, outside));
        for (uint256 i; i < 2; i++) {
            vm.prank(operator);
            vm.expectRevert(AgentKeys.PayeeListedLater.selector);
            ak.charge(id, outside, PER_CALL, bytes32(i));
            vm.warp(block.timestamp + 5 days);
        }
        assertEq(usdg.balanceOf(dev), 100e6);
        assertEq(usdg.balanceOf(factory.splitterOf(outside)), 0);
        // The payee it could pay when it was opened is still paid.
        _charge(PER_CALL, "still paid");
        assertEq(usdg.balanceOf(factory.splitterOf(api)), PER_CALL);
    }

    /// An allowance opened while a payee is still in its delay doesn't pay it: the developer could not see it payable.
    function test_payeeInItsDelay_isNotPayableByAnAllowanceOpenedMeanwhile() public {
        address api2 = makeAddr("api2");
        vm.prank(safe);
        ak.setPayee(api2, true);
        vm.warp(block.timestamp + 12 hours);
        bytes32 meanwhile = _openLater(keccak256("meanwhile"));
        vm.warp(block.timestamp + 12 hours); // the delay is over
        assertTrue(ak.isPayee(api2));
        assertFalse(ak.canPay(meanwhile, api2));
        vm.prank(operator);
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(meanwhile, api2, PER_CALL, "c");
        assertTrue(ak.canPay(meanwhile, api));
    }

    /// The boundary: an allowance opened in the very second a payee becomes payable can pay it; one second earlier, not.
    function test_payee_payableByAnAllowanceOpenedInTheSecondItBecomesPayable() public {
        address api2 = makeAddr("api2");
        vm.prank(safe);
        ak.setPayee(api2, true);
        uint64 from = ak.payeeFrom(api2);
        vm.warp(from - 1);
        bytes32 early = _openLater(keccak256("one second early"));
        vm.warp(from);
        bytes32 onTime = _openLater(keccak256("on time"));
        assertEq(ak.allowanceOf(onTime).payeesAsOf, from);
        assertFalse(ak.canPay(early, api2));
        assertTrue(ak.canPay(onTime, api2));
        vm.startPrank(operator);
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(early, api2, PER_CALL, "c");
        ak.charge(onTime, api2, PER_CALL, "c");
        vm.stopPrank();
        assertEq(usdg.balanceOf(factory.splitterOf(api2)), PER_CALL);
    }

    /// A deployment payee is payable from the deployment's own second, so by an allowance opened in it (setUp's).
    function test_deploymentPayee_payableByAnAllowanceOpenedInTheSameSecond() public view {
        assertEq(ak.allowanceOf(id).payeesAsOf, ak.payeeFrom(api));
        assertTrue(ak.canPay(id, api));
    }

    /// canPay is about the payee only: it stays true when the allowance is paused or closed (chargeable says that),
    /// and is false for an allowance that doesn't exist and for an address that isn't listed.
    function test_canPay_isAboutThePayeeOnly() public {
        assertTrue(ak.canPay(id, api));
        assertFalse(ak.canPay(id, thief));
        assertFalse(ak.canPay(keccak256("no such allowance"), api));
        vm.prank(safe);
        ak.pause();
        assertTrue(ak.canPay(id, api));
        assertEq(ak.chargeable(id), 0);
        vm.prank(safe);
        ak.unpause();
        vm.prank(dev);
        ak.close(id);
        assertTrue(ak.canPay(id, api));
        assertEq(ak.chargeable(id), 0);
    }

    /// A stolen owner key in this version: it lists an address of its own and names itself operator. A day later it
    /// can charge, but an allowance that was open before can't pay the thief: its charges only reach the payee the
    /// developer could see when opening, as a stolen operator key's would.
    function test_stolenOwnerKey_cannotPayItselfFromAnAllowanceAlreadyOpen() public {
        vm.startPrank(safe); // the thief holds the owner key
        ak.setPayee(thief, true);
        ak.setOperator(thief);
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        assertEq(ak.operator(), thief);
        assertTrue(ak.isPayee(thief));

        vm.startPrank(thief);
        vm.expectRevert(AgentKeys.NotAllowanceOwner.selector);
        ak.acceptPayees(id, uint64(block.timestamp)); // it can't accept its own payee in the developer's name
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(id, thief, PER_CALL, "c");
        ak.charge(id, api, PER_CALL, "c"); // all it can do: pay the API's payee
        vm.stopPrank();
        assertEq(usdg.balanceOf(factory.splitterOf(thief)), 0);
        assertEq(usdg.balanceOf(thief), 0);
        assertEq(usdg.balanceOf(factory.splitterOf(api)), PER_CALL);
    }

    // ------------------------------------------------------------------ accepting the payees listed since (new in AgentKeys)

    /// The product case: an API is listed after a developer made their key. Once its delay is over the key still
    /// can't pay it. The developer accepts the payees, once, and the same allowance pays it, with nothing else changed.
    function test_acceptPayees_letsAnOpenAllowancePayAPayeeListedLater() public {
        address api2 = makeAddr("api2");
        _charge(0.4e6, "before"); // something is already spent
        vm.prank(safe);
        ak.setPayee(api2, true);
        vm.warp(block.timestamp + 1 days);
        assertFalse(ak.canPay(id, api2));
        AgentKeys.Allowance memory was = ak.allowanceOf(id);

        vm.expectEmit(address(ak));
        emit PayeesAccepted(id, dev, uint64(block.timestamp));
        vm.prank(dev);
        ak.acceptPayees(id, uint64(block.timestamp));

        AgentKeys.Allowance memory a = ak.allowanceOf(id);
        assertEq(a.payeesAsOf, block.timestamp);
        assertGt(a.payeesAsOf, was.payeesAsOf);
        // Nothing else moved.
        assertEq(a.owner, was.owner);
        assertEq(a.expiry, was.expiry);
        assertEq(a.closed, was.closed);
        assertEq(a.token, was.token);
        assertEq(a.day, was.day);
        assertEq(a.totalCap, was.totalCap);
        assertEq(a.spent, was.spent);
        assertEq(a.perCallCap, was.perCallCap);
        assertEq(a.dailyCap, was.dailyCap);
        assertEq(a.daySpent, was.daySpent);
        assertEq(a.spent, 0.4e6);

        assertTrue(ak.canPay(id, api2));
        vm.prank(operator);
        ak.charge(id, api2, PER_CALL, "c");
        assertEq(usdg.balanceOf(factory.splitterOf(api2)), PER_CALL);
        assertTrue(ak.canPay(id, api)); // and still the payee it could pay before
    }

    /// Accepting takes the payees payable at that moment, never one still in its delay. So a payee listed in the same
    /// block as an acceptance, or less than a day before it, is not accepted: nobody can slip one in ahead of it.
    function test_acceptPayees_doesNotAcceptAPayeeStillInItsDelay() public {
        address api2 = makeAddr("api2");
        vm.prank(safe);
        ak.setPayee(api2, true); // in the same block as the acceptance below
        vm.prank(dev);
        ak.acceptPayees(id, uint64(block.timestamp));
        vm.warp(block.timestamp + 1 days - 1);
        vm.prank(dev);
        ak.acceptPayees(id, uint64(block.timestamp)); // one second before the delay ends
        vm.warp(block.timestamp + 1);
        assertTrue(ak.isPayee(api2));
        assertFalse(ak.canPay(id, api2));
        vm.prank(operator);
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(id, api2, PER_CALL, "c");

        vm.prank(dev);
        ak.acceptPayees(id, uint64(block.timestamp)); // in the second it becomes payable
        assertTrue(ak.canPay(id, api2));
        vm.prank(operator);
        ak.charge(id, api2, PER_CALL, "c");
        assertEq(usdg.balanceOf(factory.splitterOf(api2)), PER_CALL);
    }

    /// Only the developer who opened the allowance accepts payees for it: not the owner Safe, the operator, the
    /// guardian or anyone else, and not for an allowance that doesn't exist.
    function test_acceptPayees_onlyTheAllowanceOwner() public {
        uint64 was = ak.allowanceOf(id).payeesAsOf;
        vm.warp(block.timestamp + 1 hours);
        address[4] memory others = [safe, operator, guardian, thief];
        for (uint256 i; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(AgentKeys.NotAllowanceOwner.selector);
            ak.acceptPayees(id, uint64(block.timestamp));
        }
        vm.prank(dev);
        vm.expectRevert(AgentKeys.UnknownAllowance.selector);
        ak.acceptPayees(keccak256("no such allowance"), uint64(block.timestamp));
        assertEq(ak.allowanceOf(id).payeesAsOf, was);
    }

    function test_acceptPayees_revertsOnAClosedAllowance() public {
        vm.startPrank(dev);
        ak.close(id);
        vm.expectRevert(AgentKeys.AllowanceClosed.selector);
        ak.acceptPayees(id, uint64(block.timestamp));
        vm.stopPrank();
    }

    /// While paused nobody accepts payees: a pause is how a listing nobody planned is stopped.
    function test_acceptPayees_revertsWhilePaused() public {
        uint64 was = ak.allowanceOf(id).payeesAsOf;
        vm.warp(block.timestamp + 1 hours);
        vm.prank(guardian);
        ak.pause();
        vm.prank(dev);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        ak.acceptPayees(id, uint64(block.timestamp));
        assertEq(ak.allowanceOf(id).payeesAsOf, was);
        vm.prank(safe);
        ak.unpause();
        vm.prank(dev);
        ak.acceptPayees(id, uint64(block.timestamp));
        assertEq(ak.allowanceOf(id).payeesAsOf, block.timestamp);
    }

    /// A payee removed and listed again (as when a payee moves to a new address) is a new payee to every open
    /// allowance: each developer accepts once, and their allowance pays it again.
    function test_acceptPayees_afterAPayeeIsRemovedAndListedAgain() public {
        vm.startPrank(safe);
        ak.setPayee(api, false);
        ak.setPayee(api, true);
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        vm.prank(operator);
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(id, api, PER_CALL, "c");
        vm.prank(dev);
        ak.acceptPayees(id, uint64(block.timestamp));
        _charge(PER_CALL, "c");
        assertEq(usdg.balanceOf(factory.splitterOf(api)), PER_CALL);
    }

    /// Accepting payees gives nothing more to charge: the caps and what was spent stay, and so does the end date.
    function test_acceptPayees_doesNotLiftTheCapsOrTheEndDate() public {
        vm.prank(dev);
        bytes32 small = ak.open(
            keccak256("small"),
            address(usdg),
            1e6,
            PER_CALL,
            0.6e6,
            uint64(block.timestamp + 2 days),
            uint64(block.timestamp)
        );
        vm.prank(operator);
        ak.charge(small, api, PER_CALL, "1");
        vm.prank(dev);
        ak.acceptPayees(small, uint64(block.timestamp));
        // The day's cap (0.6) still counts the 0.5 charged before.
        vm.prank(operator);
        vm.expectRevert(AgentKeys.OverDailyCap.selector);
        ak.charge(small, api, 0.2e6, "2");

        vm.warp(block.timestamp + 1 days);
        vm.prank(dev);
        ak.acceptPayees(small, uint64(block.timestamp));
        vm.prank(operator);
        ak.charge(small, api, PER_CALL, "3"); // the total cap (1) is used up now
        vm.prank(operator);
        vm.expectRevert(AgentKeys.OverTotalCap.selector);
        ak.charge(small, api, 0.1e6, "4");

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(dev);
        ak.acceptPayees(small, uint64(block.timestamp)); // it has ended: accepting doesn't bring it back
        vm.prank(operator);
        vm.expectRevert(AgentKeys.AllowanceExpired.selector);
        ak.charge(small, api, 0.1e6, "5");
        assertEq(ak.allowanceOf(small).spent, 1e6);
    }

    /// A charge made before an acceptance can't be made again after it under the same call id.
    function test_acceptPayees_keepsTheCallIdsAlreadyCharged() public {
        _charge(0.1e6, "same call");
        vm.prank(dev);
        ak.acceptPayees(id, uint64(block.timestamp));
        vm.prank(operator);
        vm.expectRevert(AgentKeys.AlreadyCharged.selector);
        ak.charge(id, api, 0.1e6, "same call");
    }

    // ------------------------------------------------------------------ the moment is the developer's (new in AgentKeys)

    /// open records the moment it was given, and says so with PayeesAccepted, as acceptPayees does.
    function test_open_storesAndEmitsTheMomentGiven() public {
        uint64 asOf = uint64(vm.getBlockTimestamp()) - 3 hours;
        bytes32 kh = keccak256("with a moment");
        bytes32 expected = ak.idOf(dev, kh);
        vm.expectEmit(address(ak));
        emit Opened(expected, dev, kh, address(usdg), TOTAL, PER_CALL, TOTAL, expiry);
        vm.expectEmit(address(ak));
        emit PayeesAccepted(expected, dev, asOf);
        vm.prank(dev);
        bytes32 got = ak.open(kh, address(usdg), TOTAL, PER_CALL, TOTAL, expiry, asOf);
        assertEq(got, expected);
        assertEq(ak.allowanceOf(got).payeesAsOf, asOf);
    }

    /// A moment later than the block is refused by both: nobody accepts payees ahead of time. The block's own second
    /// is the latest there is.
    function test_asOf_cannotBeLaterThanTheBlock() public {
        uint64 nowTime = uint64(vm.getBlockTimestamp());
        vm.startPrank(dev);
        vm.expectRevert(AgentKeys.BadAsOf.selector);
        ak.open(keccak256("ahead"), address(usdg), TOTAL, PER_CALL, TOTAL, expiry, nowTime + 1);
        vm.expectRevert(AgentKeys.BadAsOf.selector);
        ak.acceptPayees(id, nowTime + 1);
        vm.expectRevert(AgentKeys.BadAsOf.selector);
        ak.acceptPayees(id, type(uint64).max);
        bytes32 atNow = ak.open(keccak256("now"), address(usdg), TOTAL, PER_CALL, TOTAL, expiry, nowTime);
        ak.acceptPayees(id, nowTime);
        vm.stopPrank();
        assertEq(ak.allowanceOf(atNow).payeesAsOf, nowTime);
        assertEq(ak.allowanceOf(id).payeesAsOf, nowTime);
    }

    /// acceptPayees never moves the moment back, so an older transaction can't take back what a newer one accepted.
    /// The same moment again changes nothing.
    function test_acceptPayees_cannotMoveTheMomentBack() public {
        address api2 = makeAddr("api2");
        vm.prank(safe);
        ak.setPayee(api2, true);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        uint64 accepted = uint64(vm.getBlockTimestamp());
        vm.startPrank(dev);
        ak.acceptPayees(id, accepted);
        assertTrue(ak.canPay(id, api2));
        vm.expectRevert(AgentKeys.BadAsOf.selector);
        ak.acceptPayees(id, accepted - 1);
        vm.expectRevert(AgentKeys.BadAsOf.selector);
        ak.acceptPayees(id, 0);
        ak.acceptPayees(id, accepted);
        vm.stopPrank();
        assertEq(ak.allowanceOf(id).payeesAsOf, accepted);
        assertTrue(ak.canPay(id, api2));
    }

    /// The review's finding, turned around. The developer reads the payees and signs acceptPayees for that moment, and
    /// the transaction doesn't run then. One payee was listed before the signature and is still in its delay, another
    /// is listed after it, and both become payable. When the transaction runs, days later, the allowance accepts
    /// neither: only what was payable at the moment the developer named.
    function test_acceptPayees_runLate_acceptsOnlyWhatWasPayableAtItsMoment() public {
        address before = makeAddr("payable before the signature");
        address inDelay = makeAddr("listed before the signature, still in its delay");
        address afterwards = makeAddr("listed after the signature");
        vm.prank(safe);
        ak.setPayee(before, true);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        vm.prank(safe);
        ak.setPayee(inDelay, true);
        vm.warp(vm.getBlockTimestamp() + 6 hours);
        uint64 signedAt = uint64(vm.getBlockTimestamp()); // the developer reads the list and signs

        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.prank(safe);
        ak.setPayee(afterwards, true);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        assertTrue(ak.isPayee(inDelay));
        assertTrue(ak.isPayee(afterwards));

        vm.expectEmit(address(ak));
        emit PayeesAccepted(id, dev, signedAt);
        vm.prank(dev);
        ak.acceptPayees(id, signedAt); // the signed transaction runs only now
        assertEq(ak.allowanceOf(id).payeesAsOf, signedAt);
        assertTrue(ak.canPay(id, api));
        assertTrue(ak.canPay(id, before));
        assertFalse(ak.canPay(id, inDelay));
        assertFalse(ak.canPay(id, afterwards));
        vm.startPrank(operator);
        ak.charge(id, before, PER_CALL, "before");
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(id, inDelay, PER_CALL, "in delay");
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(id, afterwards, PER_CALL, "afterwards");
        vm.stopPrank();
        assertEq(usdg.balanceOf(factory.splitterOf(before)), PER_CALL);
        assertEq(usdg.balanceOf(factory.splitterOf(inDelay)), 0);
        assertEq(usdg.balanceOf(factory.splitterOf(afterwards)), 0);
    }

    /// The same for open: an allowance opened by a transaction that ran days after it was signed pays what was payable
    /// at its moment, and not a payee that became payable in between.
    function test_open_runLate_paysOnlyWhatWasPayableAtItsMoment() public {
        address meanwhile = makeAddr("payable in between");
        uint64 signedAt = uint64(vm.getBlockTimestamp());
        vm.prank(safe);
        ak.setPayee(meanwhile, true);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        assertTrue(ak.isPayee(meanwhile));
        vm.prank(dev);
        bytes32 late = ak.open(keccak256("late"), address(usdg), TOTAL, PER_CALL, TOTAL, signedAt + 30 days, signedAt);
        assertTrue(ak.canPay(late, api));
        assertFalse(ak.canPay(late, meanwhile));
        vm.startPrank(operator);
        ak.charge(late, api, PER_CALL, "c");
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(late, meanwhile, PER_CALL, "c");
        vm.stopPrank();
        // The same transaction with the block's own time would have paid it: that is what the moment is for.
        vm.prank(dev);
        bytes32 atNow = ak.open(
            keccak256("at now"),
            address(usdg),
            TOTAL,
            PER_CALL,
            TOTAL,
            signedAt + 30 days,
            uint64(vm.getBlockTimestamp())
        );
        assertTrue(ak.canPay(atNow, meanwhile));
    }

    /// The attack the review built, whole, with a wallet whose signed transaction anyone can run later (as a Safe's).
    /// The developer's wallet signs acceptPayees. The contract is paused when it is tried, so the signed transaction
    /// stays unused. The stolen owner key lists a payee of its own and names itself operator, waits the day, unpauses,
    /// and runs the developer's transaction itself. The allowance still can't pay the thief, and the thief can't run
    /// anything the developer didn't sign.
    function test_stolenOwnerKey_runningTheDevelopersOldAcceptance_gainsNothing() public {
        address signer = makeAddr("the wallet's signer");
        SignedOnceWallet wallet = new SignedOnceWallet(signer);
        usdg.mint(address(wallet), 100e6);
        bytes32 kh = keccak256("wallet key");
        uint64 t0 = uint64(vm.getBlockTimestamp());
        bytes memory approveCall = abi.encodeCall(usdg.approve, (address(ak), TOTAL));
        bytes memory openCall = abi.encodeCall(ak.open, (kh, address(usdg), TOTAL, PER_CALL, TOTAL, expiry, t0));
        vm.startPrank(signer);
        wallet.sign(address(usdg), approveCall);
        wallet.sign(address(ak), openCall);
        vm.stopPrank();
        wallet.run(address(usdg), approveCall);
        wallet.run(address(ak), openCall);
        bytes32 wid = ak.idOf(address(wallet), kh);
        assertEq(ak.allowanceOf(wid).owner, address(wallet));

        // The developer signs an acceptance for this moment. Paused: it fails, and stays signed.
        vm.warp(t0 + 1 hours);
        uint64 signedAt = uint64(vm.getBlockTimestamp());
        bytes memory acceptCall = abi.encodeCall(ak.acceptPayees, (wid, signedAt));
        vm.prank(signer);
        wallet.sign(address(ak), acceptCall);
        vm.prank(guardian);
        ak.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        wallet.run(address(ak), acceptCall);
        assertTrue(wallet.signed(keccak256(abi.encode(address(ak), acceptCall))));

        // The owner key is stolen.
        vm.startPrank(safe);
        ak.setPayee(thief, true);
        ak.setOperator(thief);
        vm.stopPrank();
        vm.warp(signedAt + 1 days + 1);
        vm.prank(safe);
        ak.unpause();
        assertTrue(ak.isPayee(thief));
        assertEq(ak.operator(), thief);

        vm.startPrank(thief);
        wallet.run(address(ak), acceptCall); // anyone can run what the developer signed
        assertEq(ak.allowanceOf(wid).payeesAsOf, signedAt);
        assertFalse(ak.canPay(wid, thief));
        vm.expectRevert(AgentKeys.PayeeListedLater.selector);
        ak.charge(wid, thief, PER_CALL, "c");
        // An acceptance for now is one the developer never signed.
        bytes memory forged = abi.encodeCall(ak.acceptPayees, (wid, uint64(vm.getBlockTimestamp())));
        vm.expectRevert("not signed");
        wallet.run(address(ak), forged);
        vm.stopPrank();
        assertEq(usdg.balanceOf(factory.splitterOf(thief)), 0);
        assertEq(usdg.balanceOf(address(wallet)), 100e6);
    }

    // ------------------------------------------------------------------ setPayee emits only on a change (new in AgentKeys)

    /// The auditor's case (I-04), turned around: removing an address that was never listed changes and emits nothing.
    function test_setPayee_removingAnUnlistedAddressEmitsNothing() public {
        vm.recordLogs();
        vm.prank(safe);
        ak.setPayee(thief, false);
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(ak.payeeFrom(thief), 0);
    }

    function test_setPayee_emitsOnceForAListingAndOnceForARemoval() public {
        address api2 = makeAddr("api2");
        vm.expectEmit(address(ak));
        emit PayeeSet(api2, uint64(block.timestamp + 1 days));
        vm.prank(safe);
        ak.setPayee(api2, true);

        vm.recordLogs();
        vm.prank(safe);
        ak.setPayee(api2, true); // already listed
        assertEq(vm.getRecordedLogs().length, 0);

        vm.expectEmit(address(ak));
        emit PayeeSet(api2, 0);
        vm.prank(safe);
        ak.setPayee(api2, false);

        vm.recordLogs();
        vm.prank(safe);
        ak.setPayee(api2, false); // already removed
        assertEq(vm.getRecordedLogs().length, 0);
    }

    // ------------------------------------------------------------------ hostile tokens

    function _deployWithRaw(address token) internal returns (AgentKeys a, bytes32 aid) {
        BurnSplitterFactoryV2 f = new BurnSplitterFactoryV2(address(autonomo), token, buyback, registry);
        a = new AgentKeys(ISplitterFactory(address(f)), safe, operator, guardian, MAX_USDG, MAX_AUTONOMO, _one(api));
        vm.prank(dev);
        aid = a.open(KEY_HASH, token, TOTAL, PER_CALL, TOTAL, expiry, uint64(block.timestamp));
    }

    function _deployWith(Token token) internal returns (AgentKeys a, bytes32 aid) {
        (a, aid) = _deployWithRaw(address(token));
        token.mint(dev, 100e6);
        vm.prank(dev);
        token.approve(address(a), TOTAL);
    }

    /// A token that calls charge() again from inside transferFrom is stopped by the guard, even as the operator.
    function test_charge_cannotBeReentered() public {
        ReenteringToken bad = new ReenteringToken();
        (AgentKeys a, bytes32 aid) = _deployWith(bad);
        vm.prank(safe);
        a.setOperator(address(bad)); // worst case: the token itself is the operator
        vm.warp(block.timestamp + 1 days);
        bad.arm(a, abi.encodeCall(AgentKeys.charge, (aid, api, PER_CALL, "inner")));
        vm.prank(address(bad));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        a.charge(aid, api, PER_CALL, "outer");
        assertEq(a.allowanceOf(aid).spent, 0);
    }

    /// A token that answers false instead of reverting does not count as paid.
    function test_charge_revertsWhenTokenReturnsFalse() public {
        FalseToken bad = new FalseToken();
        (AgentKeys a, bytes32 aid) = _deployWith(bad);
        vm.prank(operator);
        vm.expectRevert(SafeTransferFrom.TransferFailed.selector);
        a.charge(aid, api, PER_CALL, "c");
        assertEq(a.allowanceOf(aid).spent, 0);
    }

    /// A token that returns nothing at all (as USDT does) still pays.
    function test_charge_worksWithTokenThatReturnsNothing() public {
        NoReturnToken quiet = new NoReturnToken();
        (AgentKeys a, bytes32 aid) = _deployWithRaw(address(quiet));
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
        usdg.approve(address(ak), type(uint256).max); // the worst case for the developer
        uint256 before = usdg.balanceOf(dev);
        address splitter = factory.splitterOf(api);
        uint256 sum;
        for (uint256 i; i < amounts.length; i++) {
            vm.warp(block.timestamp + uint256(jumps[i]) * 6 hours);
            uint128 amount = uint128(bound(amounts[i], 0, uint256(PER_CALL) * 2));
            vm.prank(operator);
            try ak.charge(id, api, amount, bytes32(i)) {
                assertGt(amount, 0);
                assertLe(amount, PER_CALL);
                assertLe(block.timestamp, expiry);
                sum += amount;
            } catch {}
        }
        assertLe(sum, TOTAL);
        assertEq(ak.allowanceOf(id).spent, sum);
        assertEq(before - usdg.balanceOf(dev), sum);
        assertEq(usdg.balanceOf(splitter), sum);
        assertEq(usdg.balanceOf(address(ak)), 0);
    }

    /// The same, with a daily cap that binds: whatever the operator sends, no UTC day is charged more than it.
    function testFuzz_charges_neverExceedTheDailyCap(uint128[40] memory amounts, uint8[40] memory jumps) public {
        uint128 daily = 1.2e6;
        vm.startPrank(dev);
        usdg.approve(address(ak), type(uint256).max);
        bytes32 aid =
            ak.open(keccak256("fuzz-daily"), address(usdg), TOTAL, PER_CALL, daily, expiry, uint64(block.timestamp));
        vm.stopPrank();
        uint256[64] memory perDay;
        uint256 firstDay = block.timestamp / 1 days;
        uint256 sum;
        for (uint256 i; i < amounts.length; i++) {
            vm.warp(block.timestamp + uint256(jumps[i] % 8) * 3 hours);
            uint128 amount = uint128(bound(amounts[i], 0, uint256(PER_CALL) * 2));
            vm.prank(operator);
            try ak.charge(aid, api, amount, bytes32(i)) {
                perDay[block.timestamp / 1 days - firstDay] += amount;
                sum += amount;
            } catch {}
        }
        for (uint256 d; d < perDay.length; d++) {
            assertLe(perDay[d], daily);
        }
        assertLe(sum, TOTAL);
        assertEq(ak.allowanceOf(aid).spent, sum);
    }

    function testFuzz_open_capsAndExpiryRules(uint128 total, uint128 perCall, uint128 daily, uint64 exp) public {
        bool ok = perCall != 0 && perCall <= daily && daily <= total && total <= MAX_USDG && exp > block.timestamp
            && exp <= block.timestamp + 365 days;
        vm.prank(dev);
        if (ok) {
            bytes32 got = ak.open(keccak256("f"), address(usdg), total, perCall, daily, exp, uint64(block.timestamp));
            assertEq(ak.allowanceOf(got).totalCap, total);
            assertEq(ak.allowanceOf(got).dailyCap, daily);
        } else {
            vm.expectRevert();
            ak.open(keccak256("f"), address(usdg), total, perCall, daily, exp, uint64(block.timestamp));
        }
    }

    function testFuzz_idOf_bindsOwnerAndKey(address a, address b, bytes32 k1, bytes32 k2) public view {
        vm.assume(a != b || k1 != k2);
        assertTrue(ak.idOf(a, k1) != ak.idOf(b, k2));
    }

    /// Whenever a payee is listed, whenever an allowance is opened and whichever moment its owner names (the block's
    /// or any earlier one), the allowance pays that payee if and only if the payee was payable (listed, and its delay
    /// over) at that moment.
    function testFuzz_payee_payableOnlyIfPayableAtTheAllowancesMoment(
        uint32 listAfter,
        uint32 openAfter,
        uint32 momentBefore,
        uint32 chargeAfter
    ) public {
        address api2 = makeAddr("api2");
        uint256 start = vm.getBlockTimestamp();
        uint256 listedAt = start + bound(listAfter, 0, 20 days);
        uint256 openedAt = start + bound(openAfter, 0, 25 days);
        uint64 asOf = uint64(openedAt - bound(momentBefore, 0, 3 days));
        bytes32 aid;
        if (openedAt < listedAt) {
            vm.warp(openedAt);
            aid = _openAsOf(keccak256("fuzz-payee"), asOf);
            vm.warp(listedAt);
            vm.prank(safe);
            ak.setPayee(api2, true);
        } else {
            vm.warp(listedAt);
            vm.prank(safe);
            ak.setPayee(api2, true);
            vm.warp(openedAt);
            aid = _openAsOf(keccak256("fuzz-payee"), asOf);
        }
        vm.warp(vm.getBlockTimestamp() + bound(chargeAfter, 0, 4 days));
        bool expected = asOf >= listedAt + 1 days;
        assertEq(ak.canPay(aid, api2), expected);
        vm.prank(operator);
        if (expected) {
            ak.charge(aid, api2, PER_CALL, "c");
        } else {
            // Still in its delay: the first version's answer. Payable by now, but not at the moment named: the new one.
            bool inDelay = vm.getBlockTimestamp() < listedAt + 1 days;
            vm.expectRevert(inDelay ? AgentKeys.PayeeNotListed.selector : AgentKeys.PayeeListedLater.selector);
            ak.charge(aid, api2, PER_CALL, "c");
        }
        assertEq(usdg.balanceOf(factory.splitterOf(api2)), expected ? PER_CALL : 0);
    }

    /// What an allowance can pay grows only when its own owner accepts the payees, and then to exactly the payees
    /// that were payable at the moment the owner names, which is any moment between the one it had and the block's.
    /// Between two acceptances, whatever the owner Safe lists, removes and lists again and however much time passes,
    /// a payee it can't pay at some moment stays unpayable. `from` is this test's own record of when each payee can
    /// be paid. At the end, charge() agrees with canPay() for every address.
    function testFuzz_payees_ofAnOpenAllowanceGrowOnlyWhenItsOwnerAccepts(uint8[48] memory steps) public {
        address[4] memory who = [api, makeAddr("p1"), makeAddr("p2"), makeAddr("p3")];
        uint256[4] memory from;
        from[0] = vm.getBlockTimestamp(); // the deployment's payee, payable since setUp's second
        uint64 moment = uint64(vm.getBlockTimestamp());
        vm.prank(dev);
        bytes32 aid = ak.open(
            keccak256("fuzz-set"),
            address(usdg),
            TOTAL,
            PER_CALL,
            TOTAL,
            uint64(vm.getBlockTimestamp() + 365 days),
            moment
        );
        bool[4] memory lost;
        for (uint256 i; i < who.length; i++) {
            lost[i] = !ak.canPay(aid, who[i]);
        }
        assertFalse(lost[0]);
        for (uint256 s; s < steps.length; s++) {
            uint256 pi = (steps[s] / 4) % 4;
            address p = who[pi];
            uint256 what = steps[s] % 4;
            uint256 nowTime = vm.getBlockTimestamp();
            if (what == 0) {
                vm.prank(safe);
                ak.setPayee(p, true);
                if (from[pi] == 0) from[pi] = nowTime + 1 days;
            } else if (what == 1) {
                vm.prank(safe);
                ak.setPayee(p, false);
                from[pi] = 0;
            } else if (what == 2) {
                vm.warp(nowTime + (uint256(steps[s]) / 16) * 6 hours);
            } else {
                // Any moment from the one it has up to now: the higher bits of the step say how far.
                moment = uint64(moment + ((nowTime - moment) * (uint256(steps[s]) / 16)) / 15);
                vm.prank(dev);
                ak.acceptPayees(aid, moment);
                for (uint256 i; i < who.length; i++) {
                    bool payable_ = from[i] != 0 && from[i] <= nowTime && from[i] <= moment;
                    assertEq(
                        ak.canPay(aid, who[i]), payable_, "accepting gives exactly the payees payable at the moment"
                    );
                    lost[i] = !payable_;
                }
            }
            for (uint256 i; i < who.length; i++) {
                bool can = ak.canPay(aid, who[i]);
                if (lost[i]) assertFalse(can, "a payee the allowance couldn't pay became payable without its owner");
                else if (!can) lost[i] = true;
            }
        }
        for (uint256 i; i < who.length; i++) {
            bool can = ak.canPay(aid, who[i]);
            vm.prank(operator);
            if (!can) vm.expectRevert();
            ak.charge(aid, who[i], PER_CALL, bytes32(i));
            assertEq(usdg.balanceOf(factory.splitterOf(who[i])), can ? PER_CALL : 0);
        }
    }
}
