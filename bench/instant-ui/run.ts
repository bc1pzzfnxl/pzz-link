#!/usr/bin/env bun
/**
 * Locked proof for wish/instant-ui.
 *
 * Measurement notes (from Phase 1, so the next agent does not rediscover them):
 * - Synthetic fixture: 2,000 bookmarks / 48 tags. Server render is 8-11 ms, but
 *   a full browser document navigation costs ~126 ms even on loopback and
 *   ~275 ms with 150 ms RTT. Server-only timings understate interaction latency.
 * - Reading full HTML bodies vs headers changed timings by <10%; the dominant
 *   cost is document navigation, not SQLite.
 * - Baseline search has no live updates while typing; it is measured as 0 live
 *   hits and as Enter-to-results. The final implementation must hit every prefix.
 * - The index is ~680 KB raw / ~32 KB gzip on this synthetic text; real text may
 *   compress less. Time-to-ready is reported as `ready_ms` so loading an index
 *   cannot be hidden from the measurement.
 *
 * Usage:
 *   bun bench/instant-ui/run.ts            # benchmark + equivalence (locked proof)
 *   bun bench/instant-ui/run.ts --capture  # regenerate baseline.sha256 (only before lock)
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { AppConfig } from "../../src/config.ts";
import { createWebApp } from "../../src/web/app.tsx";
import { createFixture } from "./fixture.ts";

const HERE = import.meta.dir;
const ROOT = resolve(HERE, "../..");
const BASELINE_FILE = join(HERE, "baseline.sha256");
const RTT_MS = 150;
const LIVE_TIMEOUT_MS = 300;
const READY_TIMEOUT_MS = 700;
const RUNS = 5;
const QUERY = "sqlite";
const FIXED = JSON.parse(readFileSync(join(HERE, "cases.json"), "utf8")) as {
  queries: string[];
  categories: string[];
};
const HELDOUT = JSON.parse(readFileSync(join(HERE, "heldout.json"), "utf8")) as {
  queries: string[];
  categories: string[];
};

type ViewKind = "home" | "untagged" | "search" | "category";

type View = {
  name: string;
  kind: ViewKind;
  value: string;
  fullUrl: string;
  heading: string;
  meta: string;
  ids: number[];
  next: string | null;
  activeHref: string;
};

function encodeTagPath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function decodeEntities(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'");
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]*>/g, "")).trim();
}

function extractIds(html: string): number[] {
  return [...html.matchAll(/class="item-title" href="\/bookmark\/(\d+)\?from=/g)].map((match) =>
    Number(match[1]),
  );
}

function canonicalView(view: Omit<View, "fullUrl" | "name" | "kind" | "value">): string {
  return JSON.stringify({
    heading: view.heading,
    meta: view.meta,
    ids: view.ids,
    next: view.next,
    activeHref: view.activeHref,
  });
}

function hashView(view: View): string {
  return createHash("sha256").update(canonicalView(view)).digest("hex");
}

function viewName(kind: Exclude<ViewKind, "home" | "untagged">, value: string): string {
  return `${kind}:${value}`;
}

function caseList(): { name: string; kind: ViewKind; value: string }[] {
  const cases: { name: string; kind: ViewKind; value: string }[] = [
    { name: "home", kind: "home", value: "/" },
    { name: "untagged", kind: "untagged", value: "/?untagged=1" },
    { name: "search:" + QUERY, kind: "search", value: QUERY },
  ];
  const queries = new Set([...FIXED.queries, ...HELDOUT.queries, QUERY]);
  for (let length = 1; length <= QUERY.length; length++) queries.add(QUERY.slice(0, length));
  for (const query of queries) {
    cases.push({ name: viewName("search", query), kind: "search", value: query });
  }
  const categories = new Set([...FIXED.categories, ...HELDOUT.categories, "Design"]);
  for (const category of categories) {
    cases.push({ name: viewName("category", category), kind: "category", value: category });
  }
  const seen = new Set<string>();
  return cases.filter((entry) => (seen.has(entry.name) ? false : (seen.add(entry.name), true)));
}

function fullUrlFor(kind: ViewKind, value: string): string {
  if (kind === "home") return "/";
  if (kind === "untagged") return "/?untagged=1";
  if (kind === "search") return `/search?q=${encodeURIComponent(value)}`;
  return `/tag/${encodeTagPath(value)}`;
}

async function fetchView(base: string, kind: ViewKind, value: string): Promise<View> {
  const fullUrl = fullUrlFor(kind, value);
  const name =
    kind === "home" || kind === "untagged" ? kind : viewName(kind as "search" | "category", value);
  const partialUrl = `${fullUrl}${fullUrl.includes("?") ? "&" : "?"}partial=1`;
  const [fullResponse, partialResponse] = await Promise.all([
    fetch(`${base}${fullUrl}`),
    fetch(`${base}${partialUrl}`),
  ]);
  if (!fullResponse.ok) throw new Error(`SSR ${fullUrl} returned ${fullResponse.status}`);
  if (!partialResponse.ok) throw new Error(`SSR ${partialUrl} returned ${partialResponse.status}`);
  const fullHtml = await fullResponse.text();
  const partial = (await partialResponse.json()) as { html?: unknown; next?: unknown };
  if (typeof partial.html !== "string") throw new Error(`SSR ${partialUrl} has no html`);
  const headingMatch = fullHtml.match(/<h1 class="page-title">([\s\S]*?)<\/h1>/);
  const metaMatch = fullHtml.match(/<p class="page-meta">([\s\S]*?)<\/p>/);
  const activeMatch = fullHtml.match(/<a class="[^"]*is-active"[^>]*href="([^"]+)"/);
  if (!headingMatch || !metaMatch) throw new Error(`SSR ${fullUrl} is missing its header`);
  const ids = extractIds(partial.html);
  const fullIds = extractIds(fullHtml);
  if (JSON.stringify(ids) !== JSON.stringify(fullIds)) {
    throw new Error(`SSR ${fullUrl} partial list does not match its full page`);
  }
  const next = typeof partial.next === "string" ? partial.next : null;
  return {
    name,
    kind,
    value,
    fullUrl,
    heading: stripTags(headingMatch[1] as string),
    meta: stripTags(metaMatch[1] as string),
    ids,
    next,
    activeHref: activeMatch ? decodeEntities(activeMatch[1] as string) : "",
  };
}

async function fetchAllViews(base: string): Promise<Map<string, View>> {
  const views = new Map<string, View>();
  for (const entry of caseList()) {
    views.set(entry.name, await fetchView(base, entry.kind, entry.value));
  }
  return views;
}

function digestMap(views: Map<string, View>): Map<string, string> {
  const result = new Map<string, string>();
  for (const [name, view] of [...views.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    result.set(name, hashView(view));
  }
  return result;
}

function parseBaseline(text: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [name, hash] = trimmed.split("\t");
    if (name && hash) result.set(name, hash);
  }
  return result;
}

function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
    : (sorted[middle] as number);
}

function findChromium(): string {
  const fromEnv = process.env.PZZ_LINK_CHROMIUM;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const candidates: string[] = [];
  try {
    candidates.push(chromium.executablePath());
  } catch {
    // No bundled browser path; fall through to the cache scan.
  }
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(cache)) {
    const dirs = readdirSync(cache)
      .filter((entry) => entry.startsWith("chromium"))
      .sort()
      .reverse();
    for (const dir of dirs) {
      candidates.push(
        join(cache, dir, "chrome-headless-shell-linux64", "chrome-headless-shell"),
        join(cache, dir, "chrome-linux64", "chrome"),
        join(cache, dir, "chrome-linux", "chrome"),
      );
    }
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error("No Chromium executable found; set PZZ_LINK_CHROMIUM.");
}

function startProofServer(dbPath: string, dir: string) {
  const reader = new Database(dbPath, { readonly: true });
  reader.exec("PRAGMA busy_timeout = 5000;");
  reader.exec("PRAGMA query_only = ON;");
  const config: AppConfig = {
    dbPath,
    imageDir: join(dir, "images"),
    publicDir: join(ROOT, "public"),
    uiHost: "127.0.0.1",
    uiPort: 0,
    mcpEnabled: false,
    mcpHost: "127.0.0.1",
    mcpPort: 0,
    mcpToken: "",
    mcpPublicEnabled: false,
    mcpPublicHost: "127.0.0.1",
    mcpPublicPort: 8091,
    writeEnabled: false,
    allowLocalPaths: false,
    timeoutMs: 2000,
    maxImageBytes: 2 * 1024 * 1024,
    maxPageBytes: 2 * 1024 * 1024,
    siteName: "PZZ Link",
    siteUrl: "http://localhost:8080",
    version: "1.0.0-proof",
  };
  const app = createWebApp({ db: reader, config });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
    idleTimeout: 60,
  });
  return {
    base: `http://127.0.0.1:${server.port}`,
    stop: () => {
      server.stop(true);
      reader.close();
    },
  };
}

async function installBenchHooks(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const KEY_PENDING = "pzz:bench:pending";
    const KEY_INPUT = "pzz:bench:inputAt";
    const KEY_RESULT = "pzz:bench:resultAt";
    const sameIds = (left: number[], right: number[]): boolean =>
      left.length === right.length && left.every((value, index) => value === right[index]);
    const check = (): void => {
      const pendingRaw = sessionStorage.getItem(KEY_PENDING);
      const inputRaw = sessionStorage.getItem(KEY_INPUT);
      if (pendingRaw && inputRaw && !sessionStorage.getItem(KEY_RESULT)) {
        try {
          const pending = JSON.parse(pendingRaw) as {
            heading: string;
            meta: string;
            ids: number[];
            activeHref?: string;
          };
          const ids = Array.from(document.querySelectorAll(".item-title")).map((node) => {
            const match = (node.getAttribute("href") ?? "").match(/\/bookmark\/(\d+)/);
            return Number(match?.[1] ?? -1);
          });
          const heading = document.querySelector(".page-title")?.textContent ?? "";
          const meta = document.querySelector(".page-meta")?.textContent ?? "";
          const active = document.querySelector("aside a.is-active")?.getAttribute("href") ?? "";
          const activeOk =
            pending.activeHref === undefined || active === pending.activeHref;
          if (
            heading === pending.heading &&
            meta === pending.meta &&
            activeOk &&
            sameIds(ids, pending.ids)
          ) {
            const elapsed = Math.round(
              performance.timeOrigin + performance.now() - Number(inputRaw),
            );
            sessionStorage.setItem(KEY_RESULT, String(elapsed));
            sessionStorage.removeItem(KEY_PENDING);
          }
        } catch {
          // Ignore a partially written pending record; the next frame retries.
        }
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
    document.addEventListener(
      "input",
      (event) => {
        const target = event.target as HTMLInputElement | null;
        if (
          target?.id === "q" &&
          sessionStorage.getItem(KEY_PENDING) &&
          !sessionStorage.getItem(KEY_RESULT)
        ) {
          sessionStorage.setItem(KEY_INPUT, String(performance.timeOrigin + performance.now()));
        }
      },
      true,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        const target = event.target as HTMLInputElement | null;
        if (
          event.key === "Enter" &&
          target?.id === "q" &&
          sessionStorage.getItem(KEY_PENDING) &&
          !sessionStorage.getItem(KEY_RESULT)
        ) {
          sessionStorage.setItem(KEY_INPUT, String(performance.timeOrigin + performance.now()));
        }
      },
      true,
    );
  });
}

async function applyRtt(context: BrowserContext, page: Page, latencyMs: number): Promise<void> {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: latencyMs,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
}

async function waitForReady(page: Page): Promise<boolean> {
  try {
    await page.waitForFunction(
      () => document.documentElement.hasAttribute("data-pzz-ready"),
      null,
      { polling: "raf", timeout: READY_TIMEOUT_MS },
    );
    return true;
  } catch {
    return false;
  }
}

async function gotoReady(page: Page, url: string): Promise<boolean> {
  await page.goto(url, { waitUntil: "load" });
  return waitForReady(page);
}

async function setPending(page: Page, view: View): Promise<void> {
  await page.evaluate((value) => {
    sessionStorage.setItem(
      "pzz:bench:pending",
      JSON.stringify({
        heading: value.heading,
        meta: value.meta,
        ids: value.ids,
        activeHref: value.activeHref,
      }),
    );
    sessionStorage.removeItem("pzz:bench:inputAt");
    sessionStorage.removeItem("pzz:bench:resultAt");
  }, view);
}

async function waitForResult(page: Page, timeoutMs: number): Promise<number | null> {
  try {
    const handle = await page.waitForFunction(
      () => {
        const raw = sessionStorage.getItem("pzz:bench:resultAt");
        return raw ? Number(raw) : false;
      },
      null,
      { polling: "raf", timeout: timeoutMs },
    );
    return (await handle.jsonValue()) as number;
  } catch {
    return null;
  }
}

async function measureCategoryClick(page: Page, target: View): Promise<number> {
  await setPending(page, target);
  await page.evaluate((href) => {
    const link = document.querySelector(`aside a.tag-link[href="${href}"]`);
    if (!link) throw new Error(`Missing category link ${href}`);
    link.addEventListener(
      "click",
      () => {
        sessionStorage.setItem(
          "pzz:bench:inputAt",
          String(performance.timeOrigin + performance.now()),
        );
      },
      { capture: true, once: true },
    );
  }, target.fullUrl);
  await page.click(`aside a.tag-link[href="${target.fullUrl}"]`);
  const elapsed = await waitForResult(page, 6000);
  if (elapsed === null) throw new Error(`Category click did not reach ${target.fullUrl}`);
  return elapsed;
}

type SearchRun = { ms: number; hits: number; total: number; submitted: boolean };

async function measureSearchRun(
  page: Page,
  prefixes: { char: string; view: View }[],
  finalView: View,
): Promise<SearchRun> {
  await page.locator("#q").focus();
  const latencies: number[] = [];
  let hits = 0;
  for (const { char, view } of prefixes) {
    await setPending(page, view);
    await page.keyboard.type(char);
    const elapsed = await waitForResult(page, LIVE_TIMEOUT_MS);
    if (elapsed === null) {
      await page.evaluate(() => sessionStorage.removeItem("pzz:bench:pending"));
    } else {
      hits += 1;
      latencies.push(elapsed);
    }
  }
  if (hits === prefixes.length) {
    return { ms: median(latencies), hits, total: prefixes.length, submitted: false };
  }
  await setPending(page, finalView);
  await page.keyboard.press("Enter");
  const submitted = await waitForResult(page, 8000);
  if (submitted === null) throw new Error("Search submit did not reach the expected results");
  return { ms: submitted, hits, total: prefixes.length, submitted: true };
}

async function checkNoJsFallback(
  browser: Browser,
  base: string,
  views: Map<string, View>,
): Promise<boolean> {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  let ok = true;
  const names = [
    "category:Design",
    "category:Dev/Databases",
    `search:${QUERY}`,
    "search:http",
    "home",
    "untagged",
  ];
  for (const name of names) {
    const expected = views.get(name);
    if (!expected) continue;
    await page.goto(`${base}${expected.fullUrl}`, { waitUntil: "load" });
    const actual = await page.evaluate(() => ({
      heading: document.querySelector(".page-title")?.textContent ?? "",
      meta: document.querySelector(".page-meta")?.textContent ?? "",
      ids: Array.from(document.querySelectorAll(".item-title")).map((node) => {
        const match = (node.getAttribute("href") ?? "").match(/\/bookmark\/(\d+)/);
        return Number(match?.[1] ?? -1);
      }),
      active: document.querySelector("aside a.is-active")?.getAttribute("href") ?? "",
    }));
    const same =
      actual.heading === expected.heading &&
      actual.meta === expected.meta &&
      actual.active === expected.activeHref &&
      JSON.stringify(actual.ids) === JSON.stringify(expected.ids);
    if (!same) {
      ok = false;
      console.error(`no-JS fallback mismatch: ${name}`);
    }
  }
  await context.close();
  return ok;
}

async function checkBrowserResults(
  base: string,
  views: Map<string, View>,
): Promise<{
  ok: boolean;
  categoryMs: number[];
  searchMs: number[];
  searchHits: number;
  searchTotal: number;
  readyMs: number;
}> {
  const browserInstance = await chromium.launch({
    headless: true,
    executablePath: findChromium(),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    let ok = true;
    const design = views.get("category:Design");
    const home = views.get("home");
    if (!design || !home) throw new Error("Missing Design or home view");
    const prefixes = [...QUERY].map((char, index) => ({
      char,
      view: views.get(`search:${QUERY.slice(0, index + 1)}`) as View,
    }));
    const finalView = views.get(`search:${QUERY}`) as View;

    // Browser context with 150 ms RTT for all interaction timings.
    const context = await browserInstance.newContext({ viewport: { width: 1280, height: 900 } });
    await installBenchHooks(context);
    const page = await context.newPage();
    await applyRtt(context, page, RTT_MS);
    await gotoReady(page, `${base}/`);

    // Warmup run: one category click and one search run.
    await measureCategoryClick(page, design);
    await gotoReady(page, `${base}/search`);
    await measureSearchRun(page, prefixes, finalView);

    const categoryMs: number[] = [];
    for (let run = 0; run < RUNS; run++) {
      await gotoReady(page, `${base}/`);
      categoryMs.push(await measureCategoryClick(page, design));
    }
    if (new URL(page.url()).pathname !== design.fullUrl) {
      ok = false;
      console.error(`category URL mismatch: ${page.url()}`);
    }

    // Back/forward equivalence: going back from Design must restore the home view.
    await setPending(page, home);
    await page.evaluate(() => {
      sessionStorage.setItem(
        "pzz:bench:inputAt",
        String(performance.timeOrigin + performance.now()),
      );
      sessionStorage.removeItem("pzz:bench:resultAt");
    });
    await page.goBack({ waitUntil: "load" });
    const backMs = await waitForResult(page, 6000);
    if (backMs === null || new URL(page.url()).pathname !== "/") {
      ok = false;
      console.error("history back did not restore the home view");
    }

    const searchMs: number[] = [];
    let searchHits = 0;
    let searchTotal = 0;
    const searchViews = new Map<string, View>();
    for (let index = 0; index < [...QUERY].length; index++) {
      searchViews.set(QUERY.slice(0, index + 1), prefixes[index]?.view as View);
    }
    for (let run = 0; run < RUNS; run++) {
      await gotoReady(page, `${base}/search`);
      const result = await measureSearchRun(
        page,
        [...QUERY].map((char, index) => ({
          char,
          view: searchViews.get(QUERY.slice(0, index + 1)) as View,
        })),
        finalView,
      );
      searchMs.push(result.ms);
      searchHits += result.hits;
      searchTotal += result.total;
    }
    if ((await page.inputValue("#q")) !== QUERY) {
      ok = false;
      console.error("search input does not contain the typed query");
    }
    const searchUrl = new URL(page.url());
    if (searchUrl.pathname !== "/search" || searchUrl.searchParams.get("q") !== QUERY) {
      ok = false;
      console.error(`search URL mismatch: ${page.url()}`);
    }
    await context.close();

    // Fresh context for a first-visit ready time sample.
    const fresh = await browserInstance.newContext({ viewport: { width: 1280, height: 900 } });
    await installBenchHooks(fresh);
    const freshPage = await fresh.newPage();
    await applyRtt(fresh, freshPage, RTT_MS);
    const freshStart = performance.now();
    await freshPage.goto(`${base}/`, { waitUntil: "load" });
    const marked = await waitForReady(freshPage);
    const freshTiming = await freshPage.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      return {
        load: Math.round(nav?.loadEventEnd ?? performance.now()),
        now: Math.round(performance.now()),
      };
    });
    await fresh.close();
    const readyMs = marked ? Math.max(freshTiming.load, Math.round(performance.now() - freshStart)) : freshTiming.load;

    const noJsOk = await checkNoJsFallback(browserInstance, base, views);
    if (!noJsOk) ok = false;

    return {
      ok,
      categoryMs,
      searchMs,
      searchHits,
      searchTotal,
      readyMs,
    };
  } finally {
    await browserInstance.close();
  }
}

async function main(): Promise<void> {
  const capture = process.argv.includes("--capture");
  const fixture = createFixture();
  const server = startProofServer(fixture.dbPath, fixture.dir);
  try {
    const views = await fetchAllViews(server.base);
    if (capture) {
      const lines: string[] = [];
      for (const [name, hash] of digestMap(views)) lines.push(`${name}\t${hash}`);
      writeFileSync(BASELINE_FILE, `${lines.join("\n")}\n`);
      console.log(`captured=${views.size} baseline=${BASELINE_FILE}`);
      return;
    }
    if (!existsSync(BASELINE_FILE)) throw new Error(`Missing ${BASELINE_FILE}`);
    const baseline = parseBaseline(readFileSync(BASELINE_FILE, "utf8"));
    const current = digestMap(views);
    let baselineOk = baseline.size === current.size;
    for (const [name, hash] of current) {
      if (baseline.get(name) !== hash) {
        baselineOk = false;
        console.error(`SSR baseline mismatch: ${name}`);
      }
    }
    for (const name of baseline.keys()) {
      if (!current.has(name)) {
        baselineOk = false;
        console.error(`SSR baseline case missing: ${name}`);
      }
    }

    const browserResult = await checkBrowserResults(server.base, views);
    const equivalence = baselineOk && browserResult.ok;
    const metric = median([...browserResult.categoryMs, ...browserResult.searchMs]);
    const categoryMedian = median(browserResult.categoryMs);
    const searchMedian = median(browserResult.searchMs);
    console.log(
      [
        `metric=${metric}ms`,
        `category_ms=${categoryMedian}`,
        `search_ms=${searchMedian}`,
        `live_prefixes=${browserResult.searchHits}/${browserResult.searchTotal}`,
        `ready_ms=${browserResult.readyMs}`,
        `equivalence=${equivalence ? "PASS" : "FAIL"}`,
      ].join(" "),
    );
    if (!equivalence) process.exit(1);
  } finally {
    server.stop();
    fixture.cleanup();
  }
}

await main();
