import { describe, expect, test } from "bun:test";
import { MemoryCache } from "../src/cache.ts";
import { loadWebConfig } from "../src/config.ts";
import { buildSidebarSnapshot, buildTagTree } from "../src/sidebar.ts";
import { countClass, createHarness, insertItem } from "./helpers.ts";

function decodeTemplate(html: string): string {
  return html
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

describe("viewer pages", () => {
  test("home renders sidebar, compact rows, versioned thumbnails and CSP-safe scripts", async () => {
    const h = createHarness({ cache: null });
    try {
      const response = await h.request("/");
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
      expect(html).toContain('<link rel="canonical" href="http://localhost/"/>');
      expect(html).toContain('<meta property="og:type" content="website"/>');
      expect(html).toContain(
        '<meta property="og:image" content="http://localhost/og-default.png"/>',
      );
      expect(html).toContain('<meta property="og:image:width" content="1200"/>');
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image"/>');
      expect(html).toContain('<link rel="sitemap" type="application/xml" href="/sitemap.xml"/>');
      expect(html).toContain(
        '<link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt"/>',
      );
      expect(html).toContain('id="sidebar"');
      expect(html).toContain('href="/tag/Dev"');
      expect(html).toContain('href="/tag/Dev/Tooling/DB"');
      expect(html).toContain('href="/tag/AI/Agents"');
      expect(html).toContain('href="/tag/Dev/Tooling/Local%20Dev"');
      expect(html).toContain("Pinned");
      expect(html).toContain("Categories");
      expect(html).toContain('href="/tags.css"');
      expect(html).toContain('class="tag-dot" data-tag-id="1"');
      expect(html).toContain('class="tag-dot" data-tag-id="10"');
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
      expect(html).toContain('href="/fonts/Geist-Variable.woff2"');
      expect(html).toContain('href="/fonts/GeistSerifVF.woff2"');
      expect(html).not.toContain("Departure");
      expect(html).toMatch(/href="\/tag\/Dev"[\s\S]*?<span class="count">2<\/span>/);
      expect(html).toMatch(/href="\/tag\/Dev\/Tooling\/DB"[\s\S]*?<span class="count">2<\/span>/);
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
      expect(scripts.length).toBe(2);
      expect(scripts.every((match) => match[1]?.includes("src=") && match[2] === "")).toBe(true);
      expect(html).not.toContain("onerror=");
      expect(html).not.toContain("onclick=");
      expect(html).not.toContain('id="pzz-data"');
    } finally {
      h.cleanup();
    }
  });

  test("sidebar Add MCP button opens a copyable public MCP config dialog", async () => {
    const h = createHarness({ cache: null });
    try {
      const response = await h.request("/");
      const html = await response.text();
      expect(html).toContain('class="mcp-add-btn"');
      expect(html).toContain('data-mcp-open');
      expect(html).toContain('aria-controls="mcp-dialog"');
      expect(html).toMatch(
        /<header class="topbar">[\s\S]*<div class="topbar-actions">[\s\S]*class="mcp-add-btn"[\s\S]*id="theme-btn"/,
      );
      expect(html).not.toMatch(/<div class="sidebar-foot">[\s\S]*mcp-add-btn/);
      expect(html).toContain('<dialog id="mcp-dialog"');
      expect(html).toContain("Paste the setup prompt into your agent");
      expect(html).toContain("http://localhost/mcp");
      expect(html).toContain('data-mcp-tab="agent"');
      expect(html).toContain('data-mcp-tab="config"');
      expect(html).toMatch(
        /<button[^>]*class="mcp-tab is-active"[^>]*aria-selected="true"[^>]*data-mcp-tab="agent"/,
      );
      expect(html).toMatch(/<button[^>]*aria-selected="false"[^>]*data-mcp-tab="config"/);
      expect(html).toContain("Set up and use the pzz-link MCP server.");
      expect(html).toContain("Authentication: none (public read-only)");
      expect(html).toContain("search_bookmarks");
      expect(html).toMatch(
        /id="mcp-panel-agent"[\s\S]*data-mcp-copy="agent"[\s\S]*Copy prompt/,
      );
      expect(html).toMatch(/id="mcp-panel-config"[^>]*hidden/);
      expect(html).toContain('data-copy-target="mcp-config"');
      expect(html).toContain("Copy config");
      expect(html).not.toContain("PZZ_LINK_MCP_TOKEN");
      expect(html).not.toContain("mcp-private");

      const custom = createHarness({ vars: { SITE_URL: "https://bookmarks.example/" }, cache: null });
      try {
        const customHtml = await (await custom.request("/")).text();
        expect(customHtml).toContain("https://bookmarks.example/mcp");
      } finally {
        custom.cleanup();
      }

      const disabled = createHarness({ vars: { MCP_PUBLIC_ENABLED: "false" }, cache: null });
      try {
        const disabledHtml = await (await disabled.request("/")).text();
        expect(disabledHtml).not.toContain('class="mcp-add-btn"');
        expect(disabledHtml).not.toContain('<dialog id="mcp-dialog"');
      } finally {
        disabled.cleanup();
      }
    } finally {
      h.cleanup();
    }
  });

  test("untagged filter and pagination fallbacks match the Bun viewer", async () => {
    const h = createHarness({ cache: null });
    try {
      const untagged = await h.request("/?untagged=1");
      expect(untagged.status).toBe(200);
      const untaggedHtml = await untagged.text();
      expect(countClass(untaggedHtml, "item")).toBe(1);
      expect(untaggedHtml).toContain("Untagged item");
      expect(untaggedHtml).toContain("1 bookmark");
      expect(untaggedHtml).toContain('<meta name="robots" content="noindex, follow"/>');
      expect(untaggedHtml).toContain('<link rel="canonical" href="http://localhost/?untagged=1"/>');

      for (let index = 0; index < 55; index += 1) {
        insertItem(h.sqlite, {
          title: `Extra ${index}`,
          url: `https://extra.example/${index}`,
        });
      }
      const page1 = await h.request("/");
      const html1 = await page1.text();
      expect(countClass(html1, "item")).toBe(50);
      expect(html1).toContain("60 bookmarks");
      expect(html1).toContain("data-load-more-link");
      expect(html1).toContain('href="/?page=2"');
      expect(html1).toContain("Load more (10 more)");
      expect(html1).not.toContain('class="pager"');

      const partial1 = await h.request("/?page=1&partial=1");
      expect(partial1.status).toBe(200);
      expect(partial1.headers.get("content-type")).toContain("application/json");
      expect(partial1.headers.get("cache-control")).toBe("no-store");
      const payload1 = (await partial1.json()) as { html: string; next: string | null };
      expect(payload1.next).toBe("/?page=2");
      expect(countClass(payload1.html, "item")).toBe(50);

      const partial2 = await h.request("/?page=2&partial=1");
      const payload2 = (await partial2.json()) as { html: string; next: string | null };
      expect(payload2.next).toBeNull();
      expect(countClass(payload2.html, "item")).toBe(10);

      const page2 = await h.request("/?page=2");
      const html2 = await page2.text();
      expect(countClass(html2, "item")).toBe(10);
      expect(html2).toContain("60 bookmarks");
      expect(html2).not.toContain("data-load-more");

      const far = await h.request("/?page=999");
      const farHtml = await far.text();
      expect(farHtml).toContain("60 bookmarks");
      expect(countClass(farHtml, "item")).toBe(10);

      const bad = await h.request("/?page=abc");
      const badHtml = await bad.text();
      expect(countClass(badHtml, "item")).toBe(50);
      expect(badHtml).toContain('href="/?page=2"');
    } finally {
      h.cleanup();
    }
  });

  test("tag pages filter by subtree, decode paths and 404 unknown paths", async () => {
    const h = createHarness({ cache: null });
    try {
      const dbTag = await h.request("/tag/Dev/Tooling/DB");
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

      const parent = await h.request("/tag/Dev");
      expect(parent.status).toBe(200);
      const parentHtml = await parent.text();
      expect(countClass(parentHtml, "item")).toBe(2);
      expect(parentHtml).toContain("Development topics");

      const spaced = await h.request("/tag/Dev/Tooling/Local%20Dev");
      expect(spaced.status).toBe(200);
      expect(countClass(await spaced.text(), "item")).toBe(1);

      const missing = await h.request("/tag/Nope/Nothing");
      expect(missing.status).toBe(404);
      const missingHtml = await missing.text();
      expect(missingHtml).toContain("Not found");
      expect(missingHtml).toContain("This bookmark or category does not exist.");

      const rootDb = await h.request("/tag/DB");
      expect(rootDb.status).toBe(200);
      expect(countClass(await rootDb.text(), "item")).toBe(1);

      const partial = await h.request("/tag/Dev?partial=1");
      expect(partial.headers.get("content-type")).toContain("application/json");
      const payload = (await partial.json()) as { html: string; next: string | null };
      expect(payload.next).toBeNull();
      expect(countClass(payload.html, "item")).toBe(2);
    } finally {
      h.cleanup();
    }
  });

  test("search ranks matches, escapes content and handles empty or missing results", async () => {
    const h = createHarness({ cache: null });
    try {
      const agents = await h.request("/search?q=agents");
      expect(agents.status).toBe(200);
      const agentsHtml = await agents.text();
      expect(agentsHtml).toContain("<title>Search · pzz-link</title>");
      expect(agentsHtml).toContain('<meta name="robots" content="noindex, follow"/>');
      expect(agentsHtml).toContain('<link rel="canonical" href="http://localhost/search"/>');
      expect(agentsHtml).toContain("AI Agents guide");
      expect(countClass(agentsHtml, "item")).toBe(1);
      expect(agentsHtml).toContain("1 result for “agents”");

      const pixel = await h.request("/search?q=pixel");
      const pixelHtml = await pixel.text();
      expect(countClass(pixelHtml, "item")).toBe(1);
      expect(pixelHtml).toContain("Design Font");

      const empty = await h.request("/search?q=");
      expect(await empty.text()).toContain("No search yet.");

      const none = await h.request("/search?q=zzzzzz");
      expect(await none.text()).toContain("No results.");

      const partial = await h.request("/search?q=pixel&partial=1");
      expect(partial.headers.get("content-type")).toContain("application/json");
      expect(partial.headers.get("cache-control")).toBe("no-store");
      const payload = (await partial.json()) as {
        html: string;
        next: string | null;
        meta: string;
        remaining: number;
      };
      expect(payload.next).toBeNull();
      expect(payload.meta).toBe("1 result for “pixel”");
      expect(payload.remaining).toBe(0);
      expect(countClass(payload.html, "item")).toBe(1);
      expect(payload.html).toContain("Design Font");

      for (let index = 0; index < 55; index += 1) {
        insertItem(h.sqlite, {
          title: `Pixel probe ${index}`,
          url: `https://pixel.example/${index}`,
        });
      }
      const paged = await h.request("/search?q=pixel&partial=1");
      const pagedPayload = (await paged.json()) as {
        html: string;
        next: string | null;
        meta: string;
        remaining: number;
      };
      expect(pagedPayload.meta).toBe("56 results for “pixel”");
      expect(pagedPayload.next).toBe("/search?q=pixel&page=2");
      expect(pagedPayload.remaining).toBe(6);
      expect(countClass(pagedPayload.html, "item")).toBe(50);

      insertItem(h.sqlite, {
        title: "<script>alert(1)</script>",
        description: "xss probe",
        url: "https://xss.example/",
      });
      const xss = await h.request("/search?q=script");
      const xssHtml = await xss.text();
      expect(xssHtml).not.toContain("<script>alert(1)</script>");
      expect(xssHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    } finally {
      h.cleanup();
    }
  });

  test("detail page shows metadata, versioned image and sanitizes the back link", async () => {
    const h = createHarness({ cache: null });
    try {
      const response = await h.request("/bookmark/101?from=%2Ftag%2FDev");
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("<title>TypeScript SQL · pzz-link</title>");
      expect(html).toContain('<link rel="canonical" href="http://localhost/bookmark/101"/>');
      expect(html).toContain('<meta property="og:type" content="article"/>');
      expect(html).toContain(
        '<meta property="og:image" content="http://localhost/img/101?v=2026-01-02%2010%3A00%3A00"/>',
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

      const unsafe = await h.request("/bookmark/102?from=%2F%2Fevil.example%2F");
      const unsafeHtml = await unsafe.text();
      expect(unsafeHtml).toContain('<a class="back" href="/">');
      expect(unsafeHtml).not.toContain("evil.example");
      expect(unsafeHtml).not.toContain('src="/img/102"');
      expect(unsafeHtml).toContain(
        '<meta property="og:image" content="http://localhost/og-default.png"/>',
      );
      expect(unsafeHtml).toContain('<meta property="og:image:width" content="1200"/>');

      const missing = await h.request("/bookmark/9999");
      expect(missing.status).toBe(404);
      const missingHtml = await missing.text();
      expect(missingHtml).toContain("Not found");
      expect(missingHtml).toContain('<meta name="robots" content="noindex, follow"/>');
      expect(missingHtml).not.toContain('rel="canonical"');
    } finally {
      h.cleanup();
    }
  });

  test("back-link sanitizer rejects backslash and external origins", async () => {
    const h = createHarness({ cache: null });
    try {
      for (const malicious of [
        "/\\evil.example/",
        "//evil.example/",
        "https://evil.example/phish",
        "javascript:alert(1)",
      ]) {
        const response = await h.request(`/bookmark/101?from=${encodeURIComponent(malicious)}`);
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain('<a class="back" href="/">');
        expect(html).not.toContain("evil.example");
        expect(html).not.toContain("javascript:");
      }
      const path = await h.request("/bookmark/101?from=%2Ftag%2FDev%3Fpage%3D2");
      expect(await path.text()).toContain('<a class="back" href="/tag/Dev?page=2">');
      const sameOrigin = await h.request(
        `/bookmark/101?from=${encodeURIComponent("http://localhost/tag/Dev")}`,
      );
      expect(await sameOrigin.text()).toContain('<a class="back" href="/tag/Dev">');
    } finally {
      h.cleanup();
    }
  });

  test("every mutation method is rejected with 405 and /mcp is never mounted", async () => {
    const h = createHarness({ cache: null });
    try {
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
        "/healthz",
      ];
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        for (const path of targets) {
          const response = await h.request(path, { method });
          expect(response.status).toBe(405);
          expect(response.headers.get("allow")).toBe("GET, HEAD");
        }
      }
      for (const method of ["GET", "POST"]) {
        const response = await h.request("/mcp", { method });
        expect(response.status).not.toBe(200);
      }
      const get = await h.request("/mcp");
      expect(get.status).toBe(404);
      expect(await get.text()).toContain("Not found");
    } finally {
      h.cleanup();
    }
  });

  test("healthz and tags.css are served with the expected headers", async () => {
    const h = createHarness({ cache: null });
    try {
      const health = await h.request("/healthz");
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true, service: "pzz-link" });

      const tagsCss = await h.request("/tags.css");
      expect(tagsCss.status).toBe(200);
      expect(tagsCss.headers.get("content-type")).toBe("text/css; charset=utf-8");
      expect(tagsCss.headers.get("cache-control")).toContain("max-age=60");
      expect(tagsCss.headers.get("cache-control")).toContain("s-maxage=300");
      expect(tagsCss.headers.get("content-security-policy")).toContain("style-src 'self'");
      const css = await tagsCss.text();
      for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
        expect(css).toContain(`.tag-dot[data-tag-id="${id}"]`);
        expect(css).toContain(`html.dark-mode .tag-dot[data-tag-id="${id}"]`);
      }
      expect(css).toMatch(/#[0-9a-f]{6}/);
      expect(css).not.toContain("<");
      expect(css).not.toContain("style=");
      const etag = tagsCss.headers.get("etag");
      expect(etag).toBeTruthy();
      const revalidated = await h.request("/tags.css", {
        headers: { "if-none-match": etag as string },
      });
      expect(revalidated.status).toBe(304);
      expect(await revalidated.text()).toBe("");
    } finally {
      h.cleanup();
    }
  });

  test("HEAD returns GET headers without a body", async () => {
    const h = createHarness({ cache: null });
    try {
      for (const path of ["/", "/bookmark/101", "/tags.css", "/healthz", "/img/101"]) {
        const get = await h.request(path);
        const head = await h.request(path, { method: "HEAD" });
        expect(head.status).toBe(get.status);
        expect(await head.text()).toBe("");
        expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
      }
    } finally {
      h.cleanup();
    }
  });
});

