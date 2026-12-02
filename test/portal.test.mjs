import assert from "node:assert/strict";
import test from "node:test";
import { RelayPortal } from "../src/portal.ts";

test("logs in with Laravel CSRF, updates cookies, and drops stale encoding headers", async () => {
  const calls = [];
  const replies = [
    { status: 200, body: '<form action="/login"><input name="_token" value="example&amp;csrf"><input name="password"></form>',
      setCookie: ["csrf=example; Path=/; Secure", "portal=old; Path=/; Secure"] },
    { status: 302, body: "", headers: { location: "https://my.rgsu.net" },
      setCookie: ["portal=fresh; Path=/; Secure; HttpOnly"] },
    { status: 200, body: "Расписание", headers: { "Content-Encoding": "gzip", "Content-Length": "123", "Content-Type": "text/html" } },
  ];
  const portal = new RelayPortal({ RELAY_URL: "https://test.example", RELAY_TOKEN: "test-token" }, async (url, init) => {
    assert.equal(url.href, "https://test.example/fetch");
    assert.equal(init.headers["X-Relay-Token"], "test-token");
    assert.equal(init.redirect, "manual");
    calls.push(JSON.parse(init.body));
    const reply = replies.shift();
    return Response.json({ headers: {}, setCookie: [], ...reply, body: Buffer.from(reply.body).toString("base64") });
  });
  await portal.login("fixture@example.edu", "тест&123");
  const res = await portal.get("/");
  assert.equal(res.text(), "Расписание");
  assert.equal(res.headers.get("content-encoding"), null);
  assert.equal(res.headers.get("content-length"), null);
  assert.equal(res.headers.get("content-type"), "text/html");
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[1].method, "POST");
  assert.match(calls[1].headers.cookie, /portal=old/);
  const form = new URLSearchParams(Buffer.from(calls[1].body, "base64").toString());
  assert.deepEqual(Object.fromEntries(form), { _token: "example&csrf", login: "fixture@example.edu", password: "тест&123" });
  assert.match(calls[2].headers.cookie, /portal=fresh/);
});

test("never follows a portal redirect to another host", async () => {
  let calls = 0;
  const portal = new RelayPortal({ RELAY_URL: "https://test.example", RELAY_TOKEN: "test-token" }, async () => {
    calls++;
    return Response.json({ status: 302, headers: { location: "https://other.example/private" }, body: "", setCookie: [] });
  });
  await assert.rejects(portal.get("/"), /Unexpected RGSU destination/);
  assert.equal(calls, 1);
});
