// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title RWAShareToken
/// @notice Fractional ownership of a single tokenized real-world asset.
/// @dev These are the shares whose per-share value SwarmNAV's agent swarm estimates. There is
///      no continuous market for them, which is precisely why an aggregating oracle cannot
///      price them and a reasoning oracle must.
contract RWAShareToken is ERC20, Ownable {
    /// @notice The SwarmNAV asset id this token's value is tracked under.
    bytes32 public immutable assetId;

    constructor(string memory name_, string memory symbol_, bytes32 assetId_, address owner_)
        ERC20(name_, symbol_)
        Ownable(owner_)
    {
        assetId = assetId_;
    }

    /// @notice Issue shares. In production this is the issuer's transfer agent; here it is the
    ///         deployer standing in for that role.
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}

/// @title USDX
/// @notice The unit of account the demo lending market lends in.
/// @dev Denominating loans in a USD unit of account is what lets the vault use SwarmNAV's USD
///      price directly, without needing a second oracle for the loan asset. That keeps the
///      integration honest: every number in the vault traces to a real on-chain source.
contract USDX is ERC20, Ownable {
    constructor(address owner_) ERC20("SwarmNAV USD", "USDX") Ownable(owner_) {}

    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
