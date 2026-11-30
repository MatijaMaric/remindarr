import { describe, it, expect } from "bun:test";
import { bunClientAddress } from "./client-address";

describe("bunClientAddress", () => {
  describe("peer handling", () => {
    it("returns 'anonymous' when the peer is missing", () => {
      expect(bunClientAddress(undefined, undefined)).toBe("anonymous");
    });

    it("returns 'anonymous' when the peer is not an IP", () => {
      expect(bunClientAddress("not-an-ip", "203.0.113.4", ["not-an-ip"])).toBe(
        "anonymous",
      );
    });

    it("returns an untrusted IPv4 peer as-is and ignores X-Forwarded-For", () => {
      expect(bunClientAddress("198.51.100.7", "203.0.113.4")).toBe(
        "198.51.100.7",
      );
    });

    it("returns an untrusted IPv6 peer as-is", () => {
      expect(bunClientAddress("2001:db8::1", "203.0.113.4")).toBe(
        "2001:db8::1",
      );
    });

    it("unwraps an IPv4-mapped IPv6 peer", () => {
      expect(bunClientAddress("::ffff:198.51.100.7", undefined)).toBe(
        "198.51.100.7",
      );
    });

    it("keeps a non-IPv4 '::ffff:' address intact", () => {
      expect(bunClientAddress("::ffff:1", undefined)).toBe("::ffff:1");
    });
  });

  describe("trusted proxies", () => {
    it("returns the trusted peer when no forwarded header is present", () => {
      expect(bunClientAddress("127.0.0.1", undefined, ["127.0.0.1"])).toBe(
        "127.0.0.1",
      );
    });

    it("matches trusted proxies configured in IPv4-mapped form", () => {
      expect(
        bunClientAddress("127.0.0.1", "203.0.113.4", ["::ffff:127.0.0.1"]),
      ).toBe("203.0.113.4");
    });

    it("stops at the first untrusted hop so spoofed left entries are ignored", () => {
      expect(
        bunClientAddress("127.0.0.1", "6.6.6.6, 203.0.113.4, 10.0.0.1", [
          "127.0.0.1",
          "10.0.0.1",
        ]),
      ).toBe("203.0.113.4");
    });

    it("returns the leftmost hop when every hop is trusted", () => {
      expect(
        bunClientAddress("127.0.0.1", "10.0.0.2, 10.0.0.1", [
          "127.0.0.1",
          "10.0.0.1",
          "10.0.0.2",
        ]),
      ).toBe("10.0.0.2");
    });

    it("tolerates whitespace around forwarded entries", () => {
      expect(
        bunClientAddress("127.0.0.1", "  203.0.113.4  ", ["127.0.0.1"]),
      ).toBe("203.0.113.4");
    });

    it("falls back to the peer when any forwarded entry is not an IP", () => {
      expect(
        bunClientAddress("127.0.0.1", "203.0.113.4, unknown", ["127.0.0.1"]),
      ).toBe("127.0.0.1");
    });

    it("falls back to the peer when the forwarded chain has an empty entry", () => {
      expect(bunClientAddress("127.0.0.1", "203.0.113.4,", ["127.0.0.1"])).toBe(
        "127.0.0.1",
      );
    });

    it("unwraps IPv4-mapped hops in the forwarded chain", () => {
      expect(
        bunClientAddress("127.0.0.1", "::ffff:203.0.113.4", ["127.0.0.1"]),
      ).toBe("203.0.113.4");
    });
  });
});
