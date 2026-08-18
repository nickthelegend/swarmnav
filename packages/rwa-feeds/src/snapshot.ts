/**
 * Assembles the live market conditions behind a real-world-asset valuation.
 *
 * Nine series in one round trip each, fetched concurrently. The point of composing them here
 * rather than leaving the caller to it is that a valuation needs them *together and dated* —
 * a cap rate built from last week's risk-free rate and last year's credit spread is not a
 * cap rate, it is two unrelated numbers.
 *
 * Every input keeps its series id, as-of date, and source URL, so anything derived from this
 * snapshot can be re-checked against the original source by a third party.
 */
import {FRED_METRO_SERIES, FRED_SERIES, fetchFredSeries, type MetroKey} from "./fred.ts";
import {BLS_SERIES, fetchBlsSeries} from "./bls.ts";
import {FeedError} from "./errors.ts";
import type {MarketInput, MarketSnapshot, SeriesResult, UnavailableInput} from "./types.ts";

function input(
  label: string,
  unit: MarketInput["unit"],
  result: SeriesResult,
): MarketInput {
  const asOf = result.latest.date;
  const ageDays = Math.max(
    0,
    Math.round((Date.parse(result.fetchedAt) - Date.parse(`${asOf}T00:00:00Z`)) / 86_400_000),
  );
  return {
    label,
    value: result.latest.value,
    unit,
    asOf,
    ageDays,
    seriesId: result.seriesId,
    source: result.source,
    url: result.url,
  };
}

export interface SnapshotOptions {
  /** Adds metro-level labour-market inputs. Omit for a national-only snapshot. */
  metro?: MetroKey;
  /** Optional BLS v2 key. v1 is used without one and needs no registration. */
  blsApiKey?: string;
  /** Per-request timeout in milliseconds. Default 20000. */
  timeoutMs?: number;
}

/**
 * The inputs without which a snapshot is not a snapshot.
 *
 * Only the risk-free rate. A cap rate is built up from it, so a valuation that loses it has
 * lost its foundation and should not proceed. Everything else is corroborating evidence: a
 * valuation missing the rent CPI is a slightly less well-supported valuation, not an invalid
 * one, and halting the oracle over it would be the wrong trade.
 */
const REQUIRED = new Set(["treasury10y"]);

/**
 * Fetches every live input at once.
 *
 * Partial failure is tolerated for supporting series and fatal for required ones. This used
 * to fail as a whole for any series, which sounded rigorous and was actually brittle: the
 * BLS free tier allows a few dozen requests a day, and when that ran out a single
 * corroborating index took down every round — the oracle stopped pricing because a
 * supplementary statistic was rate-limited.
 *
 * What is emphatically *not* done here is substitution. A series that fails is reported in
 * `unavailable` with the reason, and the prompt block says so. The model is told the input
 * is missing rather than handed a stale or invented number, which is the distinction between
 * degrading honestly and lying quietly.
 */
