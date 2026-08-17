/**
 * The four valuation agents.
 *
 * Each is a different appraisal discipline, and — critically — each is shown a
 * DIFFERENT slice of the asset dossier. The income agent never sees the comparable
 * sales; the comps agent never sees the rent roll. That is what makes their
 * disagreement real: four independent estimates from four bodies of evidence, rather
 * than one model asked the same question four times.
 *
 * These are the three approaches a professional appraiser is required to consider
 * (income, sales comparison, cost), plus a forward-looking DCF anchored to the live
 * risk-free rate.
 */
import {asset, dossier, sharesOutstanding, type AssetKey, type Corruption} from "./data/assets.ts";
import {fetchTreasuryYields, type TreasuryYields} from "./data/marketData.ts";
import {fetchMarketSnapshot, formatSnapshot, type MarketSnapshot, type MetroKey} from "@swarmnav/rwa-feeds";
import type {AgentId} from "./config.ts";

export interface MethodologyContext {
  /** Which asset this round is pricing. Every prompt is built from it. */
  assetKey: AssetKey;
  /** Live yield curve — only fetched for methodologies that actually use it. */
  treasury?: TreasuryYields;
  /**
   * Live market conditions, fetched per round from FRED and the BLS.
   *
   * Every methodology gets this, not just the DCF. A sales comparison that ignores where
   * commercial property prices have actually moved is adjusting comps against nothing; a
   * cost approach that ignores construction-materials PPI is depreciating a replacement
   * cost from memory. The property facts come from the issuer — that is what an RWA
   * disclosure is — but the market it trades in is observable, and now observed.
   */
  market?: MarketSnapshot;
  /**
   * When set, this agent is run against a corrupted dossier instead of the real one.
   * Used to demonstrate the slashing path: the agent reasons honestly over bad data
   * and produces a genuinely wrong number, exactly as a compromised or misconfigured
   * data source would cause in production. The number is not faked — the INPUT is.
   */
  corruptedFeed?: boolean;
}

export interface Methodology {
  id: AgentId;
  name: string;
  discipline: string;
  metadataURI: string;
  /** True if this methodology needs live market data before it can run. */
  needsTreasury: boolean;
  systemPrompt: string;
  buildPrompt(ctx: MethodologyContext): string;
}

const SHARED_RULES = `
You are producing a valuation that will be committed to a public blockchain and used as
collateral valuation by a lending market. Real money moves on your number.

Rules:
- Value the WHOLE property in US dollars. Do not divide by the share count.
- Show the arithmetic in your reasoning. A figure you cannot derive is a figure you
  should not submit.
- Use ONLY the evidence provided below. You have no other data and must not assume any.
- Your confidence should reflect the quality of the evidence you were given, not how
  certain you feel.
- Do not anchor to a round number. Report what the method produces.
`.trim();

/**
 * Which figure a corrupted feed mangles, per methodology — always the one that
 * methodology's arithmetic actually depends on.
 *
 * Corruption has to poison an input the method READS, or it does nothing. Inflating net
 * operating income wrecks an income capitalization and leaves a cost approach untouched,
 * because the cost approach never looks at income; it works from replacement cost and
 * land. That a bad input poisoning one method is invisible to the others is precisely
 * why running four disciplines is worth the cost — but it also means a demonstration of
 * the failure has to target each method's own load-bearing figure.
 */
const CORRUPTION_BY_AGENT: Record<AgentId, Corruption> = {
  income: "income", // capitalizes NOI
  macro: "income", // discounts projected NOI
  comps: "comparables", // adjusts comparable sale prices
  cost: "replacementCost", // depreciates replacement cost + land
};

/**
 * The live-market block every methodology appends to its prompt.
 *
 * Shared rather than pasted four times: these figures have to be identical across the four
 * agents for their disagreement to mean anything. If comps and income were each handed a
 * separately-fetched snapshot, part of the spread between them would be fetch timing rather
 * than method, and the spread is the signal this whole system publishes.
 */
