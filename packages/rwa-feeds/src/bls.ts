/**
 * BLS (Bureau of Labor Statistics) series, over the keyless public API.
 *
 * v1 of the public API takes no registration. v2 does, and offers more series and a higher
 * daily quota — so `apiKey` is optional here, and passing one silently upgrades the endpoint
 * rather than changing the shape of anything the caller sees.
 *
 * BLS answers `{"status":"REQUEST_NOT_PROCESSED"}` with an HTTP 200 for a bad series id or a
 * blown quota, so the status field is checked rather than the HTTP code.
 */
import {FeedError} from "./errors.ts";
import type {Observation, SeriesResult} from "./types.ts";

const V1 = "https://api.bls.gov/publicAPI/v1/timeseries/data/";
const V2 = "https://api.bls.gov/publicAPI/v2/timeseries/data/";

export const BLS_SERIES = {
  /** CPI, rent of primary residence, US city average. Monthly. */
  rentCpi: "CUUR0000SEHA",
} as const;

interface BlsResponse {
  status: string;
  message?: string[];
  Results?: {
    series?: {
      seriesID: string;
      data?: {year: string; period: string; periodName: string; value: string}[];
    }[];
  };
}

/** BLS reports a period as `M07` / `Q02` / `A01`; turn that into a real date. */
function periodToDate(year: string, period: string): string | null {
  if (/^M\d{2}$/.test(period)) {
    const month = period.slice(1);
    if (month === "13") return null; // M13 is an annual average, not a month.
    return `${year}-${month}-01`;
  }
  if (/^Q0[1-4]$/.test(period)) {
    const quarter = Number(period.slice(2));
    if (quarter === 5) return null; // Q05 is an annual average.
    return `${year}-${String((quarter - 1) * 3 + 1).padStart(2, "0")}-01`;
  }
  if (/^A\d{2}$/.test(period)) return `${year}-01-01`;
  return null;
}

/**
 * Fetches one BLS series.
 *
 * @param seriesId A BLS series id, e.g. `CUUR0000SEHA`.
 * @param opts `startYear`/`endYear` bound the request (BLS defaults to a narrow recent
 *        window); `apiKey` opts into v2.
 */
export async function fetchBlsSeries(
  seriesId: string,
  opts: {startYear?: number; endYear?: number; apiKey?: string; signal?: AbortSignal} = {},
): Promise<SeriesResult> {
  const endYear = opts.endYear ?? new Date().getUTCFullYear();
  const startYear = opts.startYear ?? endYear - 2;
  const url = opts.apiKey ? V2 : V1;

  const payload: Record<string, unknown> = {
    seriesid: [seriesId],
    startyear: String(startYear),
    endyear: String(endYear),
  };
  if (opts.apiKey) payload.registrationkey = opts.apiKey;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {"content-type": "application/json"},
      body: JSON.stringify(payload),
      signal: opts.signal,
    });
  } catch (cause) {
    throw new FeedError(`BLS request for ${seriesId} failed`, {source: "bls", seriesId, url, cause});
  }

  if (!res.ok) {
    throw new FeedError(`BLS returned HTTP ${res.status} for ${seriesId}`, {
      source: "bls",
      seriesId,
      url,
      status: res.status,
    });
  }

  const body = (await res.json()) as BlsResponse;

  // BLS reports refusals in the body with a 200 — a bad id, or the daily quota gone.
  if (body.status !== "REQUEST_SUCCEEDED") {
    throw new FeedError(
      `BLS refused the request for ${seriesId}: ${body.status}` +
        (body.message?.length ? ` — ${body.message.join("; ")}` : ""),
      {source: "bls", seriesId, url, status: res.status},
    );
  }

  const series = body.Results?.series?.find((s) => s.seriesID === seriesId) ?? body.Results?.series?.[0];
  const rows = series?.data ?? [];

  const observations: Observation[] = [];
  for (const row of rows) {
    const date = periodToDate(row.year, row.period);
    const value = Number(row.value);
    if (!date || !Number.isFinite(value)) continue;
    observations.push({date, value});
  }
  // BLS returns newest first; everything else in this package is oldest first.
  observations.sort((a, b) => a.date.localeCompare(b.date));

  if (observations.length === 0) {
    // BLS answers an unknown id with REQUEST_SUCCEEDED and an empty series rather than an
    // error, so "succeeded but empty" has to be reported as the failure it actually is.
    throw new FeedError(
      `BLS returned no observations for "${seriesId}" between ${startYear} and ${endYear}. ` +
        `The series id may not exist — check it at https://data.bls.gov/timeseries/${seriesId}`,
      {source: "bls", seriesId, url},
    );
  }

  return {
    seriesId,
    source: "bls",
    url,
    observations,
    latest: observations[observations.length - 1]!,
    fetchedAt: new Date().toISOString(),
  };
}
