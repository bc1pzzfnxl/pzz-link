import { describe, expect, test } from "bun:test";
import {
  assertPublicHttpUrl,
  createDohResolver,
  detectImageType,
  fetchPublic,
  type HostResolver,
  isBlockedHostname,
  isPublicIp,
  readLimitedBytes,
} from "../src/ssrf.ts";

const publicResolve: HostResolver = async () => ["93.184.216.34"];
const noResolve: HostResolver = async () => {
  throw new Error("resolver must not be called");
};

describe("IP classification", () => {
  test("classifies public and private IPv4 ranges", () => {
    for (const ip of [
      "8.8.8.8",
      "1.1.1.1",
      "93.184.216.34",
      "172.32.0.1",
      "100.63.255.255",
      "100.128.0.0",
      "198.51.99.1",
      "203.0.112.1",
    ]) {
      expect(isPublicIp(ip)).toBe(true);
    }
    for (const ip of [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "100.127.255.255",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.0.1",
      "192.0.2.1",
      "192.88.99.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.19.255.255",
      "198.51.100.1",
      "203.0.113.5",
      "224.0.0.1",
      "255.255.255.255",
      "not-an-ip",
      "01.2.3.4",
    ]) {
      expect(isPublicIp(ip)).toBe(false);
    }
  });

  test("classifies public and private IPv6 ranges, including mapped IPv4", () => {
    for (const ip of [
      "2606:4700:4700::1111",
      "2606:2800:220:1:248:1893:25c8:1946",
      "[2606:4700:4700::1111]",
      "::ffff:8.8.8.8",
      "::ffff:808:808",
      "2001:4860:4860::8888",
    ]) {
      expect(isPublicIp(ip)).toBe(true);
    }
    for (const ip of [
      "::",
      "::1",
      "fc00::1",
      "fd00::1",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:10.0.0.1",
      "64:ff9b::7f00:1",
      "64:ff9b:1::1",
      "2001:db8::1",
      "2001::1",
      "2001:0:4136:e378:8000:63bf:3fff:fdd2",
      "2001:2::1",
      "2002::1",
      "3fff::1",
      "not-ipv6",
      "fe80::1%eth0",
    ]) {
      expect(isPublicIp(ip)).toBe(false);
    }
  });

  test("blocks local hostnames and single-label names", () => {
    for (const host of [
      "localhost",
      "LOCALHOST.",
      "api.localhost",
      "printer.local",
      "metadata.google.internal",
      "foo.internal",
      "router.home.arpa",
      "nas.lan",
      "singlelabel",
      "service.test",
    ]) {
      expect(isBlockedHostname(host)).toBe(true);
    }
    for (const host of ["example.com", "images.example.com", "sub.domain.co.uk"]) {
      expect(isBlockedHostname(host)).toBe(false);
    }
  });
});

describe("URL validation", () => {
  test("accepts public http(s) URLs and rejects credentials, bad schemes and odd ports", async () => {
    const ok = await assertPublicHttpUrl("https://images.example/a.png", publicResolve);
    expect(ok.url.hostname).toBe("images.example");
    expect(ok.addresses).toEqual(["93.184.216.34"]);
    await expect(
      assertPublicHttpUrl("http://images.example:80/a.png", publicResolve),
    ).resolves.toBeTruthy();
    await expect(
      assertPublicHttpUrl("https://images.example:443/a.png", publicResolve),
    ).resolves.toBeTruthy();

    for (const url of [
      "ftp://images.example/a.png",
      "file:///etc/passwd",
      "https://user:pass@images.example/a.png",
      "https://images.example:8443/a.png",
      "https://images.example:22/a.png",
    ]) {
      await expect(assertPublicHttpUrl(url, publicResolve)).rejects.toThrow();
    }
  });

  test("rejects internal literals before DNS and private DNS answers after resolution", async () => {
    for (const url of [
      "http://127.0.0.1/a.png",
      "http://[::1]/a.png",
      "http://169.254.169.254/latest/meta-data/",
      "http://localhost/a.png",
      "http://printer.local/a.png",
      "http://10.0.0.1/a.png",
    ]) {
      await expect(assertPublicHttpUrl(url, noResolve)).rejects.toThrow(/internal|resolve/i);
    }
    await expect(
      assertPublicHttpUrl("https://public.example/a.png", async () => [
        "93.184.216.34",
        "10.0.0.5",
      ]),
    ).rejects.toThrow("internal");
    await expect(
      assertPublicHttpUrl("https://public.example/a.png", async () => []),
    ).rejects.toThrow("Could not resolve host");
    await expect(
      assertPublicHttpUrl("https://public.example/a.png", async () => {
        throw new Error("dns down");
      }),
    ).rejects.toThrow("Could not resolve host");
  });
});

