/**
 * The asset catalogue.
 *
 * Every asset here is issuer-disclosed offering material — the same pack a human
 * appraiser would be handed. It is deliberately the only shared input: each agent gets a
 * different slice of it (see methodologies.ts), which is what makes four agents genuinely
 * disagree rather than produce four copies of one answer.
 *
 * None of these assets has a continuous market. There is no exchange to poll and no price
 * to aggregate, which is the gap SwarmNAV fills — the number has to be reasoned to.
 *
 * **The honest limit of multi-asset here.** Both assets are commercial real estate, so the
 * same four methodologies apply to both and the same agent set can price either. A
 * different asset *class* — private credit, fine art — would need a different methodology
 * set. The contracts already support that (every function takes an `assetId`); the agent
 * layer does not yet, and that is recorded in IDEAS-V3.md rather than implied by the fact
 * that a switcher exists.
 */

export interface ComparableSale {
  address: string;
  sqft: number;
  yearBuilt: number;
  soldPriceUsd: number;
  soldDate: string;
  occupancyPct: number;
  pricePerSqft: number;
  note: string;
}

const AUSTIN = {
  id: "US-TX-AUSTIN-OFFICE-001",
  name: "Braker Lane Office Building",
  assetClass: "Commercial real estate — suburban Class-B office",
  location: "North Austin, Travis County, Texas",
  submarket: "Austin Northwest / Braker corridor",

  physical: {
    rentableSqft: 42_000,
    siteAcres: 1.8,
    yearBuilt: 1998,
    lastMajorRenovation: 2019,
    stories: 3,
    parkingSpaces: 168,
    parkingRatio: "4.0 per 1,000 sqft",
    constructionType: "Steel frame, precast concrete panel",
    condition: "Good — HVAC and lobby renovated 2019, roof replaced 2021",
  },

  lease: {
    occupancyPct: 87,
    tenantCount: 9,
    weightedAvgLeaseTermYears: 3.4,
    inPlaceRentPerSqft: 27.5,
    marketRentPerSqft: 29.0,
    leaseStructure: "Full service gross",
    largestTenantPctOfNRA: 22,
    rolloverNext24MonthsPctOfNRA: 31,
  },

  financials: {
    // Effective gross income from occupied space at in-place rents.
    effectiveGrossIncomeUsd: 1_004_850,
    operatingExpensesPerSqft: 11.8,
    operatingExpensesUsd: 495_600,
    netOperatingIncomeUsd: 509_250,
    realEstateTaxesUsd: 186_400,
    capitalReservePerSqft: 0.35,
    trailing12MoNoiGrowthPct: 3.1,
  },

  market: {
    submarketVacancyPct: 18.4,
    submarketNetAbsorptionSqftTtm: -122_000,
    classBAskingRentPerSqft: 28.4,
    newSupplyUnderConstructionSqft: 310_000,
    note:
      "Austin office remains oversupplied post-2023. Class-B suburban product with parking " +
      "and recent capex has held occupancy better than the CBD tower segment.",
  },

  costBasis: {
    replacementCostPerSqft: 215,
    landValuePerAcre: 850_000,
    economicLifeYears: 50,
    effectiveAgeYears: 18, // reduced from 28 chronological by the 2019 renovation
    externalObsolescenceNote:
      "Submarket oversupply supports an external obsolescence deduction beyond physical depreciation.",
  },
} as const;

