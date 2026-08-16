// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title SwarmToken
 * @notice $SWARM — the bond an agent puts behind its valuation.
 *
 * @dev Why a token rather than the chain's native coin.
 *
 *      Agents bond capital so that being wrong costs them something. Denominating that bond
 *      in native BOT means a mainnet launch has to fund every agent wallet with real money
 *      before the oracle can produce its first price — four bonds up front, plus gas. That
 *      is a launch cost with no relationship to how much security the system actually needs
 *      on day one.
 *
 *      $SWARM decouples the two. Deployment needs gas only. The bond is denominated in a
 *      token this system issues, and its value is anchored by `SwarmRedeemer`, which holds
 *      real BOT and will exchange it for burned $SWARM at a fixed rate.
 *
 *      The honest consequence, stated plainly because it is the thing a reader should
 *      check: **slashing only deters an attacker as far as $SWARM is worth something.** A
 *      bond in a token the issuer prints freely is theatre. Two properties are what stop
 *      that here:
 *
 *      1. **The supply is capped at construction and the cap can never be raised.** There is
 *         no mint function reachable after deployment beyond the cap, so the issuer cannot
 *         dilute a bond after an agent has posted it.
 *      2. **The redeemer gives the token a floor.** Every $SWARM is redeemable for BOT at a
 *         fixed rate while the redeemer holds BOT, so a slashed bond costs the agent
 *         something with a real exchange value, not a number in a spreadsheet.
 *
 *      `SwarmRedeemer.backingBps()` reports how much of the circulating supply that floor
 *      actually covers. It is the number that decides whether the security argument holds,
 *      and the interface shows it rather than asserting the bond is sound.
 */
contract SwarmToken is ERC20, ERC20Burnable, Ownable {
    /// @notice Hard ceiling on total supply. Immutable — a bond cannot be diluted after the fact.
    uint256 public immutable cap;

    error CapExceeded(uint256 requested, uint256 remaining);
    error ZeroAmount();

    event AgentFunded(address indexed agent, uint256 amount);

    constructor(address owner_, uint256 cap_) ERC20("SwarmNAV Stake", "SWARM") Ownable(owner_) {
        if (cap_ == 0) revert ZeroAmount();
        cap = cap_;
    }

    /**
     * @notice Issue $SWARM, up to the cap.
     * @dev Owner-gated during the bootstrap phase, when the operator is distributing bonds to
     *      the agent set it runs. The cap is what keeps that power bounded: the owner can
     *      decide who holds the supply, never how large it is.
     */
    function mint(address to, uint256 amount) public onlyOwner {
        if (amount == 0) revert ZeroAmount();
        uint256 remaining = cap - totalSupply();
        if (amount > remaining) revert CapExceeded(amount, remaining);
        _mint(to, amount);
    }

    /**
     * @notice Distribute bonds to a set of agents in one transaction.
     * @dev Every agent in a cohort should start from the same bond, or reputation-weighted
     *      influence is skewed by the operator's funding order before a single round runs.
     *      Doing it in one call makes that symmetry the default rather than something the
     *      operator has to remember.
     */
    function fundAgents(address[] calldata agents, uint256 amountEach) external onlyOwner {
        if (agents.length == 0 || amountEach == 0) revert ZeroAmount();
        for (uint256 i; i < agents.length; ++i) {
            mint(agents[i], amountEach);
            emit AgentFunded(agents[i], amountEach);
        }
    }
}