describe("bounded outbound fetch", () => {
  test("follows a public redirect and validates every hop", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url === "https://images.example/a.png") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://cdn.example/b.png" },
        });
      }
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const result = await fetchPublic("https://images.example/a.png", {
      timeoutMs: 1000,
      resolveHost: publicResolve,
      fetchImpl,
    });
    expect(result.response.status).toBe(200);
    expect(result.finalUrl).toBe("https://cdn.example/b.png");
    expect(calls).toEqual(["https://images.example/a.png", "https://cdn.example/b.png"]);
  });

  test("stops on a redirect to a private address and on too many redirects", async () => {
    let privateCalls = 0;
    const privateFetch = (async () => {
      privateCalls += 1;
      return new Response(null, { status: 302, headers: { location: "http://10.0.0.1/x.png" } });
    }) as unknown as typeof fetch;
    await expect(
      fetchPublic("https://images.example/a.png", {
        timeoutMs: 1000,
        resolveHost: publicResolve,
        fetchImpl: privateFetch,
      }),
    ).rejects.toThrow("internal");
    expect(privateCalls).toBe(1);

    let loopCalls = 0;
    const loopFetch = (async () => {
      loopCalls += 1;
      return new Response(null, {
        status: 302,
        headers: { location: "https://cdn.example/loop.png" },
      });
    }) as unknown as typeof fetch;
    await expect(
      fetchPublic("https://images.example/a.png", {
        timeoutMs: 1000,
        resolveHost: publicResolve,
        fetchImpl: loopFetch,
        maxRedirects: 2,
      }),
    ).rejects.toThrow("Too many redirects");
    expect(loopCalls).toBe(3);

    const missingLocation = (async () =>
      new Response(null, { status: 302 })) as unknown as typeof fetch;
    await expect(
      fetchPublic("https://images.example/a.png", {
        timeoutMs: 1000,
        resolveHost: publicResolve,
        fetchImpl: missingLocation,
      }),
    ).rejects.toThrow("Location");
  });

  test("readLimitedBytes enforces the cap on declared and streamed sizes", async () => {
    await expect(readLimitedBytes(new Response(new Uint8Array(20)), 10)).rejects.toThrow(
      "too large",
    );
    const declared = new Response(new Uint8Array(2), { headers: { "content-length": "20" } });
    await expect(readLimitedBytes(declared, 10)).rejects.toThrow("too large");
    const small = await readLimitedBytes(new Response(new TextEncoder().encode("abc")), 10);
    expect(new TextDecoder().decode(small)).toBe("abc");
    expect((await readLimitedBytes(new Response(null), 10)).byteLength).toBe(0);
  });

  test("DNS-over-HTTPS resolver combines A and AAAA answers and tolerates failures", async () => {
    const resolver = createDohResolver((async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const type = url.searchParams.get("type");
      const answer =
        type === "A"
          ? [{ type: 1, data: "93.184.216.34" }]
          : [{ type: 28, data: "2606:2800:220:1:248:1893:25c8:1946" }];
      return Response.json({ Answer: answer });
    }) as unknown as typeof fetch);
    expect(await resolver("images.example")).toEqual([
      "93.184.216.34",
      "2606:2800:220:1:248:1893:25c8:1946",
    ]);

    const failing = createDohResolver((async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch);
    expect(await failing("images.example")).toEqual([]);

    const errorStatus = createDohResolver(
      (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch,
    );
    expect(await errorStatus("images.example")).toEqual([]);
  });
});

describe("image magic bytes", () => {
  test("accepts raster formats and rejects SVG/HTML", () => {
    expect(detectImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      "png",
    );
    expect(detectImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(detectImageType(new TextEncoder().encode("GIF89a...."))).toBe("gif");
    expect(detectImageType(new TextEncoder().encode("RIFF0000WEBP"))).toBe("webp");
    expect(detectImageType(new TextEncoder().encode("0000ftypavif"))).toBe("avif");
    expect(detectImageType(new TextEncoder().encode("BM0000"))).toBe("bmp");
    expect(detectImageType(new Uint8Array([0x49, 0x49, 0x2a, 0x00]))).toBe("tiff");
    expect(detectImageType(new Uint8Array([0x4d, 0x4d, 0x00, 0x2a]))).toBe("tiff");
    expect(
      detectImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">')),
    ).toBeNull();
    expect(detectImageType(new TextEncoder().encode("<html><script>alert(1)</script>"))).toBeNull();
    expect(detectImageType(new Uint8Array())).toBeNull();
  });
});
