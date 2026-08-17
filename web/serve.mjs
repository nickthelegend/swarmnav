#!/usr/bin/env node
/**
 * Serves the built dashboard.
 *
 * A dependency-free static server rather than a package, because the whole job is: hand back
 * files from `dist`, and hand back `index.html` for anything that is not a file so the
 * deep links (`?asset=`, `?round=`, `?agent=`, `?provenance=`) survive a cold load on a
 * hosted instance. Anything larger would be more surface than the task deserves.
 */
import {createServer} from "node:http";
import {readFile, stat} from "node:fs/promises";
import {join, extname, normalize} from "node:path";
import {dirname} from "node:path";
import {fileURLToPath} from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "dist");
const port = Number(process.env.PORT ?? 4173);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
    // Normalise before joining: `..` in a request path must not escape `dist`.
    const safe = normalize(path).replace(/^(\.\.[/\\])+/, "");
    let file = join(root, safe);

    const found = await stat(file).then((s) => s.isFile()).catch(() => false);
    if (!found) file = join(root, "index.html");

    const body = await readFile(file);
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    // Hashed asset filenames are safe to cache hard; index.html must not be, or a deploy
    // leaves people on the previous build until they force-reload.
    const cache = file.endsWith("index.html")
      ? "no-cache"
      : "public, max-age=31536000, immutable";
    res.writeHead(200, {"content-type": type, "cache-control": cache});
    res.end(body);
  } catch (err) {
    res.writeHead(500, {"content-type": "text/plain"});
    res.end(`500 ${err instanceof Error ? err.message : String(err)}`);
  }
}).listen(port, () => {
  console.log(`SwarmNAV dashboard on :${port}`);
  console.log(`  API: ${process.env.VITE_API_URL ?? "(baked in at build time)"}`);
});
