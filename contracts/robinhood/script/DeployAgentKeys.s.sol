// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {AgentKeys, ISplitterFactory} from "../src/AgentKeys.sol";
import {Robinhood} from "./Robinhood.sol";

interface ISafe {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
}

/// What this script reads of AgentAllowance, the first version.
interface IFirstVersion {
    function owner() external view returns (address);
    function operator() external view returns (address);
    function guardian() external view returns (address);
    function isPayee(address recipient) external view returns (bool);
    function maxTotalCap(address token) external view returns (uint128);
}

/// Deploys AgentKeys, the second version of AgentAllowance (see ../AGENT_KEYS.md). Its changes from the first version
/// weren't reviewed from outside when this was written: it starts with the first version's small caps, which this
/// script reads from the chain.
/// The settings are the first version's, with the same checks (DeployAgentAllowance.s.sol):
///   ALLOWANCE_OWNER          The Safe: lists payees, names the operator and the guardian, unpauses. A Safe with at
///                            least two signers, none of them the operator or the guardian.
///   ALLOWANCE_OPERATOR       The server's hot wallet that charges calls: a little ETH for gas and nothing else.
///   ALLOWANCE_GUARDIAN       A third key that can only pause. Not the operator's, not a Safe signer's everyday key.
///   ALLOWANCE_PAYEES         Comma-separated payees, payable from the deployment's own second by every allowance
///                            whose owner names that second or a later one: the official APIs' payee to start. A
///                            payee listed later is payable a day later, and only by the allowances whose owners
///                            name that moment or a later one, when opening them or accepting the payees.
///   ALLOWANCE_MAX_USDG       Highest total cap of one allowance in USDG, 6 decimals (50000000 = $50).
///   ALLOWANCE_MAX_AUTONOMO   The same in $AUTONOMO, 18 decimals (360000000000000000000000 = 360,000 tokens).
/// This deployment keeps the first version's parties and caps: the owner, the operator and the guardian must be the
/// ones the first version has on chain, every payee one it already pays, and the two caps the ones it has now. So an
/// address or a figure mistyped or swapped in the settings stops the script. To deploy with others, change that
/// check, on purpose.
/// Without --broadcast it only simulates, so the checks below can be run first on a fork. The checks after the
/// deployment run in that simulation too: they say nothing of a broadcast that failed, so read the contract's code
/// and its roles from the chain afterwards.
/// It prints AGENT_ALLOWANCE_ADDRESS and AGENT_ALLOWANCE_START_BLOCK, the app's settings (their names are the first
/// version's). The block is Robinhood Chain's own number, read from the RPC just before the deployment:
/// block.number inside a contract is the parent chain's number on this chain, so it isn't used.
contract DeployAgentKeys is Script {
    /// BurnSplitterFactoryV2: the factory whose splitters the app pays (checked on chain Dec 13, 2026).
    address internal constant FACTORY = 0x8691b73eBE4064FbAaeF05Ea893cD2e5584b2C37;
    /// AgentAllowance, the first version (deployed Dec 13, 2026), whose parties this deployment keeps.
    address internal constant FIRST_VERSION = 0xa0840302E0aAC4d5b357e882c1625D9dE67cbf28;

    function run() external returns (AgentKeys ak) {
        address owner = vm.envAddress("ALLOWANCE_OWNER");
        address operator = vm.envAddress("ALLOWANCE_OPERATOR");
        address guardian = vm.envAddress("ALLOWANCE_GUARDIAN");
        address[] memory payees = vm.envAddress("ALLOWANCE_PAYEES", ",");
        uint256 maxUsdg = vm.envUint("ALLOWANCE_MAX_USDG");
        uint256 maxAutonomo = vm.envUint("ALLOWANCE_MAX_AUTONOMO");

        require(block.chainid == 4663, "not Robinhood Chain");
        require(owner.code.length > 0, "owner should be the Safe (a contract)");
        address[] memory signers = ISafe(owner).getOwners();
        require(
            ISafe(owner).getThreshold() >= 2 && signers.length >= 2, "owner should be a Safe needing two signatures"
        );
        for (uint256 i; i < signers.length; i++) {
            require(signers[i] != operator && signers[i] != guardian, "operator and guardian aren't Safe signers");
        }
        require(operator.code.length == 0 && guardian.code.length == 0, "operator and guardian are plain wallets");
        require(operator != address(0) && guardian != address(0), "operator and guardian are needed");
        require(operator != guardian && operator != owner && guardian != owner, "owner, operator and guardian differ");
        require(payees.length > 0, "at least one payee");
        for (uint256 i; i < payees.length; i++) {
            require(payees[i] != address(0) && payees[i] != operator && payees[i] != guardian, "bad payee");
            // The contract pays a payee's splitter, never the payee: owner and payee are two parties here.
            require(payees[i] != owner, "the owner isn't a payee");
            for (uint256 j; j < signers.length; j++) {
                require(payees[i] != signers[j], "a signer of the owner Safe isn't a payee");
            }
        }
        IFirstVersion first = IFirstVersion(FIRST_VERSION);
        require(
            owner == first.owner() && operator == first.operator() && guardian == first.guardian(),
            "owner, operator and guardian are the first version's"
        );
        for (uint256 i; i < payees.length; i++) {
            require(first.isPayee(payees[i]), "a payee the first version doesn't pay");
        }
        require(maxUsdg > 0 && maxUsdg <= 1_000e6, "USDG cap between 0 and $1,000");
        require(maxAutonomo > 0 && maxAutonomo <= 10_000_000e18, "AUTONOMO cap between 0 and 10M tokens");
        require(
            maxUsdg == first.maxTotalCap(Robinhood.USDG) && maxAutonomo == first.maxTotalCap(Robinhood.AUTONOMO),
            "the caps are the first version's"
        );
        require(
            ISplitterFactory(FACTORY).usdg() == Robinhood.USDG
                && ISplitterFactory(FACTORY).autonomo() == Robinhood.AUTONOMO,
            "factory tokens"
        );

        uint256 startBlock = robinhoodBlock();
        vm.startBroadcast();
        ak = new AgentKeys(
            ISplitterFactory(FACTORY), owner, operator, guardian, uint128(maxUsdg), uint128(maxAutonomo), payees
        );
        vm.stopBroadcast();

        require(ak.owner() == owner && ak.operator() == operator && ak.guardian() == guardian, "roles");
        require(
            ak.pendingOwner() == address(0) && ak.pendingOperator() == address(0) && !ak.paused(), "nothing pending"
        );
        require(ak.maxTotalCap(Robinhood.USDG) == maxUsdg && ak.maxTotalCap(Robinhood.AUTONOMO) == maxAutonomo, "caps");
        for (uint256 i; i < payees.length; i++) {
            // Payable from the deployment's own second: by an allowance whose owner names that second or a later one.
            require(ak.isPayee(payees[i]) && ak.payeeFrom(payees[i]) <= block.timestamp, "payee not payable");
        }
        console.log("AGENT_ALLOWANCE_ADDRESS=%s", address(ak));
        console.log("AGENT_ALLOWANCE_START_BLOCK=%s", startBlock);
    }

    /// Robinhood Chain's latest block number, from the RPC (eth_blockNumber, returned as bytes).
    function robinhoodBlock() internal returns (uint256 n) {
        bytes memory r = vm.rpc("eth_blockNumber", "[]");
        for (uint256 i; i < r.length; i++) {
            n = (n << 8) | uint8(r[i]);
        }
        require(n > block.number, "RPC block number");
    }
}