export async function fetchMarketSnapshot(opts: SnapshotOptions = {}): Promise<MarketSnapshot> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const metro = opts.metro ?? null;
  const metroSeries = metro ? FRED_METRO_SERIES[metro] : null;

  try {
    const jobs = {
      treasury10y: fetchFredSeries(FRED_SERIES.treasury10y, controller.signal),
      corporateSpread: fetchFredSeries(FRED_SERIES.corporateSpread, controller.signal),
      mortgage30y: fetchFredSeries(FRED_SERIES.mortgage30y, controller.signal),
      crePriceGrowth: fetchFredSeries(FRED_SERIES.crePriceGrowth, controller.signal),
      rentalVacancyRate: fetchFredSeries(FRED_SERIES.rentalVacancyRate, controller.signal),
      nonresidentialRentPpi: fetchFredSeries(FRED_SERIES.nonresidentialRentPpi, controller.signal),
      constructionMaterialsPpi: fetchFredSeries(FRED_SERIES.constructionMaterialsPpi, controller.signal),
      rentCpi: fetchBlsSeries(BLS_SERIES.rentCpi, {apiKey: opts.blsApiKey, signal: controller.signal}),
      ...(metroSeries
        ? {
            metroUnemploymentRate: fetchFredSeries(metroSeries.unemploymentRate, controller.signal),
            metroNonfarmEmployment: fetchFredSeries(metroSeries.nonfarmEmployment, controller.signal),
          }
        : {}),
    } as Record<string, Promise<SeriesResult>>;

    const keys = Object.keys(jobs);
    const settled = await Promise.allSettled(keys.map((k) => jobs[k]!));

    const fatal = settled
      .map((r, i) => (r.status === "rejected" && REQUIRED.has(keys[i]!) ? `${keys[i]} (${(r.reason as Error).message})` : null))
      .filter((x): x is string => x !== null);

    if (fatal.length > 0) {
      throw new FeedError(
        `Could not assemble a market snapshot; a required series failed: ${fatal.join("; ")}`,
        {source: "snapshot"},
      );
    }

    const unavailable: UnavailableInput[] = [];
    const got: Record<string, SeriesResult> = {};
    for (const [i, key] of keys.entries()) {
      const r = settled[i]!;
      if (r.status === "fulfilled") {
        got[key] = r.value;
      } else {
        const err = r.reason as FeedError;
        unavailable.push({
          label: key,
          seriesId: err.seriesId ?? "unknown",
          source: (err.source as UnavailableInput["source"]) ?? "fred",
          reason: err.message,
        });
      }
    }

    return {
      metro,
      fetchedAt: new Date().toISOString(),
      treasury10y: input("10-year Treasury yield", "percent", got.treasury10y!),
      corporateSpread: got.corporateSpread ? input("US corporate credit spread (OAS)", "percent", got.corporateSpread) : null,
      mortgage30y: got.mortgage30y ? input("30-year fixed mortgage average", "percent", got.mortgage30y) : null,
      crePriceGrowth: got.crePriceGrowth ? input("US commercial property price growth", "percent", got.crePriceGrowth) : null,
      rentalVacancyRate: got.rentalVacancyRate ? input("US rental vacancy rate", "percent", got.rentalVacancyRate) : null,
      nonresidentialRentPpi: got.nonresidentialRentPpi
        ? input("PPI, lessors of nonresidential buildings", "index", got.nonresidentialRentPpi)
        : null,
      constructionMaterialsPpi: got.constructionMaterialsPpi ? input("PPI, construction materials", "index", got.constructionMaterialsPpi) : null,
      rentCpi: got.rentCpi ? input("CPI, rent of primary residence", "index", got.rentCpi) : null,
      metroUnemploymentRate: got.metroUnemploymentRate
        ? input(`${metro} metro unemployment rate`, "percent", got.metroUnemploymentRate)
        : null,
      metroNonfarmEmployment: got.metroNonfarmEmployment
        ? input(`${metro} metro nonfarm employment`, "thousands", got.metroNonfarmEmployment)
        : null,
      unavailable,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Renders a snapshot as the prompt block a valuation model reads. */
export function formatSnapshot(s: MarketSnapshot): string {
  const rows: string[] = [];
  const push = (i: MarketInput | null) => {
    if (!i) return;
    const v =
      i.unit === "percent"
        ? `${Number(i.value.toFixed(2))}%`
        : i.unit === "thousands"
          ? `${i.value.toLocaleString()}k`
          : Number(i.value.toFixed(3)).toLocaleString();
    // The lag is stated for anything more than a quarter behind, because at that point it
    // is a caveat on the figure rather than a detail about it.
    const lag = i.ageDays > 92 ? `, ${Math.round(i.ageDays / 30)} months old` : "";
    rows.push(`- ${i.label}: ${v} (as of ${i.asOf}${lag}, ${i.source.toUpperCase()} ${i.seriesId})`);
  };
  push(s.treasury10y);
  push(s.corporateSpread);
  push(s.mortgage30y);
  push(s.crePriceGrowth);
  push(s.rentalVacancyRate);
  push(s.nonresidentialRentPpi);
  push(s.constructionMaterialsPpi);
  push(s.rentCpi);
  push(s.metroUnemploymentRate);
  push(s.metroNonfarmEmployment);
  for (const u of s.unavailable) {
    rows.push(`- ${u.seriesId} (${u.source.toUpperCase()}): UNAVAILABLE this fetch — treat as unknown, do not assume a value`);
  }
  return rows.join("\n");
}
