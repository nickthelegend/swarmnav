/** One dated observation from a statistical series. */
export interface Observation {
  /** ISO date of the observation period, as the source reports it. */
  date: string;
  value: number;
}

/** A full series, with enough provenance to re-fetch and re-check it. */
export interface SeriesResult {
  seriesId: string;
  source: "fred" | "bls" | "treasury";
  /** The exact URL this came from, so a reader can verify it themselves. */
  url: string;
  observations: Observation[];
  /** The newest observation. Never synthesised — always a real reported figure. */
  latest: Observation;
  fetchedAt: string;
}

/** One live input, reduced to what a valuation actually consumes. */
export interface MarketInput {
  label: string;
  value: number;
  unit: "percent" | "index" | "thousands" | "count";
  asOf: string;
  /**
   * Days between `asOf` and when this was fetched.
   *
   * Carried explicitly because publication lag varies wildly between these series and it
   * changes how much weight an input deserves: the Treasury yield is a day old, while
   * commercial property price growth is quarterly *and* published in arrears, so it can be
   * more than a year behind. A consumer that cannot see the lag will treat both as "today".
   */
  ageDays: number;
  seriesId: string;
  source: "fred" | "bls" | "treasury";
  url: string;
}

/**
 * The live market conditions behind a valuation, at a moment in time.
 *
 * Deliberately not a bag of raw series: these are the inputs an appraiser reaches for when
 * setting a cap rate, adjusting comparables, or judging whether a rent roll is defensible.
 */
export interface MarketSnapshot {
  /** Metro this snapshot was assembled for, when a metro-specific one was requested. */
  metro: string | null;
  fetchedAt: string;
  /** Risk-free rate, per cent. The base of any cap rate built from the ground up. */
  treasury10y: MarketInput;
  /** Corporate credit spread, per cent — the market's current price of risk. */
  corporateSpread: MarketInput;
  /** 30-year mortgage average, per cent — the financing cost a buyer faces. */
  mortgage30y: MarketInput;
  /** Commercial real estate price growth, per cent. */
  crePriceGrowth: MarketInput;
  /** National rental vacancy rate, per cent. */
  rentalVacancyRate: MarketInput;
  /** PPI for lessors of nonresidential buildings — landlord pricing power. */
  nonresidentialRentPpi: MarketInput;
  /** PPI for construction materials — the cost approach's replacement-cost driver. */
  constructionMaterialsPpi: MarketInput;
  /** CPI rent of primary residence, from BLS. */
  rentCpi: MarketInput;
  /** Metro unemployment rate, per cent. Null when no metro was requested. */
  metroUnemploymentRate: MarketInput | null;
  /** Metro total nonfarm employment, thousands. Null when no metro was requested. */
  metroNonfarmEmployment: MarketInput | null;
}
