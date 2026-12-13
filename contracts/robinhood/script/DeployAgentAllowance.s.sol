// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {AgentAllowance, ISplitterFactory} from "../src/AgentAllowance.sol";
import {Robinhood} from "./Robinhood.sol";

interface ISafe {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
}

/// Deploys AgentAllowance (see ../AGENT_ALLOWANCE.md). Not audited yet: launched before an outside audit by the
/// founder's choice (Dec 13, 2026), with small caps.
///   ALLOWANCE_OWNER          The Safe: lists payees, names the operator and the guardian, unpauses. A Safe with at
///                            least two signers, none of them the operator or the guardian.
///   ALLOWANCE_OPERATOR       The server's hot wallet that charges calls: a little ETH for gas and nothing else.
///   ALLOWANCE_GUARDIAN       A third key that can only pause. Not the operator's, not a Safe signer's everyday key.
///   ALLOWANCE_PAYEES         Comma-separated payees, payable at once: the official APIs' payee to start.
///   ALLOWANCE_MAX_USDG       Highest total cap of one allowance in USDG, 6 decimals (50000000 = $50).
///   ALLOWANCE_MAX_AUTONOMO   The same in $AUTONOMO, 18 decimals, at the day's price (at most 10M tokens).
/// Without --broadcast it only simulates, so the checks below can be run first on a fork.
/// It prints AGENT_ALLOWANCE_START_BLOCK as Robinhood Chain's own block number, read from the RPC just before the
/// deployment. block.number inside a contract is the parent chain's number on this chain, so it isn't used.
contract DeployAgentAllowance is Script {
    /// BurnSplitterFactoryV2: the factory whose splitters the app pays (checked on chain Dec 13, 2026).
    address internal constant FACTORY = 0x8691b73eBE4064FbAaeF05Ea893cD2e5584b2C37;

    function run() external returns (AgentAllowance aa) {
        address owner = vm.envAddress("ALLOWANCE_OWNER");
        address operator = vm.envAddress("ALLOWANCE_OPERATOR");
        address guardian = vm.envAddress("ALLOWANCE_GUARDIAN");
        address[] memory payees = vm.envAddress("ALLOWANCE_PAYEES", ",");
        uint256 maxUsdg = vm.envUint("ALLOWANCE_MAX_USDG");
        uint256 maxAutonomo = vm.envUint("ALLOWANCE_MAX_AUTONOMO");

        require(block.chainid == 4663, "not Robinhood Chain");
        require(owner.code.length > 0, "owner should be the Safe (a contract)");
        address[] memory signers = ISafe(owner).getOwners();
        require(ISafe(owner).getThreshold() >= 2 && signers.length >= 2, "owner should be a Safe needing two signatures");
        for (uint256 i; i < signers.length; i++) {
            require(signers[i] != operator && signers[i] != guardian, "operator and guardian aren't Safe signers");
        }
        require(operator.code.length == 0 && guardian.code.length == 0, "operator and guardian are plain wallets");
        require(operator != address(0) && guardian != address(0), "operator and guardian are needed");
        require(operator != guardian && operator != owner && guardian != owner, "owner, operator and guardian differ");
        require(payees.length > 0, "at least one payee");
        for (uint256 i; i < payees.length; i++) {
            require(payees[i] != address(0) && payees[i] != operator && payees[i] != guardian, "bad payee");
        }
        require(maxUsdg > 0 && maxUsdg <= 1_000e6, "USDG cap between 0 and $1,000");
        require(maxAutonomo > 0 && maxAutonomo <= 10_000_000e18, "AUTONOMO cap between 0 and 10M tokens");
        require(
            ISplitterFactory(FACTORY).usdg() == Robinhood.USDG && ISplitterFactory(FACTORY).autonomo() == Robinhood.AUTONOMO,
            "factory tokens"
        );

        uint256 startBlock = robinhoodBlock();
        vm.startBroadcast();
        aa = new AgentAllowance(
            ISplitterFactory(FACTORY), owner, operator, guardian, uint128(maxUsdg), uint128(maxAutonomo), payees
        );
        vm.stopBroadcast();

        require(aa.owner() == owner && aa.operator() == operator && aa.guardian() == guardian, "roles");
        for (uint256 i; i < payees.length; i++) {
            require(aa.isPayee(payees[i]), "payee not payable");
        }
        console.log("AGENT_ALLOWANCE_ADDRESS=%s", address(aa));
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
