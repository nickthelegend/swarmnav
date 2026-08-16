/**
 * Live market data.
 *
 * Commercial property values are anchored to the risk-free rate: a cap rate is a
 * Treasury yield plus a risk spread, so a move in the 10-year materially changes what
 * a building is worth. The macro agent therefore fetches the CURRENT US Treasury yield
 * curve rather than working from a number baked into this repo.
 *
 * Source: US Department of the Treasury daily par yield curve. Public, no API key.
 * This is the one genuinely live input in the system, and it is the reason two runs a
 * month apart legitimately produce different valuations.
 */

export interface TreasuryYields {
  date: string;
  twoYearPct: number;
  tenYearPct: number;
  thirtyYearPct: number;
  source: string;
}

const CURVE_URL =
  "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv";

export class MarketDataUnavailable extends Error {}

/**
 * Fetches the most recent published yield curve.
 * @param year Calendar year to pull. Defaults to the current year.
 */
export async function fetchTreasuryYields(year = new Date().getUTCFullYear()): Promise<TreasuryYields> {
  const url =
    `${CURVE_URL}/${year}/all?type=daily_treasury_yield_curve` +
    `&field_tdr_date_value=${year}&page&_format=csv`;

  let csv: string;
  try {
    const res = await fetch(url, {signal: AbortSignal.timeout(30_000)});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    csv = await res.text();
  } catch (e) {
    throw new MarketDataUnavailable(
      `Could not fetch the US Treasury yield curve: ${(e as Error).message}. ` +
        `The macro agent values this asset off the live risk-free rate and will not ` +
        `substitute a stale or invented figure.`,
    );
  }

  const lines = csv.trim().split("\n");
  if (lines.length < 2) throw new MarketDataUnavailable("Treasury yield curve response was empty");

  const header = splitCsvRow(lines[0]);
  // Rows are newest-first; row 1 is the latest published business day.
  const row = splitCsvRow(lines[1]);

  const at = (column: string): number => {
    const idx = header.findIndex((h) => h.trim().replace(/"/g, "") === column);
    if (idx === -1) throw new MarketDataUnavailable(`Treasury feed is missing the "${column}" column`);
    const value = Number(row[idx]);
    if (!Number.isFinite(value)) throw new MarketDataUnavailable(`Treasury "${column}" was not numeric`);
    return value;
  };

  return {
    date: row[0].replace(/"/g, ""),
    twoYearPct: at("2 Yr"),
    tenYearPct: at("10 Yr"),
    thirtyYearPct: at("30 Yr"),
    source: "US Department of the Treasury — daily par yield curve",
  };
}

/** Minimal CSV row splitter that respects quoted fields. */
function splitCsvRow(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let inQuotes = false;
  for (const ch of line) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === "," && !inQuotes) {
      out.push(field);
      field = "";
    } else field += ch;
  }
  out.push(field);
  return out;
}