const AUSTIN_COMPS: ComparableSale[] = [
  {
    address: "9500 Metric Blvd, Austin TX",
    sqft: 38_500,
    yearBuilt: 1996,
    soldPriceUsd: 6_352_500,
    soldDate: "2026-02-11",
    occupancyPct: 91,
    pricePerSqft: 165,
    note: "Similar vintage and submarket; superior occupancy, inferior parking ratio.",
  },
  {
    address: "12401 Research Blvd, Austin TX",
    sqft: 47_200,
    yearBuilt: 2001,
    soldPriceUsd: 8_732_000,
    soldDate: "2025-11-04",
    occupancyPct: 94,
    pricePerSqft: 185,
    note: "Newer, higher occupancy, longer WALT. Upper bound comparable.",
  },
  {
    address: "8140 Burnet Rd, Austin TX",
    sqft: 41_000,
    yearBuilt: 1994,
    soldPriceUsd: 6_150_000,
    soldDate: "2026-01-23",
    occupancyPct: 78,
    pricePerSqft: 150,
    note: "Closest on size; materially weaker occupancy and deferred maintenance.",
  },
  {
    address: "3600 Parmer Ln, Austin TX",
    sqft: 52_800,
    yearBuilt: 2003,
    soldPriceUsd: 10_401_600,
    soldDate: "2025-09-30",
    occupancyPct: 96,
    pricePerSqft: 197,
    note: "Larger, newer, near-full. Requires meaningful downward adjustment.",
  },
  {
    address: "2200 Kramer Ln, Austin TX",
    sqft: 36_400,
    yearBuilt: 1999,
    soldPriceUsd: 6_188_000,
    soldDate: "2026-03-18",
    occupancyPct: 85,
    pricePerSqft: 170,
    note: "Best overall match on vintage, occupancy and condition.",
  },
];

/**
 * Which load-bearing figure a corrupted feed has mangled.
 *
 * A real misconfigured feed delivers numbers that are internally CONSISTENT and wrong —
 * the whole income block scaled by a bad unit conversion, say. It does not deliver correct
 * figures alongside a note admitting some are wrong; given that, a capable model simply
 * reconciles the contradiction and ignores the bad number, which is the opposite of the
 * failure being demonstrated. So corruption here rewrites the dossier itself.
 */

/**
 * A second, genuinely different building.
 *
 * Chosen to disagree with Austin on the axes that matter to the four methodologies: it is
 * older, smaller, fully leased to a single credit tenant on a long lease, and sits in a
 * *tightening* submarket rather than an oversupplied one. That means the income and
 * comparison approaches should land closer together here than they do on Austin, and the
 * DCF should not sit systematically low — a second asset that behaved identically would
 * prove nothing.
 */
const DENVER = {
  id: "US-CO-DENVER-FLEX-002",
  name: "Havana Street Flex/Industrial",
  assetClass: "Commercial real estate — light industrial flex",
  location: "Aurora, Arapahoe County, Colorado",
  submarket: "Denver East / Havana corridor",

  physical: {
    rentableSqft: 61_500,
    siteAcres: 4.2,
    yearBuilt: 1986,
    lastMajorRenovation: 2016,
    stories: 1,
    parkingSpaces: 92,
    parkingRatio: "1.5 per 1,000 sqft",
    constructionType: "Tilt-up concrete, steel truss roof, 24ft clear height",
    condition: "Average — roof replaced 2016, original dock equipment",
  },

  lease: {
    occupancyPct: 100,
    tenantCount: 1,
    weightedAvgLeaseTermYears: 7.1,
    inPlaceRentPerSqft: 11.4,
    marketRentPerSqft: 13.25,
    leaseStructure: "Triple net (NNN)",
    largestTenantPctOfNRA: 100,
    rolloverNext24MonthsPctOfNRA: 0,
  },

  financials: {
    effectiveGrossIncomeUsd: 701_100,
    operatingExpensesPerSqft: 1.35,
    operatingExpensesUsd: 83_025,
    netOperatingIncomeUsd: 618_075,
    realEstateTaxesUsd: 141_450,
    capitalReservePerSqft: 0.18,
    trailing12MoNoiGrowthPct: 2.4,
  },

  market: {
    submarketVacancyPct: 4.1,
    submarketNetAbsorptionSqftTtm: 640_000,
    classBAskingRentPerSqft: 13.1,
    newSupplyUnderConstructionSqft: 180_000,
    note:
      "Denver East industrial is supply-constrained; infill flex with dock loading has " +
      "compressed vacancy for eight consecutive quarters. Rents are below market on a " +
      "lease signed in 2019, so there is embedded reversion.",
  },

  costBasis: {
    replacementCostPerSqft: 148,
    landValuePerAcre: 410_000,
    economicLifeYears: 45,
    effectiveAgeYears: 22,
    externalObsolescenceNote:
      "No external obsolescence: the submarket is undersupplied. Physical depreciation " +
      "only, moderated by the 2016 roof and a long-life tilt-up shell.",
  },
} as const;