function liveMarketBlock(ctx: MethodologyContext): string {
  if (!ctx.market) throw new Error("no market snapshot in context — buildContext must fetch one");
  return [
    "",
    "LIVE MARKET CONDITIONS (public data, fetched this round)",
    formatSnapshot(ctx.market),
    "",
    "These are observed figures, not assumptions. Where one carries a stated age, weigh it",
    "accordingly — a figure months in arrears is evidence about the past, not the present.",
  ].join("\n");
}

export const METHODOLOGIES: Record<AgentId, Methodology> = {
  // ---------------------------------------------------------------------------
  income: {
    id: "income",
    name: "Income Capitalization",
    discipline: "Direct capitalization of stabilized net operating income",
    metadataURI: "ipfs://swarmnav/agents/income-capitalization",
    needsTreasury: false,
    systemPrompt: `${SHARED_RULES}

You are an income-approach commercial appraiser. You value income-producing property by
capitalizing its stabilized net operating income at a market-derived capitalization rate.

Your method:
1. Confirm the stabilized NOI from the rent roll and operating statement.
2. Derive an appropriate going-in cap rate for this asset class, submarket, vintage and
   occupancy. Suburban Austin Class-B office currently trades in the 7.0%-8.0% band;
   justify where within it this asset sits.
3. Value = stabilized NOI / cap rate.
4. Adjust for near-term rollover risk and any capital reserve requirement.

You do NOT have comparable sales data. Do not speculate about it.`,
    buildPrompt: (ctx) =>
      [
        dossier(
          ctx.assetKey,
          {lease: true, financials: true, market: true, physical: true},
          ctx.corruptedFeed ? CORRUPTION_BY_AGENT.income : null,
        ),
        `\nValue this property using the income capitalization approach.`,
        liveMarketBlock(ctx),
      ].join("\n"),
  },

  // ---------------------------------------------------------------------------
  comps: {
    id: "comps",
    name: "Sales Comparison",
    discipline: "Adjusted price-per-square-foot from recent comparable transactions",
    metadataURI: "ipfs://swarmnav/agents/sales-comparison",
    needsTreasury: false,
    systemPrompt: `${SHARED_RULES}

You are a sales-comparison commercial appraiser. You value property by analysing recent
arms-length sales of similar assets and adjusting for differences.

Your method:
1. Compute price per square foot for each comparable.
2. Adjust each one for differences against the subject: occupancy, vintage, condition,
   size, parking, and date of sale.
3. Weight the comparables by how similar they are — a closer match carries more weight
   than a distant one. Discard any comparable that requires adjustment so large it is
   no longer informative, and say which you discarded.
4. Apply the concluded adjusted rate to the subject's rentable area.

You do NOT have the rent roll or operating statement. Do not speculate about income.`,
    buildPrompt: (ctx) =>
      [
        dossier(
          ctx.assetKey,
          {physical: true, comparables: true, market: true},
          ctx.corruptedFeed ? CORRUPTION_BY_AGENT.comps : null,
        ),
        `\nSUBJECT OCCUPANCY: ${asset(ctx.assetKey).property.lease.occupancyPct}%`,
        `\nValue this property using the sales comparison approach.`,
        liveMarketBlock(ctx),
      ].join("\n"),
  },

  // ---------------------------------------------------------------------------
  cost: {
    id: "cost",
    name: "Cost Approach",
    discipline: "Depreciated replacement cost of improvements plus land value",
    metadataURI: "ipfs://swarmnav/agents/cost-approach",
    needsTreasury: false,
    systemPrompt: `${SHARED_RULES}

You are a cost-approach commercial appraiser. You value property as what it would cost
to replace the improvements today, less accrued depreciation, plus the land.

Your method:
1. Replacement cost new = replacement cost per sqft x rentable area.
2. Physical depreciation = effective age / total economic life. Note that a major
   renovation reduces EFFECTIVE age below chronological age.
3. Deduct external (economic) obsolescence where submarket conditions warrant it —
   an oversupplied submarket means the asset is worth less than depreciated cost.
4. Add land value = site acreage x land value per acre.

This approach sets a useful upper bound but tends to overstate value for older assets
in weak submarkets. Say so if that applies here.

You do NOT have comparable sales or the rent roll.`,
    buildPrompt: (ctx) =>
      [
        dossier(
          ctx.assetKey,
          {physical: true, costBasis: true, market: true},
          ctx.corruptedFeed ? CORRUPTION_BY_AGENT.cost : null,
        ),
        `\nValue this property using the cost approach.`,
        liveMarketBlock(ctx),
      ].join("\n"),
  },

  // ---------------------------------------------------------------------------
  macro: {
    id: "macro",
    name: "Discounted Cash Flow",
    discipline: "10-year DCF with a discount rate built from the live risk-free rate",
    metadataURI: "ipfs://swarmnav/agents/discounted-cash-flow",
    needsTreasury: true,
    systemPrompt: `${SHARED_RULES}

You are a DCF analyst. You value property as the present value of its future cash flows,
discounted at a rate built up from the CURRENT risk-free rate.

Your method:
1. Discount rate = current 10-year Treasury yield + an equity risk premium appropriate
   to suburban Class-B office. That premium is typically 400-500 bps in this market;
   justify where you land given submarket vacancy and rollover risk.
2. Project NOI over a 10-year hold with a realistic growth rate, tempered by the
   submarket's oversupply.
3. Terminal value = year-11 NOI / exit cap rate. The exit cap should sit above today's
   going-in cap to reflect the asset ageing over the hold.
4. Discount all cash flows and the terminal value back to present value.

The Treasury yield below is live market data fetched today. Use it exactly as given.`,
    buildPrompt: (ctx) => {
      if (!ctx.treasury) throw new Error("macro methodology requires live Treasury data");
      return [
        dossier(
          ctx.assetKey,
          {financials: true, lease: true, market: true, physical: true},
          ctx.corruptedFeed ? CORRUPTION_BY_AGENT.macro : null,
        ),
        `\nLIVE RISK-FREE RATE (${ctx.treasury.source}, as of ${ctx.treasury.date})`,
        `  2-year Treasury:  ${ctx.treasury.twoYearPct}%`,
        `  10-year Treasury: ${ctx.treasury.tenYearPct}%`,
        `  30-year Treasury: ${ctx.treasury.thirtyYearPct}%`,
        liveMarketBlock(ctx),
        `\nValue this property using a 10-year discounted cash flow.`,
      ].join("\n");
    },
  },
};

