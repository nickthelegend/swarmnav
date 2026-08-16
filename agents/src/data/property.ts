/**
 * The demo asset's disclosed fundamentals.
 *
 * This is the issuer's offering data for the tokenized property — the same material a
 * human appraiser would be handed. It is deliberately the ONLY shared input: each agent
 * is given a different slice of it (see methodologies.ts), which is what makes the
 * agents genuinely disagree rather than four copies of one answer.
 *
 * No continuous market exists for this asset. There is no exchange to poll and no price
 * to aggregate, which is exactly the gap SwarmNAV fills: the number has to be reasoned
 * to, from fundamentals, by something capable of judgement.
 */

export const SHARES_OUTSTANDING = 1_000;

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

export const PROPERTY = {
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

export const COMPARABLE_SALES: ComparableSale[] = [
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
export type Corruption = "income" | "comparables" | "replacementCost" | null;

const FACTOR = 4;

/** Stable, human-readable dossier text handed to an agent. */
export function dossier(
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
  const parts: string[] = [
    `ASSET: ${PROPERTY.name} (${PROPERTY.id})`,
    `TYPE: ${PROPERTY.assetClass}`,
    `LOCATION: ${PROPERTY.location} — ${PROPERTY.submarket}`,
    `CAPITAL STRUCTURE: ${SHARES_OUTSTANDING.toLocaleString()} fractional shares outstanding`,
  ];

  // Scale the whole income block together so the figures still reconcile against
  // each other — an inconsistency is a tell the model would (correctly) catch.
  const financials =
    corruption === "income"
      ? {
          ...PROPERTY.financials,
          effectiveGrossIncomeUsd: PROPERTY.financials.effectiveGrossIncomeUsd * FACTOR,
          operatingExpensesUsd: PROPERTY.financials.operatingExpensesUsd * FACTOR,
          operatingExpensesPerSqft: PROPERTY.financials.operatingExpensesPerSqft * FACTOR,
          netOperatingIncomeUsd: PROPERTY.financials.netOperatingIncomeUsd * FACTOR,
          realEstateTaxesUsd: PROPERTY.financials.realEstateTaxesUsd * FACTOR,
        }
      : PROPERTY.financials;

  const lease =
    corruption === "income"
      ? {
          ...PROPERTY.lease,
          inPlaceRentPerSqft: PROPERTY.lease.inPlaceRentPerSqft * FACTOR,
          marketRentPerSqft: PROPERTY.lease.marketRentPerSqft * FACTOR,
        }
      : PROPERTY.lease;

  const costBasis =
    corruption === "replacementCost"
      ? {
          ...PROPERTY.costBasis,
          replacementCostPerSqft: PROPERTY.costBasis.replacementCostPerSqft * FACTOR,
          landValuePerAcre: PROPERTY.costBasis.landValuePerAcre * FACTOR,
        }
      : PROPERTY.costBasis;

  const comparables =
    corruption === "comparables"
      ? COMPARABLE_SALES.map((c) => ({
          ...c,
          soldPriceUsd: c.soldPriceUsd * FACTOR,
          pricePerSqft: c.pricePerSqft * FACTOR,
        }))
      : COMPARABLE_SALES;

  if (sections.physical) parts.push(`\nPHYSICAL\n${json(PROPERTY.physical)}`);
  if (sections.lease) parts.push(`\nLEASE / RENT ROLL\n${json(lease)}`);
  if (sections.financials) parts.push(`\nFINANCIALS (trailing 12 months)\n${json(financials)}`);
  if (sections.market) parts.push(`\nSUBMARKET\n${json(PROPERTY.market)}`);
  if (sections.costBasis) parts.push(`\nCOST BASIS INPUTS\n${json(costBasis)}`);
  if (sections.comparables) {
    parts.push(
      `\nCOMPARABLE SALES (${comparables.length})\n` +
        comparables.map(
          (c) =>
            `- ${c.address} | ${c.sqft.toLocaleString()} sqft | built ${c.yearBuilt} | ` +
            `${c.occupancyPct}% occupied | sold ${c.soldDate} for $${c.soldPriceUsd.toLocaleString()} ` +
            `($${c.pricePerSqft}/sqft)\n    ${c.note}`,
        ).join("\n"),
    );
  }

  return parts.join("\n");
}

function json(o: unknown): string {
  return JSON.stringify(o, null, 2);
}