const DENVER_COMPS: ComparableSale[] = [
  {
    address: "3400 N Nome St, Aurora CO",
    sqft: 54_200,
    yearBuilt: 1989,
    soldPriceUsd: 8_672_000,
    soldDate: "2026-03-19",
    occupancyPct: 100,
    pricePerSqft: 160.0,
    note: "Single-tenant NNN, 5 years remaining. Closest use and lease structure.",
  },
  {
    address: "1250 S Potomac St, Aurora CO",
    sqft: 71_800,
    yearBuilt: 1982,
    soldPriceUsd: 10_411_000,
    soldDate: "2026-01-08",
    occupancyPct: 92,
    pricePerSqft: 145.0,
    note: "Larger, multi-tenant, shorter WALT. Discount reflects rollover risk.",
  },
  {
    address: "890 Peoria St, Aurora CO",
    sqft: 48_900,
    yearBuilt: 1991,
    soldPriceUsd: 8_069_000,
    soldDate: "2025-11-22",
    occupancyPct: 100,
    pricePerSqft: 165.0,
    note: "Superior clear height (28ft) and newer dock package; adjust downward.",
  },
  {
    address: "14500 E 39th Ave, Denver CO",
    sqft: 63_400,
    yearBuilt: 1984,
    soldPriceUsd: 9_193_000,
    soldDate: "2025-09-30",
    occupancyPct: 100,
    pricePerSqft: 145.0,
    note: "Nearly identical vintage and size; sold nine months ago, pre-compression.",
  },
  {
    address: "5601 E 42nd Ave, Denver CO",
    sqft: 39_100,
    yearBuilt: 1978,
    soldPriceUsd: 5_474_000,
    soldDate: "2026-02-11",
    occupancyPct: 88,
    pricePerSqft: 140.0,
    note: "Older, smaller, partial vacancy. Lower bound of the range.",
  },
];

/** Every asset the agents can price. The key is the operator-facing handle. */
export const ASSETS = {
  austin: {
    key: "austin",
    property: AUSTIN,
    comparables: AUSTIN_COMPS,
    sharesOutstanding: 1_000,
    /** Matches ASSET_ID in the deploy script — keccak256 of this string. */
    assetSlug: "SWARMNAV:RE:US-TX-AUSTIN-OFFICE-001",
    /** Metro key for live labour-market data. See @swarmnav/rwa-feeds FRED_METRO_SERIES. */
    metro: "austin",
    description: "Austin TX Class-B office, 42,000 sqft, 1998 build",
  },
  denver: {
    key: "denver",
    property: DENVER,
    comparables: DENVER_COMPS,
    sharesOutstanding: 1_500,
    assetSlug: "SWARMNAV:RE:US-CO-DENVER-FLEX-002",
    /** Metro key for live labour-market data. See @swarmnav/rwa-feeds FRED_METRO_SERIES. */
    metro: "denver",
    description: "Aurora CO flex/industrial, 61,500 sqft, single-tenant NNN",
  },
} as const;

export type AssetKey = keyof typeof ASSETS;
export const ASSET_KEYS = Object.keys(ASSETS) as AssetKey[];
export const DEFAULT_ASSET: AssetKey = "austin";

export function asset(key: AssetKey) {
  const a = ASSETS[key];
  if (!a) throw new Error(`unknown asset "${key}". known: ${ASSET_KEYS.join(", ")}`);
  return a;
}

