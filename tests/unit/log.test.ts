import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "@/lib/log";

describe("log", () => {
  beforeEach(() => {
    log.clear();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    log.clear();
    vi.restoreAllMocks();
  });

  describe("levels and ring buffer", () => {
    it("records info / warn / error / debug entries with their level", () => {
      log.info("alpha");
      log.warn("beta");
      log.error("gamma");
      log.debug("delta");

      const recent = log.getRecent();
      expect(recent.map((e) => e.level)).toEqual(["info", "warn", "error", "debug"]);
      expect(recent.map((e) => e.message)).toEqual(["alpha", "beta", "gamma", "delta"]);
    });

    it("stamps each entry with a millisecond timestamp", () => {
      const before = Date.now();
      log.info("hello");
      const after = Date.now();
      const [entry] = log.getRecent();
      expect(entry.ts).toBeGreaterThanOrEqual(before);
      expect(entry.ts).toBeLessThanOrEqual(after);
    });

    it("returns a snapshot copy from getRecent (mutating it doesn't affect the buffer)", () => {
      log.info("first");
      const snapshot = log.getRecent();
      snapshot.length = 0;
      expect(log.getRecent()).toHaveLength(1);
    });

    it("clear() drops every buffered entry", () => {
      log.info("a");
      log.info("b");
      log.clear();
      expect(log.getRecent()).toEqual([]);
    });
  });

  describe("scope", () => {
    it("attaches the scope to each entry from a scoped logger", () => {
      const scoped = log.scope("Background");
      scoped.info("started");
      scoped.error("crashed");

      const recent = log.getRecent();
      expect(recent[0].scope).toBe("Background");
      expect(recent[1].scope).toBe("Background");
    });

    it("the unscoped root logger leaves `scope` undefined", () => {
      log.info("no scope");
      expect(log.getRecent()[0].scope).toBeUndefined();
    });

    it("prefixes console output with `[scope]`", () => {
      const consoleInfo = vi.spyOn(console, "log").mockImplementation(() => {});
      log.scope("Popup").info("hi");
      expect(consoleInfo).toHaveBeenCalledWith("[Popup]", "hi");
    });
  });

  describe("argument joining", () => {
    it("joins multi-arg calls with a single space", () => {
      log.info("status:", "ok", 42);
      expect(log.getRecent()[0].message).toBe("status: ok 42");
    });

    it("serializes plain objects via JSON.stringify", () => {
      log.info({ k: "v", n: 1 });
      expect(log.getRecent()[0].message).toBe('{"k":"v","n":1}');
    });

    it("serializes Errors using their stack when available", () => {
      const err = new Error("boom");
      err.stack = "Error: boom\n    at fake:1";
      log.error(err);
      expect(log.getRecent()[0].message).toContain("Error: boom");
      expect(log.getRecent()[0].message).toContain("at fake:1");
    });

    it("keeps useful fields and caps circular references before serialization", () => {
      type Cycle = { name: string; self?: Cycle };
      const obj: Cycle = { name: "root" };
      obj.self = obj;
      expect(() => log.info(obj)).not.toThrow();
      const msg = log.getRecent()[0].message;
      const entry = JSON.parse(msg);
      expect(entry.name).toBe("root");
      expect(entry.self.self.self.self.self).toBe("<REDACTED>");
    });

    it("handles bigints (native JSON.stringify would otherwise throw)", () => {
      log.info({ amount: 123n });
      expect(log.getRecent()[0].message).toBe('{"amount":"123"}');
    });

    it("renders null / undefined as readable strings", () => {
      log.info(null, undefined, true, false);
      expect(log.getRecent()[0].message).toBe("null undefined true false");
    });
  });

  describe("redaction integration", () => {
    it("scrubs sensitive substrings from string args before recording", () => {
      log.info("user paid bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq ok");
      expect(log.getRecent()[0].message).toContain("bc1…<REDACTED>");
      expect(log.getRecent()[0].message).not.toContain("bc1qar0srrr7xfkvy");
    });

    it("scrubs secret object keys from structured args", () => {
      log.info({ user: "alice", password: "hunter2" });
      const msg = log.getRecent()[0].message;
      expect(msg).toContain('"user":"alice"');
      expect(msg).toContain('"password":"<REDACTED>"');
      expect(msg).not.toContain("hunter2");
    });

    it("scrubs Error stacks containing sensitive material", () => {
      const err = new Error("paying lnbc1pjexample00pp5xy9vkqkfhxh6s9wzn0jq3vxlfvkqkfhxh");
      log.error(err);
      const msg = log.getRecent()[0].message;
      expect(msg).toContain("lnbc…<REDACTED>");
      expect(msg).not.toContain("pjexample");
    });
  });
});
