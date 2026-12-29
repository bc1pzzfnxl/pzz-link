#!/usr/bin/env node
/**
 * Local real-D1 verification with Wrangler (no Cloudflare account, no deploy).
 *
 * 1. Applies migrations to two local D1 databases (pzz-link-local, probe).
 * 2. Imports the generated seed SQL into pzz-link-local.
 * 3. Starts `wrangler dev --local` and calls:
 *      /verify      -> full collection snapshot digest from the real D1 binding
 *      /batch-check -> batch rollback, MAX(id) linking, 100-param and LIKE limits
 * 4. Compares counts/digest with the seed manifest.
 *
 * Requirements: Wrangler 4 (`WRANGLER_BIN` or `wrangler` on PATH) and Bun
 * (`BUN_BIN` or `bun` on PATH) when generating the seed from --source.
 *
 * Usage:
 *   WRANGLER_BIN=/path/to/wrangler BUN_BIN=/path/to/bun \
 *     node cloudflare/d1/scripts/verify-local-d1.mjs \
 *     --source /path/to/pzz-link.db --port 8798
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER = process.env.WRANGLER_BIN || "wrangler";
const BUN = process.env.BUN_BIN || "bun";
const CONFIG = join(ROOT, "wrangler.local.toml");
const ARTIFACTS = join(ROOT, ".artifacts", "local-d1");
const STATE = join(ARTIFACTS, "state");

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const port = Number(arg("--port", "8798"));
const source = arg("--source", process.env.PZZ_LINK_SOURCE_DB || "");
const seedPath = resolve(arg("--seed", join(ARTIFACTS, "seed.sql")));
const manifestPath = resolve(arg("--manifest", `${seedPath}.manifest.json`));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status})\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    );
  }
  return result.stdout ?? "";
}

function wrangler(args) {
  return run(WRANGLER, args);
}

async function waitFor(url, timeoutMs = 60_000) {
  const started = Date.now();
  let lastError = "";
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError}`);
}

async function main() {
  rmSync(STATE, { recursive: true, force: true });
  mkdirSync(ARTIFACTS, { recursive: true });

  if (source) {
    run(BUN, [
      join(ROOT, "scripts", "export-import-sql.ts"),
      "--source",
      source,
      "--out",
      seedPath,
      "--manifest",
      manifestPath,
    ]);
  }
  if (!existsSync(seedPath) || !existsSync(manifestPath)) {
    throw new Error(`Missing seed/manifest: ${seedPath} / ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  const common = ["--local", "--config", CONFIG, "--persist-to", STATE];
  wrangler(["d1", "migrations", "apply", "pzz-link-local", ...common, "--force"]);
  wrangler(["d1", "migrations", "apply", "pzz-link-probe-local", ...common, "--force"]);
  wrangler([
    "d1",
    "execute",
    "pzz-link-local",
    ...common,
    "--file",
    seedPath,
    "--yes",
  ]);

  const child = spawn(
    WRANGLER,
    [
      "dev",
      "--local",
      "--config",
      CONFIG,
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--persist-to",
      STATE,
    ],
    {
      cwd: ROOT,
      env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  let logs = "";
  child.stdout.on("data", (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    logs += chunk.toString();
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    await waitFor(`${base}/verify`);
    const verify = await (await fetch(`${base}/verify`)).json();
    const batch = await (await fetch(`${base}/batch-check`)).json();

    const checks = {
      counts_match_manifest:
        verify.counts?.items === manifest.counts.items &&
        verify.counts?.tags === manifest.counts.tags &&
        verify.counts?.links === manifest.counts.links,
      digest_matches_manifest: verify.canonical_sha256 === manifest.canonical_sha256,
      batch_insert_links: batch.insert?.links === 1 && batch.insert?.itemId > 0,
      batch_rollback: batch.rollback?.remaining === 0 && /FOREIGN KEY/i.test(batch.rollback?.error ?? ""),
      params_101_rejected: /too many SQL variables/i.test(batch.params101 ?? ""),
      like_60_rejected: /LIKE or GLOB pattern too complex/i.test(batch.like60 ?? ""),
      json_each_150_ok: batch.jsonEach150 === true,
    };
    const ok = Object.values(checks).every(Boolean);
    console.log(
      JSON.stringify(
        {
          ok,
          counts: verify.counts,
          manifest_counts: manifest.counts,
          canonical_sha256: verify.canonical_sha256,
          manifest_sha256: manifest.canonical_sha256,
          checks,
          batch,
        },
        null,
        2,
      ),
    );
    if (!ok) {
      console.error("--- wrangler dev logs ---\n" + logs.slice(-4000));
      process.exitCode = 1;
    }
  } finally {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
}

main().catch((error) => {
  console.error(`verify-local-d1: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
