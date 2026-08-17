/**
 * Persistent store for agent provenance.
 *
 * The chain records a `sourceHash` for every submission. This database holds the payload that
 * hash commits to: the exact inputs the agent saw and the exact reasoning the model produced.
 * That pairing is what makes edge case 3.7 real rather than aspirational — anyone can pull the
 * payload, recompute the hash, and check it against what the agent put on-chain.
 *
 * Backed by node:sqlite (built into Node 22.6+), so this is a real file on disk that survives
 * restarts, with no external database to stand up.
 */
import {DatabaseSync} from "node:sqlite";
import {mkdirSync, statSync} from "node:fs";
import {dirname, join} from "node:path";
import {DB_PATH} from "./config.ts";

export interface SubmissionRecord {
  id?: number;
  chainId: number;
  /**
   * The ConsensusRound contract this round belongs to.
   *
   * Round ids restart at 1 on every deployment, so a chain id and a round id together do
   * not identify a round — redeploying makes new round 1 collide with old round 1, and the
   * store then answers a provenance query with a different deployment's reasoning. The
   * contract address is what actually namespaces a round id.
   */
  consensusRound: string;
  roundId: number;
  agentId: string;
  agentAddress: string;
  assetId: string;
  /** Per-share valuation as a decimal string in wei (18 decimals). */
  priceWei: string;
  /** Human-readable USD per share. */
  priceUsd: number;
  sourceHash: string;
  /** Canonical JSON of everything the hash commits to. */
  payload: string;
  reasoning: string;
  methodology: string;
  llmTransport: string;
  llmModel: string;
  salt: string;
  commitTx?: string;
  revealTx?: string;
  createdAt: string;
}

export interface RoundRecord {
  chainId: number;
  /** See SubmissionRecord.consensusRound — round ids restart on every deployment. */
  consensusRound: string;
  roundId: number;
  assetId: string;
  openedAt: string;
  openTx?: string;
  finalizeTx?: string;
  rawMedianWei?: string;
  finalPriceWei?: string;
  capped?: number;
  state?: string;
  note?: string;
  /** Total gas units burned by every transaction this round sent, from real receipts. */
  gasUsed?: string;
  /** Those gas units priced at the gas price the round actually paid, in wei. */
  gasCostWei?: string;
}

let db: DatabaseSync | null = null;

export function database(): DatabaseSync {
  if (db) return db;

  mkdirSync(dirname(DB_PATH), {recursive: true});
  db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL");

  db.exec(SCHEMA_SQL);

  migrate(db);
  return db;
}

const SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS submissions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      chainId       INTEGER NOT NULL,
      roundId       INTEGER NOT NULL,
      agentId       TEXT    NOT NULL,
      agentAddress  TEXT    NOT NULL,
      assetId       TEXT    NOT NULL,
      priceWei      TEXT    NOT NULL,
      priceUsd      REAL    NOT NULL,
      sourceHash    TEXT    NOT NULL,
      payload       TEXT    NOT NULL,
      reasoning     TEXT    NOT NULL,
      methodology   TEXT    NOT NULL,
      llmTransport  TEXT    NOT NULL,
      llmModel      TEXT    NOT NULL,
      salt          TEXT    NOT NULL,
      commitTx      TEXT,
      revealTx      TEXT,
      createdAt     TEXT    NOT NULL,
      consensusRound TEXT   NOT NULL DEFAULT '',
      UNIQUE(chainId, consensusRound, roundId, agentId)
    );

    CREATE TABLE IF NOT EXISTS rounds (
      chainId       INTEGER NOT NULL,
      roundId       INTEGER NOT NULL,
      assetId       TEXT    NOT NULL,
      openedAt      TEXT    NOT NULL,
      openTx        TEXT,
      finalizeTx    TEXT,
      rawMedianWei  TEXT,
      finalPriceWei TEXT,
      capped        INTEGER,
      gasUsed       TEXT,
      gasCostWei    TEXT,
      state         TEXT,
      note          TEXT,
      consensusRound TEXT   NOT NULL DEFAULT '',
      PRIMARY KEY (chainId, consensusRound, roundId)
    );

    CREATE INDEX IF NOT EXISTS idx_submissions_round
      ON submissions(chainId, consensusRound, roundId);
    CREATE INDEX IF NOT EXISTS idx_submissions_hash  ON submissions(sourceHash);
