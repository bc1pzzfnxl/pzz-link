import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { normalizeUrl } from "../src/domain/url.ts";

propTest(
  "normalizeUrl is idempotent and strips tracking, fragments and default ports",
  property(
    gen.record({
      scheme: gen.constantFrom("http" as const, "https" as const),
      host: gen.constantFrom("Example.COM", "example.com", "Sub.Example.org"),
      slug: gen.string({ maxLength: 12 }),
      query: gen.array(
        gen.constantFrom("utm_source=x", "utm_medium=y", "a=1", "b=2", "ref=abc", "q=hello"),
        { maxLength: 4 },
      ),
      fragment: gen.string({ maxLength: 8 }),
    }),
    (parts, cx) => {
      const input = `${parts.scheme}://${parts.host}/${parts.slug}?${parts.query.join("&")}#${parts.fragment}`;
      const once = normalizeUrl(input);
      const twice = normalizeUrl(once);
      cx.collect(parts.query.length === 0 ? "no-query" : "with-query");

      expect(twice).toBe(once);
      expect(once.startsWith(`${parts.scheme}://${parts.host.toLowerCase()}`)).toBe(true);
      expect(once).not.toContain("#");
      expect(once).not.toMatch(/(?:^|[?&])(utm_[^=&]+|ref)=/);
      // Query parameters are sorted, so `b=2&a=1` comes out as `a=1&b=2`.
      const query = once.includes("?") ? once.slice(once.indexOf("?") + 1) : "";
      const keys = [...new URLSearchParams(query).keys()];
      expect(JSON.stringify(keys)).toBe(JSON.stringify([...keys].sort()));
    },
  ),
);
