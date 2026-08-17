#!/usr/bin/env node
/**
 * `rwa-feeds` — fetch live RWA market data from the terminal.
 *
 * Exists so the package is useful the moment it is installed, without writing any code, and
 * so a reader can confirm for themselves that the figures are real and current.
 */
import {fetchFredSeries, FRED_SERIES, FRED_METRO_SERIES, type MetroKey} from "./fred.ts";
import {fetchBlsSeries, BLS_SERIES} from "./bls.ts";
import {fetchMarketSnapshot, formatSnapshot} from "./snapshot.ts";
import {FeedError} from "./errors.ts";

const args = process.argv.slice(2);
const command = args[0];

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function usage(): void {
  console.log(`
rwa-feeds — live market data for real-world-asset valuation

  snapshot [--metro <austin|denver>] [--json]
        Every input a valuation needs, fetched together and dated.

  series <fredSeriesId> [--last N]
        One FRED series, e.g. DGS10, MORTGAGE30US, COMREPUSQ159N.

  bls <blsSeriesId> [--last N]
        One BLS series, e.g. CUUR0000SEHA.

  list  Every series this package knows about, and what each is for.

No API key is needed. FRED's CSV export and the BLS public v1 API are both open;
pass --bls-key to use BLS v2 instead.
`);
}

async function main(): Promise<void> {
  switch (command) {
    case "snapshot": {
      const metro = flag("metro") as MetroKey | undefined;
      if (metro && !(metro in FRED_METRO_SERIES)) {
        throw new Error(`unknown metro "${metro}". known: ${Object.keys(FRED_METRO_SERIES).join(", ")}`);
      }
      const snap = await fetchMarketSnapshot({metro, blsApiKey: flag("bls-key")});
      if (args.includes("--json")) {
        console.log(JSON.stringify(snap, null, 2));
        return;
      }
      console.log(`\nlive market conditions${metro ? ` — ${metro} metro` : ""}\n`);
      console.log(formatSnapshot(snap));
      console.log(`\nfetched ${snap.fetchedAt}\n`);
      return;
    }

    case "series": {
      const id = args[1];
      if (!id) throw new Error("usage: rwa-feeds series <fredSeriesId>");
      const r = await fetchFredSeries(id);
      const n = Number(flag("last") ?? 5);
      console.log(`\n${r.seriesId}  (${r.observations.length} observations, ${r.source.toUpperCase()})`);
      console.log(`${r.url}\n`);
      for (const o of r.observations.slice(-n)) console.log(`  ${o.date}  ${o.value}`);
      console.log("");
      return;
    }

    case "bls": {
      const id = args[1];
      if (!id) throw new Error("usage: rwa-feeds bls <blsSeriesId>");
      const r = await fetchBlsSeries(id, {apiKey: flag("bls-key")});
      const n = Number(flag("last") ?? 5);
      console.log(`\n${r.seriesId}  (${r.observations.length} observations, BLS)`);
      console.log(`${r.url}\n`);
      for (const o of r.observations.slice(-n)) console.log(`  ${o.date}  ${o.value}`);
      console.log("");
      return;
    }

    case "list": {
      console.log("\nnational series (FRED)\n");
      for (const [key, id] of Object.entries(FRED_SERIES)) {
        console.log(`  ${id.padEnd(18)} ${key}`);
      }
      console.log("\nnational series (BLS)\n");
      for (const [key, id] of Object.entries(BLS_SERIES)) {
        console.log(`  ${id.padEnd(18)} ${key}`);
      }
      console.log("\nmetro series (FRED)\n");
      for (const [metro, series] of Object.entries(FRED_METRO_SERIES)) {
        console.log(`  ${metro}`);
        for (const [key, id] of Object.entries(series)) console.log(`    ${id.padEnd(16)} ${key}`);
      }
      console.log("");
      return;
    }

    default:
      usage();
      // An unknown command is a usage error, and a script needs to be able to tell.
      if (command) process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  if (err instanceof FeedError) {
    console.error(`\n${err.message}`);
    if (err.url) console.error(`  source: ${err.url}`);
    console.error("\nThis package has no offline fallback — a figure it cannot fetch is not reported.\n");
  } else {
    console.error(`\n${err instanceof Error ? err.message : String(err)}\n`);
  }
  process.exitCode = 1;
});