/**
 * Shares outstanding for an asset. Per-asset because the two are capitalised
 * differently, and a per-share price computed against the wrong denominator is wrong by
 * exactly that ratio.
 */
export function sharesOutstanding(key: AssetKey): number {
  return asset(key).sharesOutstanding;
}

export type Corruption = "income" | "comparables" | "replacementCost" | null;

const FACTOR = 4;

/** Stable, human-readable dossier text handed to an agent, for one asset. */
export function dossier(
  assetKey: AssetKey,
  sections: {
    physical?: boolean;
    lease?: boolean;
    financials?: boolean;
    market?: boolean;
    costBasis?: boolean;
    comparables?: boolean;
  },
  corruption: Corruption = null,
): string {
  const a = asset(assetKey);
  const P = a.property;

  const parts: string[] = [
    `ASSET: ${P.name} (${P.id})`,
    `TYPE: ${P.assetClass}`,
    `LOCATION: ${P.location} — ${P.submarket}`,
    `CAPITAL STRUCTURE: ${a.sharesOutstanding.toLocaleString()} fractional shares outstanding`,
  ];

  // Scale the whole income block together so the figures still reconcile against each
  // other — an inconsistency is a tell the model would (correctly) catch.
  const financials =
    corruption === "income"
      ? {
          ...P.financials,
          effectiveGrossIncomeUsd: P.financials.effectiveGrossIncomeUsd * FACTOR,
          operatingExpensesUsd: P.financials.operatingExpensesUsd * FACTOR,
          operatingExpensesPerSqft: P.financials.operatingExpensesPerSqft * FACTOR,
          netOperatingIncomeUsd: P.financials.netOperatingIncomeUsd * FACTOR,
          realEstateTaxesUsd: P.financials.realEstateTaxesUsd * FACTOR,
        }
      : P.financials;

  const lease =
    corruption === "income"
      ? {
          ...P.lease,
          inPlaceRentPerSqft: P.lease.inPlaceRentPerSqft * FACTOR,
          marketRentPerSqft: P.lease.marketRentPerSqft * FACTOR,
        }
      : P.lease;

  const costBasis =
    corruption === "replacementCost"
      ? {
          ...P.costBasis,
          replacementCostPerSqft: P.costBasis.replacementCostPerSqft * FACTOR,
          landValuePerAcre: P.costBasis.landValuePerAcre * FACTOR,
        }
      : P.costBasis;

  const comparables =
    corruption === "comparables"
      ? a.comparables.map((c) => ({
          ...c,
          soldPriceUsd: c.soldPriceUsd * FACTOR,
          pricePerSqft: c.pricePerSqft * FACTOR,
        }))
      : a.comparables;

  if (sections.physical) parts.push(`\nPHYSICAL\n${json(P.physical)}`);
  if (sections.lease) parts.push(`\nLEASE / RENT ROLL\n${json(lease)}`);
  if (sections.financials) parts.push(`\nFINANCIALS (trailing 12 months)\n${json(financials)}`);
  if (sections.market) parts.push(`\nSUBMARKET\n${json(P.market)}`);
  if (sections.costBasis) parts.push(`\nCOST BASIS INPUTS\n${json(costBasis)}`);
  if (sections.comparables) {
    parts.push(
      `\nCOMPARABLE SALES (${comparables.length})\n` +
        comparables
          .map(
            (c) =>
              `- ${c.address} | ${c.sqft.toLocaleString()} sqft | built ${c.yearBuilt} | ` +
              `${c.occupancyPct}% occupied | sold ${c.soldDate} for $${c.soldPriceUsd.toLocaleString()} ` +
              `($${c.pricePerSqft}/sqft)\n    ${c.note}`,
          )
          .join("\n"),
    );
  }

  return parts.join("\n");
}

function json(o: unknown): string {
  return JSON.stringify(o, null, 2);
}
