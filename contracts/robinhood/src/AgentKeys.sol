// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// The parts of ERC-20 this contract uses.
interface IToken {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// transferFrom that also works with tokens that return nothing, as shared/Interfaces.sol does for transfer.
/// A token that reverts has its error passed on; one that answers false, or an address with no code, fails.
library SafeTransferFrom {
    error TransferFailed();

    function safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IToken.transferFrom, (from, to, amount)));
        if (!ok) {
            if (ret.length == 0) revert TransferFailed();
            assembly {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        if ((ret.length != 0 && !abi.decode(ret, (bool))) || (ret.length == 0 && token.code.length == 0)) {
            revert TransferFailed();
        }
    }
}

/// The parts of BurnSplitterFactoryV2 this contract reads.
interface ISplitterFactory {
    function splitterOf(address recipient) external view returns (address);
    function autonomo() external view returns (address);
    function usdg() external view returns (address);
}

/// @title Autonomo Agent Keys
/// @notice The second version of AgentAllowance. It lets an agent that holds no wallet pay per API call from its
///         developer's wallet. The developer makes an agent key and opens its allowance: a total cap, a cap per call,
///         a cap per UTC day and an end date, for USDG or AUTONOMO, and approves this contract for the token. The
///         money stays in the developer's wallet. For each call that answered, the operator charges the call's
///         price: it moves from the developer's wallet straight to the burn splitter of the API's payee, where the
///         usual 95/5 split applies. This contract never holds funds.
/// @dev    Changed from AgentAllowance (the first version, deployed Dec 13, 2026):
///           - An allowance pays only the payees that were payable at one moment, which its owner names when
///             opening it (`asOf`, never later than the block that opens it): charge() also requires
///             payeeFrom[recipient] <= payeesAsOf. A payee that became payable after that moment can't be paid
///             from it: one listed later, one still in its delay then, or one removed and listed again since.
///             canPay() answers that for one allowance and one payee.
///           - Only the allowance's own owner can move that moment forward, with acceptPayees(), again to a moment
///             they name that is never later than the block: the allowance then pays the payees that were payable
///             at that moment. Nobody else can do it for them.
///           - The moment is named by the owner, not taken from the block, so that a transaction that runs later
///             than it was signed (one signed by a Safe's owners and run by anyone afterwards, or one that waited)
///             accepts what was payable at the moment it names and nothing that became payable since.
///             The contract can compare that moment only with the block that runs the transaction, not with the
///             time it was signed at. So the owner signs a moment that is already past, the time of a block they
///             have read: one who signs a moment still to come accepts whatever becomes payable by then.
///           - setPayee(x, false) changes and emits nothing when x isn't listed.
///           - This comment names the owner and the payees apart.
///         Everything else is as in the first version. charge() only gained a condition: for the same allowance
///         and the same payee list, it accepts no charge the first version would refuse.
///
///         Trust model. Three parties, expected to be three different sets of keys:
///           - The owner: a Safe. It lists payees, replaces the operator, names the guardian, sets the highest total
///             cap an allowance may open with, and can pause. It is not a payee and holds no funds. In Autonomo's
///             deployment it is a 2-of-2 Safe.
///           - The payees: the addresses the listed APIs are paid to. The official APIs' payee is a second 2-of-2
///             Safe, with other signers than the owner's. An outside API's payee is its provider's own address.
///           - The operator: a hot key on Autonomo's server. The contract cannot see whether a call really
///             happened: the operator is trusted for that, within limits it cannot lift:
///               - never more than the allowance's caps, never after its end date, never once its owner closed it
///               - one charge per call id
///               - only towards the splitter of a payee that was payable at the moment the allowance's owner
///                 named when opening it, or when last accepting the payees
///         The guardian is a fourth key that can only pause, so a watcher that sees something wrong (an operator or
///         payee change nobody planned) can stop charges at once without the Safe's signers. Only the owner
///         unpauses. Pausing stops charges, new allowances and accepting payees; closing always works.
///         A payee listed after deployment is payable DELAY later, and a new operator can only charge DELAY after
///         it is named; both are public events.
///         What a stolen key can do:
///           - The operator key alone: charge open allowances, within their caps, towards payees that were
///             payable at the moment each one's owner named when opening it or last accepting the payees. It
///             cannot pay itself, and it cannot pay a payee that became payable after that moment.
///           - The owner key alone: it moves no money at once. At once it can pause and unpause, remove a payee,
///             and change the guardian and the highest cap of new allowances. It can list a payee it controls and
///             name itself operator, both DELAY later. Even then no allowance can pay that payee unless its own
///             owner opens it, or accepts the payees, naming a moment at which that payee was payable: its listing
///             had been public for DELAY by that moment. On every other allowance it can only do, as operator,
///             what a stolen operator key can.
///         Within those limits the owner is the party developers trust, up to the caps they chose.
///         The factory is fixed at deployment: a new splitter factory means a new contract.
///         An allowance's id is keccak256(owner, keyHash), so nobody can take an id by opening it first with a key
///         hash seen in a pending transaction. `keyHash` is the hash of the agent key, a random value that only
///         names the allowance to Autonomo's server: it signs nothing and this contract never sees it. The id is
///         the same as in AgentAllowance, so a developer can open the same key here.
contract AgentKeys is Ownable2Step, ReentrancyGuard, Pausable {
    using SafeTransferFrom for address;

    /// The longest an allowance can run.
    uint64 public constant MAX_DURATION = 365 days;
    /// How long after its listing a payee can first be paid, and after its naming a new operator can first charge.
    /// The payees and the operator given at deployment are active from the deployment's own second.
    uint64 public constant DELAY = 1 days;

    struct Allowance {
        address owner;
        uint64 expiry;
        bool closed;
        address token;
        /// The UTC day (unix time / 1 day) that `daySpent` counts.
        uint64 day;
        uint128 totalCap;
        uint128 spent;
        uint128 perCallCap;
        uint128 dailyCap;
        uint128 daySpent;
        /// The moment whose payees it accepts: the `asOf` its owner gave when opening it, or when last calling
        /// acceptPayees. It pays only payees that were payable by then (see charge).
        uint64 payeesAsOf;
    }

    ISplitterFactory public immutable factory;
    address public immutable usdg;
    address public immutable autonomo;

    /// The operator in place, and the one named to replace it from `pendingOperatorFrom` on. See operator().
    address private _operator;
    /// A key that can pause, and do nothing else. Zero: none.
    address public guardian;
    address public pendingOperator;
    uint64 public pendingOperatorFrom;
    /// The highest total cap an allowance can open with, per token. Zero: no new allowance in that token.
    mapping(address token => uint128) public maxTotalCap;
    /// When each listed payee can be paid from, by allowances whose owner named that moment or a later one when
    /// opening them or accepting the payees. Zero: not listed.
    mapping(address recipient => uint64) public payeeFrom;

    mapping(bytes32 id => Allowance) private _allowances;
    /// Call ids already charged, per allowance.
    mapping(bytes32 id => mapping(bytes32 callId => bool)) public charged;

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
    event Closed(bytes32 indexed id, address indexed owner, uint128 spent);
    /// The allowance's owner accepted the payees that were payable at `asOf`: when opening it, and with each
    /// acceptPayees.
    event PayeesAccepted(bytes32 indexed id, address indexed owner, uint64 asOf);
    event Charged(
        bytes32 indexed id,
        address indexed owner,
        address indexed recipient,
        address token,
        uint128 amount,
        bytes32 callId,
        address splitter
    );
    event OperatorSet(address operator, uint64 activeFrom);
    /// `payableFrom` is zero when the payee was removed.
    event PayeeSet(address indexed recipient, uint64 payableFrom);
    event MaxTotalCapSet(address indexed token, uint128 cap);
    event GuardianSet(address guardian);

    error ZeroAddress();
    error BadToken();
    error BadCaps();
    error BadExpiry();
    error BadAsOf();
    error AlreadyOpen();
    error UnknownAllowance();
    error NotAllowanceOwner();
    error AllowanceClosed();
    error AllowanceExpired();
    error NotOperator();
    error ZeroAmount();
    error OverPerCallCap();
    error OverTotalCap();
    error OverDailyCap();
    error NotPauser();
    error PayeeNotListed();
    error PayeeListedLater();
    error AlreadyCharged();
    error RenounceDisabled();

    constructor(
        ISplitterFactory factory_,
        address owner_,
        address operator_,
        address guardian_,
        uint128 maxUsdg_,
        uint128 maxAutonomo_,
        address[] memory payees_
    ) Ownable(owner_) {
        if (address(factory_) == address(0) || operator_ == address(0)) revert ZeroAddress();
        factory = factory_;
        usdg = factory_.usdg();
        autonomo = factory_.autonomo();
        if (usdg == address(0) || autonomo == address(0)) revert ZeroAddress();
        _operator = operator_;
        emit OperatorSet(operator_, uint64(block.timestamp));
        guardian = guardian_;
        emit GuardianSet(guardian_);
        maxTotalCap[usdg] = maxUsdg_;
        emit MaxTotalCapSet(usdg, maxUsdg_);
        maxTotalCap[autonomo] = maxAutonomo_;
        emit MaxTotalCapSet(autonomo, maxAutonomo_);
        for (uint256 i; i < payees_.length; i++) {
            if (payees_[i] == address(0)) revert ZeroAddress();
            payeeFrom[payees_[i]] = uint64(block.timestamp);
            emit PayeeSet(payees_[i], uint64(block.timestamp));
        }
    }

    // ------------------------------------------------------------------ developer

    /// @notice Open an allowance. Approve this contract for `totalCap` of `token` as well: nothing can be charged
    ///         without that approval, and lowering it to zero stops charges too. The allowance pays the payees that
    ///         were payable at `asOf`, and none that became payable later unless its owner accepts it (acceptPayees).
    /// @param keyHash    keccak256 of the agent key, a random value made in the developer's browser.
    /// @param token      USDG or AUTONOMO.
    /// @param totalCap   The most that can ever be charged on this allowance.
    /// @param perCallCap The most one call can cost.
    /// @param dailyCap   The most that can be charged in one UTC day. Between perCallCap and totalCap.
    /// @param expiry     Unix time after which nothing can be charged. At most MAX_DURATION ahead.
    /// @param asOf       Unix time whose payees the allowance accepts. Never later than this block. Whenever this
    ///                   transaction runs, it accepts no payee that wasn't payable at `asOf`. Meant to be the
    ///                   moment the developer read the list of payees, already past when they sign. The contract
    ///                   can't check that: a moment still to come when signed accepts what is payable by then.
    function open(
        bytes32 keyHash,
        address token,
        uint128 totalCap,
        uint128 perCallCap,
        uint128 dailyCap,
        uint64 expiry,
        uint64 asOf
    ) external whenNotPaused returns (bytes32 id) {
        if (token != usdg && token != autonomo) revert BadToken();
        if (perCallCap == 0 || perCallCap > dailyCap || dailyCap > totalCap || totalCap > maxTotalCap[token]) {
            revert BadCaps();
        }
        if (expiry <= block.timestamp || expiry > block.timestamp + MAX_DURATION) revert BadExpiry();
        if (asOf > block.timestamp) revert BadAsOf();
        id = idOf(msg.sender, keyHash);
        if (_allowances[id].owner != address(0)) revert AlreadyOpen();
        _allowances[id] = Allowance({
            owner: msg.sender,
            expiry: expiry,
            closed: false,
            token: token,
            day: 0,
            totalCap: totalCap,
            spent: 0,
            perCallCap: perCallCap,
            dailyCap: dailyCap,
            daySpent: 0,
            payeesAsOf: asOf
        });
        emit Opened(id, msg.sender, keyHash, token, totalCap, perCallCap, dailyCap, expiry);
        emit PayeesAccepted(id, msg.sender, asOf);
    }

    /// @notice Close an allowance for good. Works while paused. A closed id cannot be opened again.
    function close(bytes32 id) external {
        Allowance storage a = _allowances[id];
        if (a.owner == address(0)) revert UnknownAllowance();
        if (a.owner != msg.sender) revert NotAllowanceOwner();
        if (a.closed) revert AllowanceClosed();
        a.closed = true;
        emit Closed(id, msg.sender, a.spent);
    }

    /// @notice Let an open allowance pay the payees that were payable at `asOf`: those listed since it was
    ///         opened, or removed and listed again, once their delay is over. Only the allowance's owner can call
    ///         it. A payee still in its delay at `asOf` is not accepted. Nothing else about the allowance changes:
    ///         not its caps, its end date or what was spent. Not while paused.
    /// @param asOf Unix time whose payees the allowance accepts from now on. Never later than this block, and never
    ///             earlier than the moment the allowance already has, so an older transaction can't take back a
    ///             newer one. Whenever this transaction runs, it accepts no payee that wasn't payable at `asOf`.
    ///             Meant to be the moment the developer read the list of payees, already past when they sign. The
    ///             contract can't check that: a moment still to come when signed accepts what is payable by then.
    function acceptPayees(bytes32 id, uint64 asOf) external whenNotPaused {
        Allowance storage a = _allowances[id];
        if (a.owner == address(0)) revert UnknownAllowance();
        if (a.owner != msg.sender) revert NotAllowanceOwner();
        if (a.closed) revert AllowanceClosed();
        if (asOf > block.timestamp || asOf < a.payeesAsOf) revert BadAsOf();
        a.payeesAsOf = asOf;
        emit PayeesAccepted(id, msg.sender, asOf);
    }

    // ------------------------------------------------------------------ operator

    /// @notice Charge one answered call: `amount` moves from the allowance's owner to the splitter of `recipient`.
    ///         `recipient` must be payable now (PayeeNotListed otherwise) and must have been payable already at
    ///         the moment the allowance's owner named when opening it or last accepting the payees: a payee that
    ///         became payable after it, listed since or removed and listed again since, reverts with
    ///         PayeeListedLater. To pay it, the owner calls acceptPayees.
    /// @param callId Autonomo's id of the call. A call id can be charged once per allowance.
    function charge(bytes32 id, address recipient, uint128 amount, bytes32 callId)
        external
        nonReentrant
        whenNotPaused
        returns (address splitter)
    {
        if (msg.sender != operator()) revert NotOperator();
        Allowance storage a = _allowances[id];
        address owner_ = a.owner;
        if (owner_ == address(0)) revert UnknownAllowance();
        if (a.closed) revert AllowanceClosed();
        if (block.timestamp > a.expiry) revert AllowanceExpired();
        if (amount == 0) revert ZeroAmount();
        if (amount > a.perCallCap) revert OverPerCallCap();
        if (amount > a.totalCap - a.spent) revert OverTotalCap();
        uint64 today = uint64(block.timestamp / 1 days);
        uint128 spentToday = a.day == today ? a.daySpent : 0;
        if (amount > a.dailyCap - spentToday) revert OverDailyCap();
        if (!isPayee(recipient)) revert PayeeNotListed();
        // New in this version: the payee was already payable at the moment the owner named, when opening this or
        // when last accepting the payees.
        if (payeeFrom[recipient] > a.payeesAsOf) revert PayeeListedLater();
        if (charged[id][callId]) revert AlreadyCharged();

        a.spent += amount;
        a.day = today;
        a.daySpent = spentToday + amount;
        charged[id][callId] = true;

        address token = a.token;
        splitter = factory.splitterOf(recipient);
        token.safeTransferFrom(owner_, splitter, amount);
        emit Charged(id, owner_, recipient, token, amount, callId, splitter);
    }

    // ------------------------------------------------------------------ views

    /// The id of the allowance `owner_` opens with `keyHash`.
    function idOf(address owner_, bytes32 keyHash) public pure returns (bytes32) {
        return keccak256(abi.encode(owner_, keyHash));
    }

    /// The only address that can charge now: the operator named last once its delay has passed, else the one before.
    function operator() public view returns (address) {
        return pendingOperator != address(0) && block.timestamp >= pendingOperatorFrom ? pendingOperator : _operator;
    }

    /// Whether `recipient` is listed and its delay has passed: an allowance can pay it if its owner named a moment
    /// at or after the payee's first payable second (see canPay).
    function isPayee(address recipient) public view returns (bool) {
        uint64 from = payeeFrom[recipient];
        return from != 0 && block.timestamp >= from;
    }

    /// Whether the allowance `id` can pay `recipient`, by charge's two payee conditions: it is payable now, and was
    /// already payable at the moment the allowance's owner named when opening it or last accepting the payees. False
    /// for an unknown allowance, whose payeesAsOf is zero. It says nothing of the caps, the end date or a pause: see
    /// chargeable.
    function canPay(bytes32 id, address recipient) external view returns (bool) {
        return isPayee(recipient) && payeeFrom[recipient] <= _allowances[id].payeesAsOf;
    }

    function allowanceOf(bytes32 id) external view returns (Allowance memory) {
        return _allowances[id];
    }

    /// @notice The most a single charge could take right now: zero when the allowance is unknown, closed, expired or
    ///         paused, else the lowest of the cap per call, what is left of the total cap and of today's cap, the
    ///         owner's balance and the owner's approval to this contract. The server checks this before it serves a
    ///         call.
    function chargeable(bytes32 id) external view returns (uint256 amount) {
        Allowance storage a = _allowances[id];
        if (a.owner == address(0) || a.closed || block.timestamp > a.expiry || paused()) return 0;
        amount = a.perCallCap;
        uint256 left = a.totalCap - a.spent;
        if (left < amount) amount = left;
        uint256 leftToday = a.dailyCap - (a.day == uint64(block.timestamp / 1 days) ? a.daySpent : 0);
        if (leftToday < amount) amount = leftToday;
        uint256 balance = IToken(a.token).balanceOf(a.owner);
        if (balance < amount) amount = balance;
        uint256 approved = IToken(a.token).allowance(a.owner, address(this));
        if (approved < amount) amount = approved;
    }

    // ------------------------------------------------------------------ owner (the Safe)

    /// @notice Name a new operator, able to charge DELAY from now. Until then the current one keeps charging, so a
    ///         planned change has no gap. Naming another before the delay has passed replaces the pending one.
    ///         If the operator key is lost or stolen, pause first: that is immediate.
    function setOperator(address operator_) external onlyOwner {
        if (operator_ == address(0)) revert ZeroAddress();
        _operator = operator();
        pendingOperator = operator_;
        pendingOperatorFrom = uint64(block.timestamp) + DELAY;
        emit OperatorSet(operator_, pendingOperatorFrom);
    }

    /// @notice List a payee, payable DELAY from now by allowances whose owner names that moment or a later one,
    ///         when opening them or accepting the payees, or remove one at once. Listing a payee that is already
    ///         listed, or removing one that isn't, changes and emits nothing. A payee removed and listed again waits
    ///         the delay again, and the allowances that could pay it before can't any more until their owners
    ///         accept it.
    function setPayee(address recipient, bool allowed) external onlyOwner {
        if (recipient == address(0)) revert ZeroAddress();
        if (allowed) {
            if (payeeFrom[recipient] != 0) return;
            payeeFrom[recipient] = uint64(block.timestamp) + DELAY;
        } else {
            if (payeeFrom[recipient] == 0) return;
            delete payeeFrom[recipient];
        }
        emit PayeeSet(recipient, payeeFrom[recipient]);
    }

    /// @notice The highest total cap a new allowance can open with. Allowances already open keep their caps.
    function setMaxTotalCap(address token, uint128 cap) external onlyOwner {
        if (token != usdg && token != autonomo) revert BadToken();
        maxTotalCap[token] = cap;
        emit MaxTotalCapSet(token, cap);
    }

    /// @notice Name the key that can pause (and only pause), or zero for none. At once: it can't move funds.
    function setGuardian(address guardian_) external onlyOwner {
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    /// @notice Stop charges and new allowances at once. The owner or the guardian. Closing still works.
    function pause() external {
        if (msg.sender != owner() && (msg.sender != guardian || guardian == address(0))) revert NotPauser();
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }
}
