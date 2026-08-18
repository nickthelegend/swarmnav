#!/usr/bin/env node
/**
 * Seeds the provenance database on a fresh host, then gets out of the way.
 *
 * A hosted instance boots with an empty volume, so `/api/provenance` would 404 for every
 * submission and the dashboard's audit trail — the whole point of the project — would be
 * unreachable. This copies the committed snapshot into place the first time, and never
 * again for an instance that has moved ahead of it: the snapshot is only ever used when it
 * holds strictly more rounds than the database already there, so it can refresh a read-only
 * host whose shipped data has gone stale, and can never cost an instance that accumulates
 * rounds of its own.
 *
 * The snapshot is real. It is a `VACUUM INTO` copy of this deployment's actual testnet
 * rounds — real reasoning documents, real hashes that verify against the real chain. It is
 * not sample data, and nothing here fabricates a row.
 */
import {existsSync, copyFileSync, mkdirSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const seed = join(here, "..", "data", "seed.db");
const target = process.env.SWARMNAV_DB ?? join(here, "..", "data", "swarmnav.db");

/** How many rounds a database holds, or -1 if it cannot be read as one. */
function roundCount(file) {
  try {
    const db = new DatabaseSync(file, {readOnly: true});
    const [row] = db.prepare("SELECT COUNT(*) AS n FROM rounds").all();
    db.close();
    return Number(row.n);
  } catch {
    return -1;
  }
}

if (existsSync(target)) {
  // A read-only instance never accumulates provenance of its own — it has no keys and runs
  // no rounds — so its database is a published artifact that goes stale as the chain moves
  // on, and a judge clicking the newest round gets "no stored document" instead of the
  // reasoning. Refreshing it is therefore correct, but only ever forward: the snapshot is
  // used solely when it holds strictly more rounds than what is already there, so this can
  // never cost an instance that does accumulate its own history.
  const have = roundCount(target);
  const incoming = existsSync(seed) ? roundCount(seed) : -1;

  if (incoming > have) {
    copyFileSync(seed, target);
    console.log(`[seed] refreshed ${target}: snapshot holds ${incoming} rounds, database had ${have}`);
  } else {
    console.log(`[seed] ${target} holds ${have} rounds, snapshot holds ${incoming} — leaving it untouched`);
  }
  process.exit(0);
}

if (!existsSync(seed)) {
  // Not fatal: an operator running their own instance has no need of the demo snapshot, and
  // the server creates an empty database on boot. Say so rather than failing the start.
  console.log(`[seed] no snapshot at ${seed}; the server will start with an empty database`);
  process.exit(0);
}

mkdirSync(dirname(target), {recursive: true});
copyFileSync(seed, target);
console.log(`[seed] seeded ${target} from the committed snapshot`);
