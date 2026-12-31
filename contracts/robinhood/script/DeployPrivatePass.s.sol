// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PrivatePass} from "../src/PrivatePass.sol";
import {Robinhood} from "./Robinhood.sol";

interface ISafe {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
}

interface IBurner {
    function usdg() external view returns (address);
    function autonomo() external view returns (address);
}

/// Deploys PrivatePass.
///   PASS_OWNER     The Safe: sets the price, the treasury and the pricer, stops sales. It is also the treasury.
///   PASS_PRICER    The server key that signs holder prices. It holds nothing. Not a Safe signer.
///   PASS_PRICE     The list price in USDG, 6 decimals (2000000 = $2).
/// Without --broadcast it only simulates, so the checks below can be run first on a fork.
contract DeployPrivatePass is Script {
    /// BuybackBurner as deployed on Robinhood Chain (../README.md).
    address internal constant BURNER = 0x4d0D18a0EcbA457a4A8DB093553EaDEC37D08464;

    function run() external returns (PrivatePass pass) {
        address owner = vm.envAddress("PASS_OWNER");
        address pricer = vm.envAddress("PASS_PRICER");
        uint256 price = vm.envUint("PASS_PRICE");

        require(block.chainid == 4663, "not Robinhood Chain");
        require(owner.code.length > 0, "owner should be the Safe (a contract)");
        address[] memory signers = ISafe(owner).getOwners();
        require(ISafe(owner).getThreshold() >= 2 && signers.length >= 2, "owner should be a Safe needing two signatures");
        require(pricer != address(0) && pricer.code.length == 0 && pricer != owner, "pricer is a plain wallet");
        for (uint256 i; i < signers.length; i++) {
            require(signers[i] != pricer, "pricer isn't a Safe signer");
        }
        require(price >= 0.5e6 && price <= 20e6, "price between $0.50 and $20");
        require(IBurner(BURNER).usdg() == Robinhood.USDG && IBurner(BURNER).autonomo() == Robinhood.AUTONOMO, "burner tokens");

        vm.startBroadcast();
        pass = new PrivatePass(IERC20(Robinhood.USDG), BURNER, owner, owner, pricer, price);
        vm.stopBroadcast();

        require(pass.owner() == owner && pass.treasury() == owner && pass.pricer() == pricer, "roles");
        console.log("PRIVATE_PASS_ADDRESS=%s", address(pass));
    }
}
