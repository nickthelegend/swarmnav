/**
 * FRED (Federal Reserve Bank of St. Louis) series, over the keyless CSV endpoint.
 *
 * FRED's JSON API needs a free key. Its graph CSV export does not, and serves the same
 * observations, so this package has no credential to configure and nothing to leak.
 *
 * Two layers of response validation, for two different failure modes. An unknown series id
 * is a clean 404, which the status check catches. The body check exists for the other case:
 * an HTTP 200 carrying HTML rather than CSV — a maintenance page or an interstitial — which a
 * status-only check would hand straight to the CSV parser. Both are errors here rather than
 * something to parse around, because a fetcher that shrugs at an unexpected body is one
 * refactor away from substituting a default, and that is how live data becomes invented
 * data.
 */
import {FeedError} from "./errors.ts";
import type {Observation, SeriesResult} from "./types.ts";

const BASE = "https://fred.stlouisfed.org/graph/fredgraph.csv";

/** Series this package knows about, with what each one is actually for. */
export const FRED_SERIES = {
  /** Commercial real estate price growth, United States, per cent change. Quarterly. */
  crePriceGrowth: "COMREPUSQ159N",
  /** Rental vacancy rate, United States, per cent. Quarterly. */
  rentalVacancyRate: "RRVRUSQ156N",
  /** 30-year fixed mortgage average, per cent. Weekly — the financing-cost anchor. */
  mortgage30y: "MORTGAGE30US",
  /** 10-year Treasury constant maturity, per cent. Daily — the risk-free anchor. */
  treasury10y: "DGS10",
  /** ICE BofA US Corporate option-adjusted spread, per cent. Daily — the risk premium. */
  corporateSpread: "BAMLC0A0CM",
  /** PPI, lessors of nonresidential buildings. Monthly — what landlords actually charge. */
  nonresidentialRentPpi: "PCU5311205311202",
  /** PPI, construction materials. Monthly — feeds the cost approach directly. */
  constructionMaterialsPpi: "WPU1361",
} as const;

export type FredSeriesKey = keyof typeof FRED_SERIES;

/** Metro-level series, keyed by the metro slug this package uses. */
export const FRED_METRO_SERIES = {
  austin: {unemploymentRate: "AUST448URN", nonfarmEmployment: "AUST448NA"},
  denver: {unemploymentRate: "DENV708URN", nonfarmEmployment: "DENV708NA"},
} as const;

export type MetroKey = keyof typeof FRED_METRO_SERIES;

/**
 * Fetches one FRED series.
 *
 * @param seriesId A FRED series id, e.g. `DGS10`.
 * @param signal Optional abort signal; the caller owns the timeout policy.
 * @returns Every observation FRED returned, oldest first, with the missing ones dropped —
 *          FRED writes `.` for a no-observation day and a `.` is not a number.
 */
export async function fetchFredSeries(seriesId: string, signal?: AbortSignal): Promise<SeriesResult> {
  const url = `${BASE}?id=${encodeURIComponent(seriesId)}`;

  let res: Response;
  try {
    res = await fetch(url, {signal, headers: {accept: "text/csv,text/plain"}});
  } catch (cause) {
    throw new FeedError(`FRED request for ${seriesId} failed`, {source: "fred", seriesId, url, cause});
  }

  if (!res.ok) {
    throw new FeedError(`FRED returned HTTP ${res.status} for ${seriesId}`, {
      source: "fred",
      seriesId,
      url,
      status: res.status,
    });
  }

  const body = await res.text();

  // A 200 carrying markup is not data. Refuse it rather than hand it to the CSV parser.
  if (/^\s*</.test(body) || /<html/i.test(body.slice(0, 400))) {
    throw new FeedError(
      `FRED answered for "${seriesId}" with an HTML page rather than CSV, despite an HTTP ` +
        `${res.status}. Check the series at https://fred.stlouisfed.org/series/${seriesId}`,
      {source: "fred", seriesId, url, status: res.status},
    );
  }

  const lines = body.trim().split(/\r?\n/);
  const header = lines.shift();
  if (!header || !header.toLowerCase().startsWith("observation_date")) {
    throw new FeedError(`FRED returned an unrecognised CSV header for ${seriesId}: ${header ?? "(empty)"}`, {
      source: "fred",
      seriesId,
      url,
    });
  }

  const observations: Observation[] = [];
  for (const line of lines) {
    const [date, raw] = line.split(",");
    // FRED marks a gap with ".". Dropping it is right; coercing it to 0 would be a lie.
    if (!date || raw == null || raw === "." || raw.trim() === "") continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    observations.push({date, value});
  }

  if (observations.length === 0) {
    throw new FeedError(`FRED returned no usable observations for ${seriesId}`, {
      source: "fred",
      seriesId,
      url,
    });
  }

  return {
    seriesId,
    source: "fred",
    url,
    observations,
    latest: observations[observations.length - 1]!,
    fetchedAt: new Date().toISOString(),
  };
}
