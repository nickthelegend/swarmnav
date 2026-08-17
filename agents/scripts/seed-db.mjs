#!/usr/bin/env node
/**
 * Seeds the provenance database on a fresh host, then gets out of the way.
 *
 * A hosted instance boots with an empty volume, so `/api/provenance` would 404 for every
 * submission and the dashboard's audit trail — the whole point of the project — would be
 * unreachable. This copies the committed snapshot into place the first time, and never
 * again: if a database already exists it is left completely alone, because overwriting an
 * instance's accumulated rounds with a snapshot would destroy real history.
 *
 * The snapshot is real. It is a `VACUUM INTO` copy of this deployment's actual testnet
 * rounds — real reasoning documents, real hashes that verify against the real chain. It is
 * not sample data, and nothing here fabricates a row.
 */
import {existsSync, copyFileSync, mkdirSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const seed = join(here, "..", "data", "seed.db");
const target = process.env.SWARMNAV_DB ?? join(here, "..", "data", "swarmnav.db");

if (existsSync(target)) {
  console.log(`[seed] ${target} already exists — leaving it untouched`);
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
