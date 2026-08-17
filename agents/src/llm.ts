/**
 * Real LLM inference for the valuation agents.
 *
 * Two transports, both of which perform genuine model inference:
 *
 *   1. `anthropic-api` — the official Anthropic SDK, used whenever ANTHROPIC_API_KEY
 *      is set. This path uses structured outputs (`output_config.format`), so the
 *      valuation comes back schema-validated rather than scraped out of prose.
 *
 *   2. `claude-cli`   — the locally installed `claude` binary in non-interactive
 *      mode, which reuses the operator's existing authenticated session. Same model,
 *      same inference, different credential path. Structured outputs are not exposed
 *      over the CLI, so this transport asks for raw JSON and validates it here.
 *
 * There is deliberately NO deterministic or canned fallback. If neither transport is
 * available, or the model fails to return a usable valuation, the agent raises and
 * declines to submit. An oracle that invents a number when its reasoning step is
 * broken is worse than an oracle that misses a round.
 */
import {spawn} from "node:child_process";

export type Transport = "anthropic-api" | "claude-cli";

export interface Valuation {
  /** Total USD value of the asset, not per share. */
  valuationUsd: number;
  confidence: "low" | "medium" | "high";
  keyAssumptions: string[];
  reasoning: string;
}

export interface InferenceResult {
  valuation: Valuation;
  transport: Transport;
  model: string;
  rawResponse: string;
  /** The exact user prompt the model saw, recorded so the valuation stays auditable. */
  rawPrompt: string;
}

export const DEFAULT_MODEL = process.env.SWARMNAV_MODEL ?? "claude-opus-5";

/**
 * Output budget per valuation.
 *
 * Raised from 2000. Once each agent began reading a live market block alongside its dossier
 * slice, the answers got longer — the models cite the specific series they leaned on, and
 * name the ones they could not corroborate — and 2000 tokens started cutting them off
 * mid-JSON. A truncated answer is a failed round and a wasted inference call, so this sits
 * with headroom rather than at the edge of what a good answer needs.
 */
export const DEFAULT_MAX_TOKENS = Number(process.env.SWARMNAV_MAX_TOKENS ?? 4000);

/**
 * JSON Schema the model's answer is constrained to on the API transport, and
 * validated against on both transports.
 */
const VALUATION_SCHEMA = {
  type: "object",
  properties: {
    valuationUsd: {
      type: "number",
      description: "Total USD market value of the whole asset. A plain number, no currency symbols.",
    },
    confidence: {type: "string", enum: ["low", "medium", "high"]},
    keyAssumptions: {
      type: "array",
      items: {type: "string"},
      description: "The specific figures and judgements this valuation depends on.",
    },
    reasoning: {
      type: "string",
      description: "Step-by-step derivation, showing the arithmetic that produced the figure.",
    },
  },
  required: ["valuationUsd", "confidence", "keyAssumptions", "reasoning"],
  additionalProperties: false,
} as const;

export class InferenceUnavailable extends Error {}
export class InferenceFailed extends Error {}

/** Which transports are usable right now. */
export async function availableTransports(): Promise<Transport[]> {
  const out: Transport[] = [];
  if (process.env.ANTHROPIC_API_KEY) out.push("anthropic-api");
  if (await hasClaudeCli()) out.push("claude-cli");
  return out;
}

async function hasClaudeCli(): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = spawn("claude", ["--version"], {stdio: "ignore"});
    probe.on("error", () => resolve(false));
    probe.on("close", (code) => resolve(code === 0));
  });
}

/**
 * Runs one valuation. Tries the API transport first when a key is present, then the
 * local CLI. Throws rather than returning a made-up number.
 */
export async function valuate(opts: {
  system: string;
  user: string;
  model?: string;
  maxTokens?: number;
}): Promise<InferenceResult> {
  const model = opts.model ?? DEFAULT_MODEL;
  const transports = await availableTransports();

  if (transports.length === 0) {
    throw new InferenceUnavailable(
      "No inference transport available. SwarmNAV agents perform real model inference and will not " +
        "fabricate a valuation.\n" +
        "  Either:  export ANTHROPIC_API_KEY=sk-ant-...\n" +
        "  Or:      install the Claude CLI and sign in (https://claude.com/claude-code)",
    );
  }

  let lastError: unknown;
  for (const transport of transports) {
    try {
      const result =
        transport === "anthropic-api"
          ? await viaAnthropicApi(opts.system, opts.user, model, opts.maxTokens ?? DEFAULT_MAX_TOKENS)
          : await viaClaudeCli(opts.system, opts.user, model, opts.maxTokens ?? DEFAULT_MAX_TOKENS);
      return {...result, rawPrompt: opts.user};
    } catch (err) {
      lastError = err;
      if (err instanceof InferenceUnavailable) continue; // try the next transport
      throw err;
    }
  }
  throw lastError ?? new InferenceUnavailable("all transports failed");
}

// -----------------------------------------------------------------------------
// Transport 1: official Anthropic SDK
// -----------------------------------------------------------------------------