/** Fetches whatever live inputs the given methodologies need. */
export async function buildContext(
  ids: AgentId[],
  assetKey: AssetKey,
  corruptedFeed = false,
): Promise<MethodologyContext> {
  const ctx: MethodologyContext = {assetKey, corruptedFeed};

  // Both fetched concurrently, and both required. There is no degraded mode: a valuation
  // that silently loses its market inputs is not the same valuation, and the round would
  // rather fail loudly than post a price derived from fewer inputs than it claims.
  const metro = asset(assetKey).metro as MetroKey | undefined;
  const [treasury, market] = await Promise.all([
    ids.some((id) => METHODOLOGIES[id].needsTreasury) ? fetchTreasuryYields() : Promise.resolve(undefined),
    fetchMarketSnapshot({metro}),
  ]);
  if (treasury) ctx.treasury = treasury;
  ctx.market = market;
  return ctx;
}

/** Converts a whole-property valuation into the per-share price posted on chain. */
export function toPerSharePriceWei(valuationUsd: number, assetKey: AssetKey): bigint {
  // Per-asset denominator: the two assets are capitalised differently, and dividing by
  // the wrong share count is wrong by exactly that ratio.
  const perShare = valuationUsd / sharesOutstanding(assetKey);
  // 18 decimals, rounded to the nearest wei via a fixed-point string to avoid
  // float artefacts creeping into an on-chain price.
  return BigInt(Math.round(perShare * 1e6)) * 10n ** 12n;
}