describe("discovery endpoints", () => {
  test("serves robots.txt, sitemap.xml and llms.txt with cache headers", async () => {
    const h = createHarness({ cache: null });
    try {
      const robots = await h.request("/robots.txt");
      expect(robots.status).toBe(200);
      expect(robots.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(robots.headers.get("cache-control")).toContain("s-maxage=300");
      expect(await robots.text()).toBe(
        "User-agent: *\nAllow: /\n\nSitemap: http://localhost/sitemap.xml\n",
      );

      const sitemap = await h.request("/sitemap.xml");
      expect(sitemap.status).toBe(200);
      expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8");
      expect(sitemap.headers.get("etag")).toBeTruthy();
      const xml = await sitemap.text();
      expect(xml).toContain("<loc>http://localhost/</loc>");
      expect(xml).toContain("<loc>http://localhost/tag/Dev/Tooling/DB</loc>");
      expect(xml).toContain("<loc>http://localhost/bookmark/101</loc>");
      expect(xml).toContain("<lastmod>2026-01-07</lastmod>");
      expect(xml).not.toContain("/search");

      const llms = await h.request("/llms.txt");
      expect(llms.status).toBe(200);
      expect(llms.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      const text = await llms.text();
      expect(text).toContain("# pzz-link");
      expect(text).toContain("http://localhost/mcp");
      expect(text).toContain("[Sitemap](http://localhost/sitemap.xml)");
      expect(text).toContain("[Dev](http://localhost/tag/Dev): Development topics");
      expect(text).not.toContain("mcp-private");

      const revalidated = await h.request("/sitemap.xml", {
        headers: { "if-none-match": sitemap.headers.get("etag") as string },
      });
      expect(revalidated.status).toBe(304);
      expect(await revalidated.text()).toBe("");
    } finally {
      h.cleanup();
    }
  });
});

describe("cache behaviour", () => {
  test("full pages hit the Cache API and skip D1 on a hit", async () => {
    const h = createHarness({ cache: new MemoryCache() });
    try {
      const first = await h.request("/");
      expect(first.headers.get("x-pzz-cache")).toBe("MISS");
      expect(first.headers.get("cache-control")).toBe(
        "public, max-age=0, s-maxage=300, stale-while-revalidate=600",
      );
      h.db.resetStats();
      const second = await h.request("/");
      expect(second.status).toBe(200);
      expect(second.headers.get("x-pzz-cache")).toBe("HIT");
      expect(h.db.calls.length).toBe(0);

      // Unknown query params do not change the canonical cache key.
      const third = await h.request("/?utm_source=newsletter");
      expect(third.headers.get("x-pzz-cache")).toBe("HIT");
      expect(h.db.calls.length).toBe(0);
    } finally {
      h.cleanup();
    }
  });

  test("cached pages are scoped to the app version so deploys invalidate HTML", async () => {
    const h = createHarness({ cache: new MemoryCache() });
    try {
      await h.request("/");
      const hit = await h.request("/");
      expect(hit.headers.get("x-pzz-cache")).toBe("HIT");
      (h.env as unknown as { VERSION?: string }).VERSION = "9.9.9";
      h.db.resetStats();
      const fresh = await h.request("/");
      expect(fresh.headers.get("x-pzz-cache")).toBe("MISS");
      expect(h.db.calls.length).toBeGreaterThan(0);
    } finally {
      h.cleanup();
    }
  });

  test("the sidebar snapshot is cached separately from the page", async () => {
    const h = createHarness({ cache: new MemoryCache() });
    try {
      const home = await h.request("/");
      expect(home.headers.get("x-pzz-cache")).toBe("MISS");
      expect(h.db.batches).toBe(1);
      h.db.resetStats();
      // Different page-level key, same sidebar snapshot.
      const untagged = await h.request("/?untagged=1");
      expect(untagged.status).toBe(200);
      expect(untagged.headers.get("x-pzz-cache")).toBe("MISS");
      expect(h.db.batches).toBe(0);
      // page query + tag attach query only; no full tag/link scan.
      expect(h.db.rowsReturned).toBeLessThan(10);
    } finally {
      h.cleanup();
    }
  });

  test("pre-rendered sidebar HTML is reused across page misses", async () => {
    const cached = createHarness({ cache: new MemoryCache() });
    const plain = createHarness({ cache: null });
    try {
      await cached.request("/");
      const putsAfterHome = (cached.cache as MemoryCache).puts;
      const fromCache = await cached.request("/search?q=agents");
      expect(fromCache.headers.get("x-pzz-cache")).toBe("MISS");
      // Only the search page itself is added; sidebar JSON and sidebar HTML come from cache.
      expect((cached.cache as MemoryCache).puts).toBe(putsAfterHome + 1);
      const fromPlain = await plain.request("/search?q=agents");
      expect(await fromCache.text()).toBe(await fromPlain.text());
    } finally {
      cached.cleanup();
      plain.cleanup();
    }
  });

  test("partial fragments are never cached", async () => {
    const h = createHarness({ cache: new MemoryCache() });
    try {
      await h.request("/");
      const partial = await h.request("/?partial=1");
      expect(partial.headers.get("cache-control")).toBe("no-store");
      h.db.resetStats();
      const again = await h.request("/?partial=1");
      expect(again.headers.get("cache-control")).toBe("no-store");
      expect(h.db.calls.length).toBeGreaterThan(0);
    } finally {
      h.cleanup();
    }
  });
});

describe("instant UI snapshot", () => {
  test("is omitted by default and embedded only in inline mode under the cap", async () => {
    const off = createHarness({ cache: null });
    try {
      const html = await (await off.request("/")).text();
      expect(html).not.toContain('id="pzz-data"');
    } finally {
      off.cleanup();
    }

    const inline = createHarness({ vars: { INSTANT_UI: "inline" }, cache: null });
    try {
      const html = await (await inline.request("/")).text();
      expect(html).toContain('<template id="pzz-data">');
      const match = /<template id="pzz-data">([\s\S]*?)<\/template>/.exec(html);
      expect(match).not.toBeNull();
      const data = JSON.parse(decodeTemplate(match?.[1] ?? "")) as {
        siteName: string;
        tags: unknown[];
        items: unknown[][];
      };
      expect(data.siteName).toBe("pzz-link");
      expect(data.tags.length).toBe(10);
      expect(data.items.length).toBe(5);
      expect(data.items[0]?.[0]).toBe(105);
      expect(data.items[0]?.[7]).toBe(0);
    } finally {
      inline.cleanup();
    }

    const capped = createHarness({
      vars: { INSTANT_UI: "inline", INSTANT_UI_MAX_ITEMS: "3" },
      cache: null,
    });
    try {
      const html = await (await capped.request("/")).text();
      expect(html).not.toContain('id="pzz-data"');
    } finally {
      capped.cleanup();
    }
  });
});

describe("config and sidebar model", () => {
  test("config defaults and clamping", () => {
    const base = loadWebConfig({} as never);
    expect(base.siteName).toBe("pzz-link");
    expect(base.instantUi).toBe("off");
    expect(base.imageFetch).toBe(false);
    expect(base.pageCacheTtlSeconds).toBe(300);
    expect(base.searchMaxQuery).toBe(100);
    expect(base.publicMcpEnabled).toBe(true);

    const custom = loadWebConfig({
      INSTANT_UI: "inline",
      INSTANT_UI_MAX_ITEMS: "42",
      IMAGE_FETCH: "on",
      IMAGE_MAX_BYTES: "oops",
      SEARCH_MAX_QUERY: "500",
      MAX_PAGE: "-3",
      SITE_NAME: "my links",
      MCP_PUBLIC_ENABLED: "false",
    } as never);
    expect(custom.instantUi).toBe("inline");
    expect(custom.instantUiMaxItems).toBe(42);
    expect(custom.imageFetch).toBe(true);
    expect(custom.imageMaxBytes).toBe(8 * 1024 * 1024);
    expect(custom.searchMaxQuery).toBe(500);
    expect(custom.maxPage).toBe(2000);
    expect(custom.siteName).toBe("my links");
    expect(custom.publicMcpEnabled).toBe(false);
  });

  test("distinct subtree counts, untagged total and cycle safety", () => {
    const snapshot = buildSidebarSnapshot(
      [
        {
          id: 1,
          title: "A",
          description: "",
          color: "gray",
          parent: 0,
          pinned: 0,
          created_at: null,
          updated_at: null,
        },
        {
          id: 2,
          title: "B",
          description: "",
          color: "gray",
          parent: 1,
          pinned: 0,
          created_at: null,
          updated_at: null,
        },
        {
          id: 3,
          title: "C",
          description: "",
          color: "gray",
          parent: 2,
          pinned: 0,
          created_at: null,
          updated_at: null,
        },
      ],
      [
        [10, 2],
        [10, 3],
        [11, 3],
        [12, 3],
      ],
      5,
    );
    const counts = new Map(snapshot.counts);
    expect(counts.get(1)).toBe(3);
    expect(counts.get(2)).toBe(3);
    expect(counts.get(3)).toBe(3);
    expect(snapshot.untaggedCount).toBe(2);

    // A corrupt parent cycle must not hang the tree builder.
    const tree = buildTagTree([
      {
        id: 1,
        title: "A",
        description: "",
        color: "gray",
        parent: 2,
        pinned: 0,
        created_at: null,
        updated_at: null,
      },
      {
        id: 2,
        title: "B",
        description: "",
        color: "gray",
        parent: 1,
        pinned: 0,
        created_at: null,
        updated_at: null,
      },
    ]);
    expect(tree.tags.size).toBe(2);
  });
});
