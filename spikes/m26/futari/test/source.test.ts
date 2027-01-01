import { describe, expect, test } from "vitest";
import { normalizeSource, sourceOf } from "../src/source.ts";

describe("接続元", () => {
  test("IPv4 はそのまま、IPv4 を IPv6 の形にしたものは IPv4 にそろえる", () => {
    expect(normalizeSource("203.0.113.5")).toBe("203.0.113.5");
    expect(normalizeSource("::ffff:203.0.113.5")).toBe("203.0.113.5");
    expect(normalizeSource("::ffff:cb00:7105")).toBe("203.0.113.5");
  });
  test("IPv6 は先頭64ビット。書き方の違いはそろえる", () => {
    const expected = "2001:db8:0:1/64";
    for (const ip of ["2001:db8:0:1::1", "2001:0DB8:0000:0001:ffff:ffff:ffff:ffff", "2001:db8::1:0:0:0:5", "2001:db8:0:1:0:0:192.0.2.1"]) {
      expect(normalizeSource(ip)).toBe(expected);
    }
    expect(normalizeSource("2001:db8:0:2::1")).not.toBe(expected);
    expect(normalizeSource("::1")).toBe("0:0:0:0/64");
  });
  test("CF-Connecting-IP だけを読む", () => {
    const headers = { "X-Forwarded-For": "192.0.2.1", "X-Real-IP": "192.0.2.2", "True-Client-IP": "192.0.2.3" };
    expect(sourceOf(new Request("http://x/", { headers }))).toBe("unknown");
    expect(sourceOf(new Request("http://x/", { headers: { ...headers, "CF-Connecting-IP": "192.0.2.9" } }))).toBe("192.0.2.9");
  });
});
