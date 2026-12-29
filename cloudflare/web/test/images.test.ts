import { describe, expect, test } from "bun:test";
import { MemoryCache } from "../src/cache.ts";
import { deleteImageObject, imageObjectKey, normalizeImageContentType } from "../src/images.ts";
import { createHarness, insertItem, PNG_BYTES } from "./helpers.ts";

const IMAGE_A = "https://example.com/a.png";
const VERSION = "2026-01-02 10:00:00";

function deferredFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): {
  fetchImpl: typeof fetch;
  calls: string[];
} {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const publicResolve = async (): Promise<string[]> => ["93.184.216.34"];

describe("R2 image service", () => {
  test("image keys are deterministic SHA-256 keys scoped by item id", async () => {
    const key = await imageObjectKey(101, IMAGE_A);
    expect(key).toMatch(/^img\/101\/[0-9a-f]{64}$/);
    expect(await imageObjectKey(101, IMAGE_A)).toBe(key);
    expect(await imageObjectKey(102, IMAGE_A)).not.toBe(key);
    expect(await imageObjectKey(101, "https://example.com/other.png")).not.toBe(key);
    expect(key).not.toContain("example");
  });

  test("deleteImageObject removes the private R2 object for an item image", async () => {
    const h = createHarness({ cache: null });
    try {
      const key = await imageObjectKey(101, IMAGE_A);
      h.r2.putRaw(key, PNG_BYTES, "image/png");
      await deleteImageObject(h.r2, 101, IMAGE_A);
      expect(await h.r2.get(key)).toBeNull();
      // Empty image URLs are a no-op (nothing to delete).
      await deleteImageObject(h.r2, 101, "");
    } finally {
      h.cleanup();
    }
  });

  test("content types are restricted to raster images", () => {
    expect(normalizeImageContentType("image/png")).toBe("image/png");
    expect(normalizeImageContentType("IMAGE/JPEG; charset=binary")).toBe("image/jpeg");
    expect(normalizeImageContentType("image/jpg")).toBe("image/jpeg");
    expect(normalizeImageContentType("image/svg+xml")).toBeNull();
    expect(normalizeImageContentType("text/html")).toBeNull();
    expect(normalizeImageContentType(undefined)).toBeNull();
  });

  test("serves a cached R2 object for /img/:id with image headers, 304 and HEAD", async () => {
    const h = createHarness({ cache: null });
    try {
      const key = await imageObjectKey(101, IMAGE_A);
      h.r2.putRaw(key, PNG_BYTES, "image/png");

      const response = await h.request(`/img/101?v=${encodeURIComponent(VERSION)}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe("public, max-age=86400, s-maxage=86400");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      const body = new Uint8Array(await response.arrayBuffer());
      expect(body).toEqual(PNG_BYTES);
      const etag = response.headers.get("etag");
      expect(etag).toBeTruthy();

      const head = await h.request(`/img/101?v=${encodeURIComponent(VERSION)}`, {
        method: "HEAD",
      });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(PNG_BYTES.byteLength));
      expect(await head.text()).toBe("");

      const revalidated = await h.request(`/img/101?v=${encodeURIComponent(VERSION)}`, {
        headers: { "if-none-match": etag as string },
      });
      expect(revalidated.status).toBe(304);
      expect(await revalidated.text()).toBe("");
    } finally {
      h.cleanup();
    }
  });

  test("serves only R2 objects with an allowed content type and within the size cap", async () => {
    const h = createHarness({ cache: null });
    try {
      const key = await imageObjectKey(101, IMAGE_A);
      h.r2.putRaw(key, PNG_BYTES, "text/html");
      expect((await h.request("/img/101")).status).toBe(404);

      h.r2.putRaw(key, PNG_BYTES, null);
      expect((await h.request("/img/101")).status).toBe(404);

      const bigPng = new Uint8Array(2048);
      bigPng.set(PNG_BYTES);
      const small = createHarness({ cache: null, vars: { IMAGE_MAX_BYTES: "1024" } });
      try {
        const smallKey = await imageObjectKey(101, IMAGE_A);
        small.r2.putRaw(smallKey, bigPng, "image/png");
        expect((await small.request("/img/101")).status).toBe(404);
      } finally {
        small.cleanup();
      }
    } finally {
      h.cleanup();
    }
  });

  test("404s for missing image, missing item and invalid id, and caches negatives briefly", async () => {
    const h = createHarness({ cache: new MemoryCache() });
    try {
      expect((await h.request("/img/101")).status).toBe(404);
      expect((await h.request("/img/102")).status).toBe(404);
      expect((await h.request("/img/9999")).status).toBe(404);
      expect((await h.request("/img/not-a-number")).status).toBe(404);
      expect((await h.request("/img/0")).status).toBe(404);

      // /img/102 has no image URL and its 404 was cached for 60 s.
      h.db.resetStats();
      h.r2.resetStats();
      const again = await h.request("/img/102");
      expect(again.status).toBe(404);
      expect(again.headers.get("x-pzz-cache")).toBe("HIT");
      expect(again.headers.get("cache-control")).toBe("public, max-age=60");
      expect(h.db.calls.length).toBe(0);
    } finally {
      h.cleanup();
    }
  });

  test("R2 objects are reused across requests and cached at the edge", async () => {
    const h = createHarness({ cache: new MemoryCache() });
    try {
      const key = await imageObjectKey(101, IMAGE_A);
      h.r2.putRaw(key, PNG_BYTES, "image/png");
      const first = await h.request("/img/101?v=abc");
      expect(first.status).toBe(200);
      h.r2.resetStats();
      h.db.resetStats();
      const second = await h.request("/img/101?v=abc");
      expect(second.status).toBe(200);
      expect(second.headers.get("x-pzz-cache")).toBe("HIT");
      expect(h.r2.gets).toBe(0);
      expect(h.db.calls.length).toBe(0);
    } finally {
      h.cleanup();
    }
  });
});

describe("on-demand image fetch (IMAGE_FETCH=on)", () => {
  test("is off by default: an R2 miss is a 404 and fetch is never called", async () => {
    const { fetchImpl, calls } = deferredFetch(() => new Response(PNG_BYTES));
    const h = createHarness({
      cache: null,
      vars: { IMAGE_FETCH: "off" },
      fetchImpl,
      resolveHost: publicResolve,
    });
    try {
      const response = await h.request("/img/101");
      expect(response.status).toBe(404);
      expect(calls.length).toBe(0);
      expect(h.r2.puts).toBe(0);
    } finally {
      h.cleanup();
    }
  });

  test("fetches a public image, checks magic bytes and stores it in R2", async () => {
    const { fetchImpl, calls } = deferredFetch(
      () => new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } }),
    );
    const h = createHarness({
      cache: null,
      vars: { IMAGE_FETCH: "on" },
      fetchImpl,
      resolveHost: publicResolve,
    });
    try {
      const response = await h.request("/img/101");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG_BYTES);
      expect(calls.length).toBe(1);
      expect(h.r2.puts).toBe(1);
      const key = await imageObjectKey(101, IMAGE_A);
      expect(h.r2.objects.get(key)?.contentType).toBe("image/png");

      // Next request is served from R2 without another fetch.
      const second = await h.request("/img/101");
      expect(second.status).toBe(200);
      expect(calls.length).toBe(1);
    } finally {
      h.cleanup();
    }
  });

  test("never fetches loopback, private or DNS-private image URLs", async () => {
    const local = createHarness({
      cache: null,
      vars: { IMAGE_FETCH: "on" },
      fetchImpl: deferredFetch(() => new Response(PNG_BYTES)).fetchImpl,
      resolveHost: publicResolve,
    });
    try {
      insertItem(local.sqlite, {
        title: "loopback",
        url: "https://loopback.example/",
        image: "http://127.0.0.1/a.png",
      });
      const id = Number(
        (local.sqlite.query("SELECT MAX(id) AS id FROM items").get() as { id: number }).id,
      );
      const response = await local.request(`/img/${id}`);
      expect(response.status).toBe(404);
      expect(local.r2.puts).toBe(0);
    } finally {
      local.cleanup();
    }

    const dnsPrivate = createHarness({
      cache: null,
      vars: { IMAGE_FETCH: "on" },
      fetchImpl: deferredFetch(() => new Response(PNG_BYTES)).fetchImpl,
      resolveHost: async () => ["10.0.0.5"],
    });
    try {
      insertItem(dnsPrivate.sqlite, {
        title: "private dns",
        url: "https://dns.example/",
        image: "https://images.example/a.png",
      });
      const id = Number(
        (dnsPrivate.sqlite.query("SELECT MAX(id) AS id FROM items").get() as { id: number }).id,
      );
      const response = await dnsPrivate.request(`/img/${id}`);
      expect(response.status).toBe(404);
    } finally {
      dnsPrivate.cleanup();
    }
  });

  test("rejects redirects to private addresses before fetching the next hop", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(null, { status: 302, headers: { location: "http://10.0.0.1/x.png" } });
    }) as unknown as typeof fetch;
    const h = createHarness({
      cache: null,
      vars: { IMAGE_FETCH: "on" },
      fetchImpl,
      resolveHost: publicResolve,
    });
    try {
      insertItem(h.sqlite, {
        title: "redirect",
        url: "https://redirect.example/",
        image: "https://cdn.example/a.png",
      });
      const id = Number(
        (h.sqlite.query("SELECT MAX(id) AS id FROM items").get() as { id: number }).id,
      );
      const response = await h.request(`/img/${id}`);
      expect(response.status).toBe(404);
      expect(calls).toBe(1);
      expect(h.r2.puts).toBe(0);
    } finally {
      h.cleanup();
    }
  });

  test("rejects non-image bodies, oversized bodies and redirect loops", async () => {
    const html = createHarness({
      cache: null,
      vars: { IMAGE_FETCH: "on" },
      fetchImpl: deferredFetch(
        () =>
          new Response("<html>not an image</html>", {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
      ).fetchImpl,
      resolveHost: publicResolve,
    });
    try {
      expect((await html.request("/img/101")).status).toBe(404);
      expect(html.r2.puts).toBe(0);
    } finally {
      html.cleanup();
    }

    const bigPng = new Uint8Array(2048);
    bigPng.set(PNG_BYTES);
    const oversized = createHarness({
      cache: null,
      vars: { IMAGE_FETCH: "on", IMAGE_MAX_BYTES: "1024" },
      fetchImpl: deferredFetch(() => new Response(bigPng, { status: 200 })).fetchImpl,
      resolveHost: publicResolve,
    });
    try {
      expect((await oversized.request("/img/101")).status).toBe(404);
      expect(oversized.r2.puts).toBe(0);
    } finally {
      oversized.cleanup();
    }

    let loopCalls = 0;
    const loopFetch = (async () => {
      loopCalls += 1;
      return new Response(null, {
        status: 302,
        headers: { location: "https://cdn.example/loop.png" },
      });
    }) as unknown as typeof fetch;
    const loop = createHarness({
      cache: null,
      vars: { IMAGE_FETCH: "on" },
      fetchImpl: loopFetch,
      resolveHost: publicResolve,
    });
    try {
      expect((await loop.request("/img/101")).status).toBe(404);
      expect(loopCalls).toBe(4);
      expect(loop.r2.puts).toBe(0);
    } finally {
      loop.cleanup();
    }
  });
});
