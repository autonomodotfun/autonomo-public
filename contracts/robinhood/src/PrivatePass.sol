// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title Autonomo Private Pass
/// @notice Sells passes for private API calls. A pass is a list entry: a commitment, which is the hash of a secret only
///         its buyer knows. To call an API, the buyer proves in zero knowledge "I know the secret of one of these
///         entries, and this credit of it is new", without saying which entry. Proofs are checked by Autonomo's server.
/// @dev    What this contract does: take the price, send half to the buyback burner and half to the treasury in the same
///         transaction, and add the commitment to a public list. It never holds money, pays nobody back, and has no
///         withdrawal: money goes in to buy API calls and can't come out to another wallet.
///
///         The list only grows. Nobody, the owner included, can remove, change or reorder an entry, so everyone reads
///         the same list: that is what stops the server from showing one buyer a list of their own to recognise them.
///
///         The holder price needs a signature from `pricer`, a server key that says "this wallet has the holder price
///         until then" (the rule is an average over the day before, which a contract can't read). The worst a stolen
///         pricer key can do is sell passes at half price. The owner can replace it or set it to zero at once.
///
///         The owner (the Safe) sets the price for later buyers, the treasury and the pricer, and can stop sales. It
///         can't touch passes already sold here. Whether credits are honoured depends on the server: this contract
///         can't see calls.
contract PrivatePass is Ownable2Step, EIP712 {
    using SafeERC20 for IERC20;

    /// The credits of a pass. The same for every pass, so credits don't tell passes apart.
    uint256 public constant CREDITS = 100;
    /// The leaves of the proof circuit's tree (depth 16). Past it, a new contract is needed.
    uint256 public constant MAX_PASSES = 1 << 16;
    /// The highest price the owner can set: $1,000. A guard against a typing mistake.
    uint256 public constant MAX_PRICE = 1_000e6;
    /// The furthest ahead a holder signature may be valid.
    uint256 public constant MAX_HOLDER_WINDOW = 2 days;
    /// The scalar field of BN254: commitments are elements of it.
    uint256 internal constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    bytes32 internal constant HOLDER_TYPEHASH = keccak256("HolderPrice(address buyer,uint256 until)");

    IERC20 public immutable usdg;
    /// Where the burn half goes: BuybackBurner, which can only buy $AUTONOMO and burn it.
    address public immutable burner;

    /// Where the other half goes.
    address public treasury;
    /// Signs holder prices. Zero: no holder price.
    address public pricer;
    /// The list price of a pass, in USDG (6 decimals). Holders pay half.
    uint256 public price;
    /// Whether sales are stopped.
    bool public stopped;

    uint256[] internal _commitments;
    mapping(uint256 commitment => bool) public listed;

    event PassSold(uint256 indexed index, uint256 commitment, address indexed buyer, uint256 paid, uint256 burned);
    event PriceSet(uint256 price);
    event TreasurySet(address treasury);
    event PricerSet(address pricer);
    event StoppedSet(bool stopped);

    error ZeroAddress();
    error BadPrice();
    error BadCommitment();
    error AlreadyListed();
    error Full();
    error SalesStopped();
    error PriceAboveMax(uint256 price, uint256 max);
    error BadHolderSignature();
    error RenounceDisabled();

    constructor(IERC20 usdg_, address burner_, address owner_, address treasury_, address pricer_, uint256 price_)
        Ownable(owner_)
        EIP712("Autonomo Private Pass", "1")
    {
        if (address(usdg_) == address(0) || burner_ == address(0)) revert ZeroAddress();
        usdg = usdg_;
        burner = burner_;
        _setTreasury(treasury_);
        _setPrice(price_);
        pricer = pricer_;
        emit PricerSet(pricer_);
    }

    // ------------------------------------------------------------------ buying

    /// @notice Buy a pass at the list price. Approve this contract for the price in USDG first.
    /// @param commitment The hash of the buyer's secret. Save the secret before buying: nobody can recover it.
    /// @param maxPaid    The most to pay, so a price change can't surprise a pending purchase.
    function buy(uint256 commitment, uint256 maxPaid) external returns (uint256 index) {
        return _sell(commitment, price, maxPaid);
    }

    /// @notice Buy a pass at the holder price, half, with a signature from `pricer`.
    /// @param until     Unix time the signature is valid until.
    /// @param signature The pricer's signature of HolderPrice(msg.sender, until).
    function buyAsHolder(uint256 commitment, uint256 maxPaid, uint256 until, bytes calldata signature)
        external
        returns (uint256 index)
    {
        if (block.timestamp > until || until > block.timestamp + MAX_HOLDER_WINDOW) revert BadHolderSignature();
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(HOLDER_TYPEHASH, msg.sender, until)));
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || signer != pricer) revert BadHolderSignature();
        return _sell(commitment, holderPrice(), maxPaid);
    }

    function _sell(uint256 commitment, uint256 cost, uint256 maxPaid) internal returns (uint256 index) {
        if (stopped) revert SalesStopped();
        if (cost > maxPaid) revert PriceAboveMax(cost, maxPaid);
        if (commitment == 0 || commitment >= FIELD) revert BadCommitment();
        if (listed[commitment]) revert AlreadyListed();
        index = _commitments.length;
        if (index >= MAX_PASSES) revert Full();

        listed[commitment] = true;
        _commitments.push(commitment);
        // An odd unit goes to the burn.
        uint256 kept = cost / 2;
        uint256 burned = cost - kept;
        emit PassSold(index, commitment, msg.sender, cost, burned);

        usdg.safeTransferFrom(msg.sender, burner, burned);
        usdg.safeTransferFrom(msg.sender, treasury, kept);
    }

    // ------------------------------------------------------------------ reading

    /// @notice What a holder pays: half, rounded up.
    function holderPrice() public view returns (uint256) {
        return (price + 1) / 2;
    }

    /// @notice How many passes were sold: the size of the crowd a private call hides in.
    function count() external view returns (uint256) {
        return _commitments.length;
    }

    /// @notice The list, in the order sold: up to `max` commitments from `from` on.
    function commitments(uint256 from, uint256 max) external view returns (uint256[] memory page) {
        uint256 n = _commitments.length;
        if (from >= n) return page;
        uint256 size = n - from < max ? n - from : max;
        page = new uint256[](size);
        for (uint256 i; i < size; i++) {
            page[i] = _commitments[from + i];
        }
    }

    // ------------------------------------------------------------------ owner

    /// @notice The list price for later buyers.
    function setPrice(uint256 price_) external onlyOwner {
        _setPrice(price_);
    }

    function setTreasury(address treasury_) external onlyOwner {
        _setTreasury(treasury_);
    }

    /// @notice Name the key that signs holder prices, or zero for none.
    function setPricer(address pricer_) external onlyOwner {
        pricer = pricer_;
        emit PricerSet(pricer_);
    }

    /// @notice Stop or start sales. Passes already sold are not affected.
    function setStopped(bool stopped_) external onlyOwner {
        stopped = stopped_;
        emit StoppedSet(stopped_);
    }

    /// Without an owner, nobody could stop sales.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    function _setPrice(uint256 price_) internal {
        if (price_ < 2 || price_ > MAX_PRICE) revert BadPrice();
        price = price_;
        emit PriceSet(price_);
    }

    function _setTreasury(address treasury_) internal {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }
}