async function viaAnthropicApi(
  system: string,
  user: string,
  model: string,
  maxTokens: number,
): Promise<Omit<InferenceResult, "rawPrompt">> {
  let Anthropic: typeof import("@anthropic-ai/sdk").default;
  try {
    Anthropic = (await import("@anthropic-ai/sdk")).default;
  } catch {
    throw new InferenceUnavailable("@anthropic-ai/sdk is not installed; run `npm install` in agents/");
  }

  const client = new Anthropic();
  const response = await client.messages.create({
    model,
    max_tokens: maxTokens,
    system,
    messages: [{role: "user", content: user}],
    // Constrain the answer to the schema so the price is never parsed out of prose.
    output_config: {format: {type: "json_schema", schema: VALUATION_SCHEMA}},
  });

  // A safety refusal must not be silently read as content.
  if (response.stop_reason === "refusal") {
    throw new InferenceFailed(`model declined the valuation request (${response.stop_details?.category})`);
  }

  const text = response.content
    .filter((b): b is Extract<typeof b, {type: "text"}> => b.type === "text")
    .map((b) => b.text)
    .join("");

  return {valuation: parseValuation(text), transport: "anthropic-api", model, rawResponse: text};
}

// -----------------------------------------------------------------------------
// Transport 2: local Claude CLI
// -----------------------------------------------------------------------------

async function viaClaudeCli(
  system: string,
  user: string,
  model: string,
  maxTokens: number,
): Promise<Omit<InferenceResult, "rawPrompt">> {
  // The CLI has no structured-output flag, so the schema is stated in the prompt and
  // enforced by `parseValuation` on the way back.
  const systemWithSchema =
    `${system}\n\n` +
    `Reply with a single raw JSON object and nothing else — no prose, no markdown fences.\n` +
    `Schema: ${JSON.stringify(VALUATION_SCHEMA)}`;

  const args = [
    "-p",
    user,
    "--system-prompt",
    systemWithSchema,
    "--output-format",
    "json",
    "--model",
    model,
    // The agent reasons over the dossier it is given; it must not touch the filesystem
    // or the network, so every tool is denied.
    "--disallowed-tools",
    "Bash,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,Task,NotebookEdit",
  ];

  const {stdout, code} = await run("claude", args);
  if (code !== 0) throw new InferenceFailed(`claude CLI exited ${code}: ${stdout.slice(0, 400)}`);

  let envelope: {result?: string; is_error?: boolean};
  try {
    envelope = JSON.parse(stdout);
  } catch {
    throw new InferenceFailed(`claude CLI returned non-JSON envelope: ${stdout.slice(0, 400)}`);
  }
  if (envelope.is_error || typeof envelope.result !== "string") {
    throw new InferenceFailed(`claude CLI reported an error: ${stdout.slice(0, 400)}`);
  }

  void maxTokens; // the CLI caps output itself; kept for signature parity
  return {
    valuation: parseValuation(envelope.result),
    transport: "claude-cli",
    model,
    rawResponse: envelope.result,
  };
}

function run(cmd: string, args: string[]): Promise<{stdout: string; code: number}> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {stdio: ["ignore", "pipe", "pipe"]});
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => reject(new InferenceUnavailable(`cannot run ${cmd}: ${e.message}`)));
    child.on("close", (code) => resolve({stdout: stdout || stderr, code: code ?? -1}));
  });
}

// -----------------------------------------------------------------------------
// Validation
// -----------------------------------------------------------------------------

/**
 * Parses and validates the model's answer. Every failure mode throws; nothing is
 * coerced or defaulted, because a coerced valuation is a fabricated valuation.
 */
export function parseValuation(text: string): Valuation {
  const json = extractJsonObject(text);
  if (!json) {
    // Distinguish "the model answered in prose" from "the model was cut off", because the
    // fixes are different and the raw text alone does not make it obvious. A truncated
    // answer opens a JSON object and never closes it, which is exactly what an exhausted
    // output budget looks like.
    const looksTruncated = text.trimStart().startsWith("{") && !text.trimEnd().endsWith("}");
    throw new InferenceFailed(
      looksTruncated
        ? `model output was cut off mid-JSON — the ${DEFAULT_MAX_TOKENS}-token output budget ` +
          `was not enough for this answer. Raise maxTokens. Output began: ${text.slice(0, 200)}`
        : `no JSON object in model output: ${text.slice(0, 300)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new InferenceFailed(`model output was not valid JSON: ${(e as Error).message}`);
  }

  const v = parsed as Partial<Valuation>;
  if (typeof v.valuationUsd !== "number" || !Number.isFinite(v.valuationUsd) || v.valuationUsd <= 0) {
    throw new InferenceFailed(`model returned an unusable valuation: ${JSON.stringify(v.valuationUsd)}`);
  }
  if (v.confidence !== "low" && v.confidence !== "medium" && v.confidence !== "high") {
    throw new InferenceFailed(`model returned an invalid confidence: ${JSON.stringify(v.confidence)}`);
  }
  if (!Array.isArray(v.keyAssumptions) || typeof v.reasoning !== "string" || v.reasoning.length === 0) {
    throw new InferenceFailed("model output is missing its assumptions or reasoning");
  }

  return {
    valuationUsd: v.valuationUsd,
    confidence: v.confidence,
    keyAssumptions: v.keyAssumptions.map(String),
    reasoning: v.reasoning,
  };
}

/** Pulls the first balanced JSON object out of a response, tolerating markdown fences. */
function extractJsonObject(text: string): string | null {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') inString = !inString;
    if (inString) continue;
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return cleaned.slice(start, i + 1);
  }
  return null;
}
