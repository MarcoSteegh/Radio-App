import { describe, it, expect, vi } from "vitest";
import {
  createMemoryStore,
  createMapStore,
  createRedisStore,
  createRateLimitStoreFromEnv,
} from "../middleware/rateLimitStore.js";
import { createRateLimiter } from "../middleware/rateLimit.js";

function mockReq(ip = "127.0.0.1") {
  return { ip, headers: {} };
}

function mockRes() {
  const res = {
    _status: 0,
    _body: null,
    status(s) {
      res._status = s;
      return res;
    },
    json(b) {
      res._body = b;
      return res;
    },
  };
  return res;
}

describe("rate limit stores", () => {
  it("memory store persists entries between get/set calls", async () => {
    const store = createMemoryStore();
    await store.set("a", { count: 1, windowStart: Date.now() }, 60000);
    expect(await store.get("a")).toMatchObject({ count: 1 });
  });

  it("memory store cleanup evicts expired windows", async () => {
    const store = createMemoryStore();
    const now = Date.now();
    await store.set("stale", { count: 3, windowStart: now - 5000 }, 100);
    await store.cleanup(100, now);
    expect(await store.get("stale")).toBeUndefined();
  });

  it("map store adapts an existing Map", async () => {
    const map = new Map();
    const store = createMapStore(map);
    await store.set("k", { count: 2, windowStart: Date.now() }, 60000);
    expect(map.get("k")).toMatchObject({ count: 2 });
  });
});

describe("createRateLimitStoreFromEnv", () => {
  it("defaults to memory when RATE_LIMIT_STORE is unset", async () => {
    const store = await createRateLimitStoreFromEnv(
      {},
      { warn: vi.fn(), info: vi.fn() },
    );
    expect(store.type).toBe("memory");
  });

  it("falls back to memory when redis is requested without REDIS_URL", async () => {
    const warn = vi.fn();
    const store = await createRateLimitStoreFromEnv(
      { RATE_LIMIT_STORE: "redis" },
      { warn, info: vi.fn() },
    );
    expect(store.type).toBe("memory");
    expect(warn).toHaveBeenCalled();
  });

  it("falls back to memory when ioredis is not installed", async () => {
    const warn = vi.fn();
    const store = await createRateLimitStoreFromEnv(
      { RATE_LIMIT_STORE: "redis", REDIS_URL: "redis://localhost:6379" },
      { warn, info: vi.fn() },
    );
    expect(store.type).toBe("memory");
    expect(warn).toHaveBeenCalled();
  });
});

describe("rate limiter over the store interface", () => {
  it("limits correctly using an async store", async () => {
    const middleware = createRateLimiter({
      store: createMemoryStore(),
      windowMs: 60000,
      maxRequests: 2,
      errorMessage: "too many",
    });
    const next = vi.fn();
    await middleware(mockReq(), mockRes(), next);
    await middleware(mockReq(), mockRes(), next);
    const res = mockRes();
    await middleware(mockReq(), res, next);
    expect(res._status).toBe(429);
    expect(res._body).toEqual({ code: "RATE_LIMITED", message: "too many" });
  });

  it("fails open when the store errors (default)", async () => {
    const failingStore = {
      type: "memory",
      get: vi.fn().mockRejectedValue(new Error("boom")),
      set: vi.fn().mockRejectedValue(new Error("boom")),
      delete: vi.fn(),
      cleanup: vi.fn(),
    };
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const middleware = createRateLimiter({
      store: failingStore,
      windowMs: 60000,
      maxRequests: 1,
    });
    const next = vi.fn();
    const res = mockRes();
    await middleware(mockReq(), res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res._status).toBe(0);
    consoleError.mockRestore();
  });

  it("counts concurrent increments without losing updates", async () => {
    const store = createMemoryStore();
    const now = Date.now();
    const results = await Promise.all(
      Array.from({ length: 25 }, () => store.increment("client", 60000, now)),
    );
    expect(Math.max(...results.map((entry) => entry.count))).toBe(25);
    expect(await store.get("client")).toMatchObject({ count: 25 });
  });

  it("resets a memory counter after the window expires", async () => {
    const store = createMemoryStore();
    const now = Date.now();
    await store.increment("client", 100, now);
    const next = await store.increment("client", 100, now + 101);
    expect(next.count).toBe(1);
  });

  it("increments Redis in one atomic script with a fixed window TTL", async () => {
    const client = {
      eval: vi.fn(async (_script, _numkeys, _key, _ttl) => [2, 58]),
    };
    const store = createRedisStore(client);
    const now = Date.now();
    const entry = await store.increment("client", 60000, now);
    expect(entry.count).toBe(2);
    expect(entry.windowStart).toBeGreaterThanOrEqual(now - 60000);
    expect(client.eval).toHaveBeenCalledTimes(1);
    const [script, numkeys, key, ttl] = client.eval.mock.calls[0];
    expect(numkeys).toBe(1);
    expect(key).toBe("radio:rl:client");
    expect(ttl).toBe("60");
    expect(script).toContain("INCR");
    expect(script).toContain("EXPIRE");
    expect(script).toContain("if count == 1");
  });

  it("drives the limiter through the atomic increment path", async () => {
    const store = createMemoryStore();
    const incrementSpy = vi.spyOn(store, "increment");
    const middleware = createRateLimiter({
      store,
      windowMs: 60000,
      maxRequests: 1,
    });
    const next = vi.fn();
    await middleware(mockReq(), mockRes(), next);
    const res = mockRes();
    await middleware(mockReq(), res, next);
    expect(incrementSpy).toHaveBeenCalledTimes(2);
    expect(res._status).toBe(429);
  });

  it("fails closed with 503 when RATE_LIMIT_FAIL_CLOSED=true", async () => {
    const failingStore = {
      type: "memory",
      get: vi.fn().mockRejectedValue(new Error("boom")),
      set: vi.fn().mockRejectedValue(new Error("boom")),
      delete: vi.fn(),
      cleanup: vi.fn(),
    };
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const middleware = createRateLimiter({
      store: failingStore,
      windowMs: 60000,
      maxRequests: 1,
      failOpen: false,
    });
    const next = vi.fn();
    const res = mockRes();
    await middleware(mockReq(), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(503);
    expect(res._body).toEqual({
      code: "RATE_LIMIT_UNAVAILABLE",
      message: "Rate limit state unavailable.",
    });
    consoleError.mockRestore();
  });
});
