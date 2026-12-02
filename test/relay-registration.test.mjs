import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import test from "node:test";
import worker from "../src/index.ts";
import { withPortal } from "../src/portal.ts";

test("authenticates relay registration and switches the Worker to the new origin", async (t) => {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", { configurable: true, value: timingSafeEqual });
  t.after(() => { delete crypto.subtle.timingSafeEqual; });
  let stored;
  const env = {
    RELAY_TOKEN: "relay-fixture",
    MCP_AUTH_TOKEN: "mcp-fixture",
    RGSU_LOGIN: "login-fixture",
    RGSU_PASSWORD: "password-fixture",
    RELAY_URL: "https://fallback.example",
    RELAY_KV: {
      get: async key => { assert.equal(key, "active-relay-url"); return stored ?? null; },
      put: async (key, value) => { assert.equal(key, "active-relay-url"); stored = value; },
    },
  };
  function register(url, token = env.RELAY_TOKEN, method = "POST", body = JSON.stringify({ url })) {
    return worker.fetch(new Request("http://localhost/relay/register", {
      method, headers: { "X-Relay-Token": token, "Content-Type": "application/json" },
      ...(method === "POST" && { body }),
    }), env);
  }
  assert.equal((await register("https://first.example", "mcp-fixture")).status, 401);
  assert.equal((await register("https://first.example", env.RELAY_TOKEN, "GET")).status, 405);
  assert.equal((await register("https://first.example", env.RELAY_TOKEN, "POST", "not JSON")).status, 400);
  for (const url of ["http://first.example", "https://user@first.example/", "https://first.example/other", "https://127.0.0.1", null]) {
    assert.equal((await register(url)).status, 400);
  }
  assert.equal(stored, undefined);

  const hosts = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    hosts.push(url.host);
    const request = JSON.parse(init.body);
    const loginPage = '<form action="/login"><input name="_token" value="csrf"><input name="password"></form>';
    const body = request.url.endsWith("/login") && request.method === "GET" ? loginPage : "";
    const reply = request.method === "POST" ? { status: 302, headers: { location: "/" } } : { status: 200, headers: {} };
    return Response.json({ ...reply, setCookie: [], body: Buffer.from(body).toString("base64") });
  });
  await withPortal(env, portal => portal.get("/student/profile"));
  assert.deepEqual(hosts, Array(3).fill("fallback.example"));
  assert.equal((await register("https://first.example/")).status, 204);
  assert.equal(stored, "https://first.example");
  await withPortal(env, portal => portal.get("/student/profile"));
  assert.deepEqual(hosts.slice(-3), Array(3).fill("first.example"));
  assert.equal((await register("https://second.example")).status, 204);
  await withPortal(env, portal => portal.get("/student/profile"));
  assert.deepEqual(hosts.slice(-3), Array(3).fill("second.example"));
});
