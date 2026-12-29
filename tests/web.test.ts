import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { imageCacheHash } from "../src/domain/images.ts";
import { insertItem } from "../src/domain/items.ts";
import { createWebApp } from "../src/web/app.tsx";
import { createFixture, type Fixture, openReader } from "./helpers.ts";

async function withWeb(
  fn: (context: { app: ReturnType<typeof createWebApp>; fixture: Fixture }) => Promise<void> | void,
  overrides: Parameters<typeof createFixture>[0] = {},
): Promise<void> {
  const fixture = createFixture(overrides);
  const reader = openReader(fixture.dbPath);
  const app = createWebApp({ db: reader, config: fixture.config });
  try {
    await fn({ app, fixture });
  } finally {
    reader.close();
    fixture.cleanup();
  }
}

function countClass(html: string, className: string): number {
  return html.match(new RegExp(`class="${className}"`, "g"))?.length ?? 0;
}

describe("web viewer pages", () => {
  test("home renders the always-on sidebar tree, compact rows and no inline script", async () => {
    await withWeb(async ({ app }) => {
      const response = await app.request("/");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("content-security-policy")).toContain("script-src 'self'");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      const html = await response.text();
      expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
      expect(html).toContain('<html lang="en">');
      expect(html).toContain("<title>All bookmarks · pzz-link</title>");
      expect(html).toContain(
        '<meta name="description" content="A public, read-only IT watch of apps, tools and resources, sorted and chosen by hand."/>',
      );
      expect(html).toContain('<meta name="robots" content="index, follow"/>');
      expect(html).toContain('<link rel="canonical" href="http://localhost:8080/"/>');
      expect(html).toContain('<meta property="og:site_name" content="pzz-link"/>');
      expect(html).toContain('<meta property="og:type" content="website"/>');
      expect(html).toContain('<meta property="og:title" content="All bookmarks · pzz-link"/>');
      expect(html).toContain('<meta property="og:url" content="http://localhost:8080/"/>');
      expect(html).toContain(
        '<meta property="og:image" content="http://localhost:8080/og-default.png"/>',
      );
      expect(html).toContain('<meta property="og:image:width" content="1200"/>');
      expect(html).toContain('<meta property="og:image:height" content="630"/>');
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image"/>');
      expect(html).toContain('<link rel="sitemap" type="application/xml" href="/sitemap.xml"/>');
      expect(html).toContain(
        '<link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt"/>',
      );
      expect(html).not.toContain('rel="alternate" type="application/rss+xml"');
      expect(html).toContain('id="sidebar"');
      expect(html).toContain('href="/tag/Dev"');
      expect(html).toContain('href="/tag/Dev/Tooling/DB"');
      expect(html).toContain('href="/tag/AI/Agents"');
      expect(html).toContain('href="/tag/Dev/Tooling/Local%20Dev"');
      expect(html).toContain("Pinned");
      expect(html).toContain("Categories");
      expect(html).toContain('href="/tags.css"');
      expect(html).toContain('class="tag-dot" data-tag-id="1"');
      expect(html).toContain('class="tag-dot" data-tag-id="2"');
      expect(html).toContain('class="tag-dot" data-tag-id="5"');
      expect(html).not.toContain("tag-color-");
      expect(html).toContain("Untagged");
      expect(html).toContain("Read only");
      expect(countClass(html, "item")).toBe(5);
      expect(countClass(html, "item-thumb")).toBe(2);
      expect(html).toContain('src="/img/101?v=2026-01-02%2010%3A00%3A00"');
      expect(html).toContain('src="/img/103?v=2026-01-04%2010%3A00%3A00"');
      expect(html).not.toContain("/img/102");
      expect(html).toContain('class="item-thumb-fallback"');
      expect(html).toContain('href="/bookmark/105?from=%2F"');
      expect(html).toContain("All bookmarks");
      expect(html).toContain("bookmarks");
      expect(html).toContain('href="/fonts/Geist-Variable.woff2"');
      expect(html).toContain('href="/fonts/GeistSerifVF.woff2"');
      expect(html).not.toContain("Departure");
      // Sidebar counts are distinct bookmarks per tag subtree.
      expect(html).toMatch(/href="\/tag\/Dev"[\s\S]*?<span class="count">2<\/span>/);
      expect(html).toMatch(/href="\/tag\/Dev\/Tooling\/DB"[\s\S]*?<span class="count">2<\/span>/);
      // Scripts are external only (CSP friendly: no inline JS, no inline handlers).
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
      expect(scripts.length).toBe(2);
      expect(scripts.every((match) => match[1]?.includes("src=") && match[2] === "")).toBe(true);
      expect(html).not.toContain("onerror=");
      expect(html).not.toContain("onclick=");
      expect(html).not.toContain('role="search"');
    });
  });

  test("home filters untagged bookmarks", async () => {
    await withWeb(async ({ app }) => {
      const response = await app.request("/?untagged=1");
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(countClass(html, "item")).toBe(1);
      expect(html).toContain("Untagged item");
      expect(html).toContain("1 bookmark");
      expect(html).toContain('<meta name="robots" content="noindex, follow"/>');
      expect(html).toContain('<link rel="canonical" href="http://localhost:8080/?untagged=1"/>');
      expect(html).toMatch(
        /href="\/\?untagged=1"[^>]*aria-current="page"|href="\/\?untagged=1"[\s\S]*?is-active/,
      );
    });
  });

  test("tag pages filter by subtree, decode paths and return 404 for unknown tags", async () => {
    await withWeb(async ({ app }) => {
      const dbTag = await app.request("/tag/Dev/Tooling/DB");
      expect(dbTag.status).toBe(200);
      const dbHtml = await dbTag.text();
      expect(dbHtml).toContain("Dev / Tooling / DB");
      expect(dbHtml).toContain("Databases");
      expect(countClass(dbHtml, "item")).toBe(2);
      expect(countClass(dbHtml, "item-thumb")).toBe(1);
      expect(dbHtml).toContain('src="/img/101?v=2026-01-02%2010%3A00%3A00"');
      expect(dbHtml).toContain("TypeScript SQL");
      expect(dbHtml).toContain("AI Agents guide");
      expect(dbHtml).toContain('<details data-tag-id="1" open="">');
      expect(dbHtml).toContain('<details data-tag-id="2" open="">');

      const parent = await app.request("/tag/Dev");
      expect(parent.status).toBe(200);
      const parentHtml = await parent.text();
      expect(countClass(parentHtml, "item")).toBe(2);
      expect(parentHtml).toContain("Development topics");

      const spaced = await app.request("/tag/Dev/Tooling/Local%20Dev");
      expect(spaced.status).toBe(200);
      expect(countClass(await spaced.text(), "item")).toBe(1);

      const missing = await app.request("/tag/Nope/Nothing");
      expect(missing.status).toBe(404);
      const missingHtml = await missing.text();
      expect(missingHtml).toContain("Not found");
      expect(missingHtml).toContain("This bookmark or category does not exist.");

      const ambiguousBare = await app.request("/tag/DB");
      expect(ambiguousBare.status).toBe(200);
      expect(countClass(await ambiguousBare.text(), "item")).toBe(1);

      const partial = await app.request("/tag/Dev?partial=1");
      expect(partial.headers.get("content-type")).toContain("application/json");
      const partialPayload = (await partial.json()) as { html: string; next: string | null };
      expect(partialPayload.next).toBeNull();
      expect(countClass(partialPayload.html, "item")).toBe(2);
    });
  });

  test("search ranks matches and handles empty or missing results", async () => {
    await withWeb(async ({ app }) => {
      const agents = await app.request("/search?q=agents");
      expect(agents.status).toBe(200);
      const agentsHtml = await agents.text();
      expect(agentsHtml).toContain("<title>Search · pzz-link</title>");
      expect(agentsHtml).toContain('<meta name="robots" content="noindex, follow"/>');
      expect(agentsHtml).toContain('<link rel="canonical" href="http://localhost:8080/search"/>');
      expect(agentsHtml).toContain("AI Agents guide");
      expect(countClass(agentsHtml, "item")).toBe(1);
      expect(agentsHtml).toContain("1 result for “agents”");

      const pixel = await app.request("/search?q=pixel");
      const pixelHtml = await pixel.text();
      expect(countClass(pixelHtml, "item")).toBe(1);
      expect(pixelHtml).toContain("Design Font");

      const empty = await app.request("/search?q=");
      expect(await empty.text()).toContain("No search yet.");

      const none = await app.request("/search?q=zzzzzz");
      expect(await none.text()).toContain("No results.");

      const partial = await app.request("/search?q=pixel&partial=1");
      expect(partial.headers.get("content-type")).toContain("application/json");
      const partialPayload = (await partial.json()) as { html: string; next: string | null };
      expect(partialPayload.next).toBeNull();
      expect(countClass(partialPayload.html, "item")).toBe(1);
      expect(partialPayload.html).toContain("Design Font");
    });
  });

  test("detail page shows metadata, proxied image path and sanitizes the back link", async () => {
    await withWeb(async ({ app }) => {
      const response = await app.request("/bookmark/101?from=%2Ftag%2FDev");
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("<title>TypeScript SQL · pzz-link</title>");
      expect(html).toContain('<link rel="canonical" href="http://localhost:8080/bookmark/101"/>');
      expect(html).toContain('<meta property="og:type" content="article"/>');
      expect(html).toContain(
        '<meta property="og:image" content="http://localhost:8080/img/101?v=2026-01-02%2010%3A00%3A00"/>',
      );
      expect(html).toContain('<meta property="og:image:alt" content="TypeScript SQL"/>');
      expect(html).not.toContain('<meta property="og:image:width"');
      expect(html).toContain('<a class="back" href="/tag/Dev">');
      expect(html).toContain("← Back");
      expect(html).toContain("Open link ↗");
      expect(html).toContain("Description");
      expect(html).toContain("first note");
      expect(html).toContain("Typed SQL for TypeScript.");
      expect(html).toContain('href="https://sqltype.example/?utm_source=x&amp;b=2&amp;a=1#frag"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).toContain('src="/img/101?v=2026-01-02%2010%3A00%3A00"');
      expect(html).toContain('class="detail-image-fallback"');
      expect(html).toContain("Preview unavailable");
      expect(html).toContain("Dev/Tooling/DB");
      expect(html).toContain("sqltype.example");

      const unsafe = await app.request("/bookmark/102?from=%2F%2Fevil.example%2F");
      const unsafeHtml = await unsafe.text();
      expect(unsafeHtml).toContain('<a class="back" href="/">');
      expect(unsafeHtml).not.toContain("evil.example");
      expect(unsafeHtml).not.toContain('src="/img/102"');
      expect(unsafeHtml).toContain(
        '<meta property="og:image" content="http://localhost:8080/og-default.png"/>',
      );
      expect(unsafeHtml).toContain('<meta property="og:image:width" content="1200"/>');

      const missing = await app.request("/bookmark/9999");
      expect(missing.status).toBe(404);
      const missingHtml = await missing.text();
      expect(missingHtml).toContain("Not found");
      expect(missingHtml).toContain('<meta name="robots" content="noindex, follow"/>');
      expect(missingHtml).not.toContain('rel="canonical"');
    });
  });

  test("back-link sanitizer rejects backslash and external origins", async () => {
    await withWeb(async ({ app }) => {
      for (const malicious of [
        "/\\evil.example/",
        "//evil.example/",
        "https://evil.example/phish",
        "javascript:alert(1)",
      ]) {
        const response = await app.request(`/bookmark/101?from=${encodeURIComponent(malicious)}`);
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain('<a class="back" href="/">');
        expect(html).not.toContain("evil.example");
        expect(html).not.toContain("javascript:");
      }
      // A benign path and a same-origin absolute URL both stay on this site.
      const path = await app.request("/bookmark/101?from=%2Ftag%2FDev%3Fpage%3D2");
      expect(await path.text()).toContain('<a class="back" href="/tag/Dev?page=2">');
      const sameOrigin = await app.request(
        `/bookmark/101?from=${encodeURIComponent("http://localhost/tag/Dev")}`,
      );
      expect(await sameOrigin.text()).toContain('<a class="back" href="/tag/Dev">');
    });
  });

  test("infinite-scroll pages cap at 50 rows and expose partial fragments", async () => {
    await withWeb(async ({ app, fixture }) => {
      for (let index = 0; index < 55; index += 1) {
        insertItem(
          fixture.db,
          {
            title: `Extra ${index}`,
            description: "",
            url: `https://extra.example/${index}`,
            comments: "",
            image: "",
          },
          [],
        );
      }
      const page1 = await app.request("/");
      const html1 = await page1.text();
      expect(countClass(html1, "item")).toBe(50);
      expect(html1).toContain("60 bookmarks");
      expect(html1).toContain("data-load-more-link");
      expect(html1).toContain('href="/?page=2"');
      expect(html1).toContain("Load more (10 more)");
      expect(html1).not.toContain('class="pager"');

      const partial1 = await app.request("/?page=1&partial=1");
      expect(partial1.status).toBe(200);
      expect(partial1.headers.get("content-type")).toContain("application/json");
      expect(partial1.headers.get("cache-control")).toBe("no-store");
      const payload1 = (await partial1.json()) as { html: string; next: string | null };
      expect(payload1.next).toBe("/?page=2");
      expect(countClass(payload1.html, "item")).toBe(50);

      const partial2 = await app.request("/?page=2&partial=1");
      const payload2 = (await partial2.json()) as { html: string; next: string | null };
      expect(payload2.next).toBeNull();
      expect(countClass(payload2.html, "item")).toBe(10);

      const page2 = await app.request("/?page=2");
      const html2 = await page2.text();
      expect(countClass(html2, "item")).toBe(10);
      expect(html2).toContain("60 bookmarks");
      expect(html2).not.toContain("data-load-more");

      const far = await app.request("/?page=999");
      const farHtml = await far.text();
      expect(farHtml).toContain("60 bookmarks");
      expect(countClass(farHtml, "item")).toBe(10);

      const bad = await app.request("/?page=abc");
      const badHtml = await bad.text();
      expect(badHtml).toContain("60 bookmarks");
      expect(countClass(badHtml, "item")).toBe(50);
      expect(badHtml).toContain('href="/?page=2"');
    });
  });
});

