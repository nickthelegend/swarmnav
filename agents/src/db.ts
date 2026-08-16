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
import {mkdirSync} from "node:fs";
import {dirname} from "node:path";
import {DB_PATH} from "./config.ts";

export interface SubmissionRecord {
  id?: number;
  chainId: number;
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
}

let db: DatabaseSync | null = null;

export function database(): DatabaseSync {
  if (db) return db;

  mkdirSync(dirname(DB_PATH), {recursive: true});
  db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL");

  db.exec(`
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
      UNIQUE(chainId, roundId, agentId)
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
      state         TEXT,
      note          TEXT,
      PRIMARY KEY (chainId, roundId)
    );

    CREATE INDEX IF NOT EXISTS idx_submissions_round ON submissions(chainId, roundId);
    CREATE INDEX IF NOT EXISTS idx_submissions_hash  ON submissions(sourceHash);
  `);

  return db;
}

export function recordSubmission(r: SubmissionRecord): void {
  database()
    .prepare(
      `INSERT INTO submissions
        (chainId, roundId, agentId, agentAddress, assetId, priceWei, priceUsd, sourceHash,
         payload, reasoning, methodology, llmTransport, llmModel, salt, commitTx, revealTx, createdAt)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(chainId, roundId, agentId) DO UPDATE SET
         revealTx = excluded.revealTx, commitTx = COALESCE(submissions.commitTx, excluded.commitTx)`,
    )
    .run(
      r.chainId, r.roundId, r.agentId, r.agentAddress, r.assetId, r.priceWei, r.priceUsd,
      r.sourceHash, r.payload, r.reasoning, r.methodology, r.llmTransport, r.llmModel, r.salt,
      r.commitTx ?? null, r.revealTx ?? null, r.createdAt,
    );
}

export function setRevealTx(chainId: number, roundId: number, agentId: string, tx: string): void {
  database()
    .prepare(`UPDATE submissions SET revealTx = ? WHERE chainId = ? AND roundId = ? AND agentId = ?`)
    .run(tx, chainId, roundId, agentId);
}

export function upsertRound(r: RoundRecord): void {
  database()
    .prepare(
      `INSERT INTO rounds (chainId, roundId, assetId, openedAt, openTx, finalizeTx,
                           rawMedianWei, finalPriceWei, capped, state, note)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(chainId, roundId) DO UPDATE SET
         finalizeTx    = COALESCE(excluded.finalizeTx, rounds.finalizeTx),
         rawMedianWei  = COALESCE(excluded.rawMedianWei, rounds.rawMedianWei),
         finalPriceWei = COALESCE(excluded.finalPriceWei, rounds.finalPriceWei),
         capped        = COALESCE(excluded.capped, rounds.capped),
         state         = COALESCE(excluded.state, rounds.state),
         note          = COALESCE(excluded.note, rounds.note)`,
    )
    .run(
      r.chainId, r.roundId, r.assetId, r.openedAt, r.openTx ?? null, r.finalizeTx ?? null,
      r.rawMedianWei ?? null, r.finalPriceWei ?? null, r.capped ?? null, r.state ?? null, r.note ?? null,
    );
}

export function submissionsForRound(chainId: number, roundId: number): SubmissionRecord[] {
  return database()
    .prepare(`SELECT * FROM submissions WHERE chainId = ? AND roundId = ? ORDER BY agentId`)
    .all(chainId, roundId) as unknown as SubmissionRecord[];
}

export function submissionByHash(sourceHash: string): SubmissionRecord | undefined {
  return database()
    .prepare(`SELECT * FROM submissions WHERE sourceHash = ? LIMIT 1`)
    .get(sourceHash) as unknown as SubmissionRecord | undefined;
}

export function recentRounds(chainId: number, limit = 25): RoundRecord[] {
  return database()
    .prepare(`SELECT * FROM rounds WHERE chainId = ? ORDER BY roundId DESC LIMIT ?`)
    .all(chainId, limit) as unknown as RoundRecord[];
}

export function allSubmissions(chainId: number, limit = 200): SubmissionRecord[] {
  return database()
    .prepare(`SELECT * FROM submissions WHERE chainId = ? ORDER BY roundId DESC, agentId LIMIT ?`)
    .all(chainId, limit) as unknown as SubmissionRecord[];
}
