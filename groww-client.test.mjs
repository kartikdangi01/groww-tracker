import test from "node:test";
import assert from "node:assert/strict";
import { Groww, totp } from "./groww-client.mjs";

const day = "2026-12-29";
const env = {
  GROWW_TOTP_TOKEN: "test-key", GROWW_TOTP_SECRET: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
};
const read = "/v1/holdings/user";
const quote = "/v1/live-data/quote";
const auth = "/v1/token/api/access";

test("matches the documented TOTP algorithm and six-digit formatting", async () => {
  assert.equal(await totp(env.GROWW_TOTP_SECRET, 59_000, 8), "94287082");
  assert.equal(await totp(env.GROWW_TOTP_SECRET, 59_000), "287082");
});

test("only the token exchange uses POST and concurrent rejected reads share a renewal", async t => {
  const cache = new Map();
  const storage = { get: async key => cache.get(key), put: async (key, value) => cache.set(key, value) };
  const calls = [];
  let tokenCounter = 0;
  let revoked = "";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const parsed = new URL(url);
    const bearer = init.headers.Authorization;
    assert.equal(parsed.origin, "https://api.groww.in");
    assert.equal(init.redirect, "error");
    calls.push([init.method, parsed.pathname]);
    if (init.method === "POST") {
      assert.equal(parsed.pathname, auth);
      assert.equal(bearer, "Bearer test-key");
      const command = JSON.parse(init.body);
      assert.equal(command.key_type, "totp");
      assert.match(command.totp, /^\d{6}$/);
      return Response.json({ token: "token-" + ++tokenCounter, isActive: true });
    }
    assert.equal(init.method, "GET");
    assert.ok([read, quote].includes(parsed.pathname));
    if (bearer === "Bearer " + revoked) return new Response(null, { status: 401 });
    return Response.json({ status: "SUCCESS", payload: {} });
  });

  const client = new Groww(env, storage, day);
  await Promise.all([client.get(read, {}), client.get(quote, {})]);
  assert.equal(tokenCounter, 1);
  revoked = "token-1";
  await Promise.all([client.get(read, {}), client.get(quote, {})]);
  assert.equal(tokenCounter, 2);
  await new Groww(env, storage, day).get(read, {});
  assert.equal(tokenCounter, 2);
  await new Groww(env, storage, "2026-12-30").get(read, {});
  assert.equal(tokenCounter, 3);

  const before = calls.length;
  await assert.rejects(client.get("/v1/order/create", {}), /Unsupported/);
  await assert.rejects(client.get("https://api.groww.in/v1/order/cancel", {}), /Unsupported/);
  assert.equal(calls.length, before);
  assert.ok(calls.filter(([method]) => method === "POST").every(([, path]) => path === auth));
});