describe("web viewer discovery endpoints", () => {
  test("serves robots.txt, sitemap.xml and llms.txt", async () => {
    await withWeb(async ({ app }) => {
      const robots = await app.request("/robots.txt");
      expect(robots.status).toBe(200);
      expect(robots.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(robots.headers.get("cache-control")).toBe("public, max-age=300");
      expect(await robots.text()).toBe(
        "User-agent: *\nAllow: /\n\nSitemap: http://localhost:8080/sitemap.xml\n",
      );

      const sitemap = await app.request("/sitemap.xml");
      expect(sitemap.status).toBe(200);
      expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8");
      const xml = await sitemap.text();
      expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xml).toContain("<loc>http://localhost:8080/</loc>");
      expect(xml).toContain("<loc>http://localhost:8080/tag/Dev/Tooling/DB</loc>");
      expect(xml).toContain("<loc>http://localhost:8080/tag/Dev/Tooling/Local%20Dev</loc>");
      expect(xml).toContain("<loc>http://localhost:8080/bookmark/101</loc>");
      expect(xml).toContain("<loc>http://localhost:8080/bookmark/105</loc>");
      expect(xml).toContain("<lastmod>2026-01-07</lastmod>");
      expect(xml).not.toContain("/search");

      const llms = await app.request("/llms.txt");
      expect(llms.status).toBe(200);
      expect(llms.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      const text = await llms.text();
      expect(text).toContain("# pzz-link");
      expect(text).toContain(
        "> A public, read-only IT watch of apps, tools and resources, sorted and chosen by hand.",
      );
      expect(text).toContain("http://localhost:8080/mcp");
      expect(text).toContain("[Sitemap](http://localhost:8080/sitemap.xml)");
      expect(text).toContain("[Dev](http://localhost:8080/tag/Dev): Development topics");
      expect(text).toContain("search_bookmarks");
      expect(text).not.toContain("mcp-private");
      expect(text).not.toContain("RSS");
    });
  });
});

describe("web viewer read-only guarantees", () => {
  test("every mutation method is rejected with 405 on every route", async () => {
    await withWeb(async ({ app }) => {
      const targets = [
        "/",
        "/tag/Dev",
        "/search?q=font",
        "/bookmark/101",
        "/img/101",
        "/tags.css",
        "/robots.txt",
        "/sitemap.xml",
        "/llms.txt",
        "/unknown",
      ];
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        for (const path of targets) {
          const response = await app.request(path, { method });
          expect(response.status).toBe(405);
          expect(response.headers.get("allow")).toBe("GET, HEAD");
        }
      }
    });
  });

  test("the viewer never mounts the MCP endpoint", async () => {
    await withWeb(async ({ app }) => {
      for (const method of ["GET", "POST"]) {
        const response = await app.request("/mcp", { method });
        expect(response.status).not.toBe(200);
      }
      const response = await app.request("/mcp");
      expect(response.status).toBe(404);
      expect(await response.text()).toContain("Not found");
    });
  });

  test("serves static assets with safe headers and never exposes files outside public/", async () => {
    await withWeb(async ({ app }) => {
      const css = await app.request("/style.css");
      expect(css.status).toBe(200);
      expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
      const cssText = await css.text();
      expect(cssText).toContain("Geist Serif");
      expect(cssText).toContain("Geist Pixel");
      expect(cssText).toContain(".item-thumb");
      expect(cssText).toContain(".tag-dot");
      expect(cssText).toContain("--tag-dot-fallback");
      expect(cssText).not.toContain("--tag-gray");
      expect(cssText).toContain(".load-more-btn");
      expect(cssText).not.toContain("Departure");

      const tagsCss = await app.request("/tags.css");
      expect(tagsCss.status).toBe(200);
      expect(tagsCss.headers.get("content-type")).toBe("text/css; charset=utf-8");
      expect(tagsCss.headers.get("cache-control")).toBe("no-store");
      expect(tagsCss.headers.get("content-security-policy")).toContain("style-src 'self'");
      const tagsCssText = await tagsCss.text();
      for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
        expect(tagsCssText).toContain(`.tag-dot[data-tag-id="${id}"]`);
        expect(tagsCssText).toContain(`html.dark-mode .tag-dot[data-tag-id="${id}"]`);
      }
      expect(tagsCssText).toMatch(/#[0-9a-f]{6}/);
      expect(tagsCssText).not.toContain("<");
      expect(tagsCssText).not.toContain("style=");

      for (const [path, minimumBytes] of [
        ["/fonts/Geist-Variable.woff2", 60000],
        ["/fonts/GeistMono-Variable.woff2", 60000],
        ["/fonts/GeistSerifVF.woff2", 40000],
        ["/fonts/GeistPixelVF.woff2", 30000],
      ] as const) {
        const font = await app.request(path);
        expect(font.status).toBe(200);
        expect(font.headers.get("content-type")).toBe("font/woff2");
        expect(font.headers.get("cache-control")).toContain("immutable");
        expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(minimumBytes);
      }

      for (const path of ["/theme.js", "/app.js", "/favicon.svg", "/fonts/Geist-LICENSE.txt"]) {
        expect((await app.request(path)).status).toBe(200);
      }
      const og = await app.request("/og-default.png");
      expect(og.status).toBe(200);
      expect(og.headers.get("content-type")).toBe("image/png");
      expect((await og.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
      expect((await app.request("/fonts/DepartureMono-Regular.woff2")).status).toBe(404);
      expect((await app.request("/fonts/Geist-LICENSE.txt")).headers.get("content-type")).toContain(
        "text/plain",
      );
      for (const path of [
        "/fonts/../../package.json",
        "/style.css/../../package.json",
        "/..%2Fpackage.json",
      ]) {
        const response = await app.request(path);
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain('"name": "pzz-link"');
      }
      const health = await app.request("/healthz");
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true, service: "pzz-link" });
    });
  });

  test("serves cached images from the Faved cache layout and 404s when absent", async () => {
    await withWeb(async ({ app, fixture }) => {
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      const directory = join(fixture.config.imageDir, "101");
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, `${imageCacheHash("https://example.com/a.png")}.png`), png);

      const cached = await app.request("/img/101?v=2026-01-02%2010%3A00%3A00");
      expect(cached.status).toBe(200);
      expect(cached.headers.get("content-type")).toBe("image/png");
      expect(cached.headers.get("cache-control")).toBe("public, max-age=86400");
      expect(cached.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await cached.arrayBuffer())).toEqual(png);

      expect((await app.request("/img/102")).status).toBe(404);
      expect((await app.request("/img/9999")).status).toBe(404);
      expect((await app.request("/img/not-a-number")).status).toBe(404);
    });
  });
});
