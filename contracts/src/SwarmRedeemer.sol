// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {SwarmToken} from "./SwarmToken.sol";

/**
 * @title SwarmRedeemer
 * @notice Exchanges $SWARM for native BOT at a fixed rate, and is what makes a bond real.
 *
 * @dev Without this, `SwarmToken` is a number the operator prints and slashing costs an agent
 *      nothing it could not reissue. This contract is the counterweight: it holds real BOT,
 *      and any holder can burn $SWARM to take BOT out at a rate fixed at deployment.
 *
 *      That gives the bond a floor. An agent that loses half its stake has lost something it
 *      could otherwise have exchanged for BOT, which is the property the whole security
 *      argument rests on.
 *
 *      **The floor is only as deep as the balance.** This contract does not pretend
 *      otherwise: it never partially fills, never returns a smaller amount than asked, and
 *      never fails silently. A redemption it cannot cover reverts naming the shortfall, and
 *      `backingBps` reports what fraction of circulating supply the balance actually covers
 *      so a reader can judge the bond rather than take it on faith.
 *
 *      The rate is immutable. An operator who could reprice redemptions at will could
 *      devalue a posted bond retroactively, which is the same failure as an uncapped mint.
 */
contract SwarmRedeemer is ReentrancyGuard, Ownable {
    SwarmToken public immutable swarm;

    /// @notice Wei of BOT paid per 1e18 $SWARM. Fixed at deployment.
    uint256 public immutable rateWeiPerToken;

    /// @notice Set once the operator gives up the ability to withdraw backing.
    bool public backingLocked;

    error ZeroAmount();
    error InsufficientBacking(uint256 owed, uint256 available);
    error TransferFailed();
    error BackingIsLocked();

    event Funded(address indexed from, uint256 amount);
    event Redeemed(address indexed holder, uint256 swarmBurned, uint256 botPaid);
    event BackingLocked();
    event Withdrawn(address indexed to, uint256 amount);

    constructor(address owner_, SwarmToken swarm_, uint256 rateWeiPerToken_) Ownable(owner_) {
        if (rateWeiPerToken_ == 0) revert ZeroAmount();
        swarm = swarm_;
        rateWeiPerToken = rateWeiPerToken_;
    }

    /// @notice Add BOT backing. Anyone may deepen the floor; nobody needs permission to.
    function fund() external payable {
        if (msg.value == 0) revert ZeroAmount();
        emit Funded(msg.sender, msg.value);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    /// @notice BOT owed for a given amount of $SWARM.
    function quote(uint256 swarmAmount) public view returns (uint256) {
        return (swarmAmount * rateWeiPerToken) / 1e18;
    }

    /**
     * @notice Burn $SWARM and take the BOT it is worth.
     * @dev Requires an ERC-20 allowance to this contract. Burn precedes payment so a
     *      reentrant caller cannot redeem the same tokens twice.
     */
    function redeem(uint256 swarmAmount) external nonReentrant {
        if (swarmAmount == 0) revert ZeroAmount();

        uint256 owed = quote(swarmAmount);
        if (owed > address(this).balance) revert InsufficientBacking(owed, address(this).balance);

        swarm.burnFrom(msg.sender, swarmAmount);

        (bool ok,) = payable(msg.sender).call{value: owed}("");
        if (!ok) revert TransferFailed();

        emit Redeemed(msg.sender, swarmAmount, owed);
    }

    /**
     * @notice What fraction of circulating $SWARM this contract could actually pay out, in bps.
     * @dev The number that decides whether the bond means anything. 10000 is fully backed;
     *      the interface shows this rather than claiming the bond is sound.
     */
    function backingBps() external view returns (uint256) {
        uint256 supply = swarm.totalSupply();
        if (supply == 0) return 10_000;

        uint256 owedIfAllRedeemed = quote(supply);
        if (owedIfAllRedeemed == 0) return 10_000;

        uint256 bal = address(this).balance;
        if (bal >= owedIfAllRedeemed) return 10_000;
        return (bal * 10_000) / owedIfAllRedeemed;
    }

    /**
     * @notice Permanently give up the ability to withdraw backing.
     * @dev Until this is called, the operator can drain the floor out from under every posted
     *      bond, which makes the security argument conditional on trusting them. Calling it is
     *      the operator's way of removing themselves from that argument. One-way on purpose.
     */
    function lockBacking() external onlyOwner {
        backingLocked = true;
        emit BackingLocked();
    }

    /// @notice Recover unredeemed backing. Refused once locked.
    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        if (backingLocked) revert BackingIsLocked();
        if (amount == 0) revert ZeroAmount();
        if (amount > address(this).balance) revert InsufficientBacking(amount, address(this).balance);

        (bool ok,) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();

        emit Withdrawn(to, amount);
    }
}