`;

/**
 * Schema versions, applied in order, tracked in SQLite's own `user_version`.
 *
 * Version 1 adds the deployment discriminator. A database written before it holds rounds
 * from possibly several deployments under the same ids, and there is no way to attribute
 * them after the fact — so they are left with an empty `consensusRound` rather than being
 * guessed at. They stay reachable by `sourceHash`, which is globally unique, and they can
 * never again collide with a round from a live deployment.
 *
 * Version 2 adds the measured cost of a round. Purely additive: rounds recorded before it
 * keep a null cost, which is honest — nobody measured them — rather than backfilled from
 * an average that would read like data.
 */
const SCHEMA_VERSION = 2;

function migrate(conn: DatabaseSync): void {
  const [{user_version: current}] = conn.prepare("PRAGMA user_version").all() as {
    user_version: number;
  }[];
  if (current >= SCHEMA_VERSION) return;

  if (current < 1) {
    const cols = conn.prepare("PRAGMA table_info(submissions)").all() as {name: string}[];
    if (!cols.some((c) => c.name === "consensusRound")) {
      // A pre-migration table carries the old UNIQUE constraint, which SQLite cannot alter
      // in place. Rebuild it, keeping every row.
      conn.exec("ALTER TABLE submissions RENAME TO submissions_v0");
      conn.exec("ALTER TABLE rounds RENAME TO rounds_v0");
      conn.exec(SCHEMA_SQL);
      conn.exec(`
        INSERT INTO submissions
          (chainId, roundId, agentId, agentAddress, assetId, priceWei, priceUsd, sourceHash,
           payload, reasoning, methodology, llmTransport, llmModel, salt, commitTx, revealTx,
           createdAt, consensusRound)
        SELECT chainId, roundId, agentId, agentAddress, assetId, priceWei, priceUsd, sourceHash,
               payload, reasoning, methodology, llmTransport, llmModel, salt, commitTx, revealTx,
               createdAt, ''
        FROM submissions_v0;

        INSERT INTO rounds
          (chainId, roundId, assetId, openedAt, openTx, finalizeTx, rawMedianWei,
           finalPriceWei, capped, state, note, consensusRound)
        SELECT chainId, roundId, assetId, openedAt, openTx, finalizeTx, rawMedianWei,
               finalPriceWei, capped, state, note, ''
        FROM rounds_v0;

        DROP TABLE submissions_v0;
        DROP TABLE rounds_v0;
      `);
      console.log("provenance db: migrated to schema 1 (rounds namespaced by deployment)");
    }
  }

  if (current < 2) {
    const cols = conn.prepare("PRAGMA table_info(rounds)").all() as {name: string}[];
    if (!cols.some((c) => c.name === "gasUsed")) {
      conn.exec("ALTER TABLE rounds ADD COLUMN gasUsed TEXT");
      conn.exec("ALTER TABLE rounds ADD COLUMN gasCostWei TEXT");
    }
  }

  conn.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

export function recordSubmission(r: SubmissionRecord): void {
  database()
    .prepare(
      `INSERT INTO submissions
        (chainId, consensusRound, roundId, agentId, agentAddress, assetId, priceWei, priceUsd,
         sourceHash, payload, reasoning, methodology, llmTransport, llmModel, salt, commitTx,
         revealTx, createdAt)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(chainId, consensusRound, roundId, agentId) DO UPDATE SET
         sourceHash = excluded.sourceHash,
         payload    = excluded.payload,
         reasoning  = excluded.reasoning,
         priceWei   = excluded.priceWei,
         priceUsd   = excluded.priceUsd,
         salt       = excluded.salt,
         revealTx   = COALESCE(excluded.revealTx, submissions.revealTx),
         commitTx   = COALESCE(submissions.commitTx, excluded.commitTx)`,
    )
    .run(
      r.chainId, r.consensusRound, r.roundId, r.agentId, r.agentAddress, r.assetId, r.priceWei,
      r.priceUsd, r.sourceHash, r.payload, r.reasoning, r.methodology, r.llmTransport,
      r.llmModel, r.salt, r.commitTx ?? null, r.revealTx ?? null, r.createdAt,
    );
}

export function setRevealTx(
  chainId: number,
  consensusRound: string,
  roundId: number,
  agentId: string,
  tx: string,
): void {
  database()
    .prepare(
      `UPDATE submissions SET revealTx = ?
       WHERE chainId = ? AND consensusRound = ? AND roundId = ? AND agentId = ?`,
    )
    .run(tx, chainId, consensusRound, roundId, agentId);
}

export function upsertRound(r: RoundRecord): void {
  database()
    .prepare(
      `INSERT INTO rounds (chainId, consensusRound, roundId, assetId, openedAt, openTx,
                           finalizeTx, rawMedianWei, finalPriceWei, capped, state, note,
                           gasUsed, gasCostWei)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(chainId, consensusRound, roundId) DO UPDATE SET
         finalizeTx    = COALESCE(excluded.finalizeTx, rounds.finalizeTx),
         rawMedianWei  = COALESCE(excluded.rawMedianWei, rounds.rawMedianWei),
         finalPriceWei = COALESCE(excluded.finalPriceWei, rounds.finalPriceWei),
         capped        = COALESCE(excluded.capped, rounds.capped),
         state         = COALESCE(excluded.state, rounds.state),
         note          = COALESCE(excluded.note, rounds.note),
         gasUsed       = COALESCE(excluded.gasUsed, rounds.gasUsed),
         gasCostWei    = COALESCE(excluded.gasCostWei, rounds.gasCostWei)`,
    )
    .run(
      r.chainId, r.consensusRound, r.roundId, r.assetId, r.openedAt, r.openTx ?? null,
      r.finalizeTx ?? null,
      r.rawMedianWei ?? null, r.finalPriceWei ?? null, r.capped ?? null, r.state ?? null, r.note ?? null,
      r.gasUsed ?? null, r.gasCostWei ?? null,
    );
}

export function submissionsForRound(
  chainId: number,
  consensusRound: string,
  roundId: number,
): SubmissionRecord[] {
  return database()
    .prepare(
      `SELECT * FROM submissions
       WHERE chainId = ? AND consensusRound = ? AND roundId = ? ORDER BY agentId`,
    )
    .all(chainId, consensusRound, roundId) as unknown as SubmissionRecord[];
}

export function submissionByHash(sourceHash: string): SubmissionRecord | undefined {
  return database()
    .prepare(`SELECT * FROM submissions WHERE sourceHash = ? LIMIT 1`)
    .get(sourceHash) as unknown as SubmissionRecord | undefined;
}

export function recentRounds(chainId: number, consensusRound: string, limit = 25): RoundRecord[] {
  return database()
    .prepare(
      `SELECT * FROM rounds WHERE chainId = ? AND consensusRound = ?
       ORDER BY roundId DESC LIMIT ?`,
    )
    .all(chainId, consensusRound, limit) as unknown as RoundRecord[];
}

export function allSubmissions(
  chainId: number,
  consensusRound: string,
  limit = 200,
): SubmissionRecord[] {
  return database()
    .prepare(
      `SELECT * FROM submissions WHERE chainId = ? AND consensusRound = ?
       ORDER BY roundId DESC, agentId LIMIT ?`,
    )
    .all(chainId, consensusRound, limit) as unknown as SubmissionRecord[];
}


/**
 * Copies the provenance database to a timestamped file.
 *
 * SQLite's own backup API is used rather than `cp`, because the database runs in WAL mode
 * and a file copy taken mid-write produces a backup that looks fine and restores a
 * corrupt page. This is the store that makes an AI valuation auditable; a backup that
 * silently is not one would be worse than having none.
 */
export function backup(destination?: string): {path: string; bytes: number} {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const path = destination ?? join(dirname(DB_PATH), `swarmnav-backup-${stamp}.db`);
  database().exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  return {path, bytes: statSync(path).size};
}

/**
 * Asks SQLite to verify its own pages, and reports what the store actually holds.
 *
 * Run on boot: a corrupt provenance file should be discovered when the operator starts
 * the service, not when a judge clicks a row and the drawer returns nothing.
 */
export function integrity(): {
  ok: boolean;
  message: string;
  submissions: number;
  rounds: number;
  deployments: number;
  bytes: number;
  schemaVersion: number;
} {
  const db = database();
  const [{integrity_check: message}] = db.prepare("PRAGMA integrity_check").all() as {
    integrity_check: string;
  }[];
  const one = (sql: string) => (db.prepare(sql).all()[0] as Record<string, number>);
  return {
    ok: message === "ok",
    message,
    submissions: one("SELECT COUNT(*) n FROM submissions").n,
    rounds: one("SELECT COUNT(*) n FROM rounds").n,
    deployments: one("SELECT COUNT(DISTINCT consensusRound) n FROM submissions").n,
    bytes: statSync(DB_PATH).size,
    schemaVersion: one("PRAGMA user_version").user_version,
  };
}
