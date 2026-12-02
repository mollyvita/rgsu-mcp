import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createRelay } from "./relay.mjs";

const token = "test-token";
const login = { url: "https://my.rgsu.net/login", method: "GET", headers: {}, body: null };

async function start(t, upstreamFetch) {
  const server = createRelay(token, upstreamFetch).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return (body, key = token) => fetch(`http://127.0.0.1:${server.address().port}/fetch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-relay-token": key },
    body: JSON.stringify(body),
  });
}

test("blocks unauthorized requests and non-RGSU URLs without fetching them", async (t) => {
  const call = await start(t, () => assert.fail("unexpected upstream request"));
  assert.equal((await call(login, "wrong")).status, 404);
  for (const url of ["https://my.rgsu.net.example/login", "http://my.rgsu.net/login", "https://127.0.0.1/", "https://my.rgsu.net:8443/"]) {
    assert.equal((await call({ ...login, url })).status, 400);
  }
});

test("preserves manual redirects, multiple cookies, and login form bytes", async (t) => {
  const form = "login=example&password=test-fixture";
  const call = await start(t, (url, options) => {
    assert.equal(url.href, login.url);
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.get("cookie"), "session=test");
    assert.equal(options.headers.get("x-relay-token"), null);
    assert.equal(options.body.toString(), form);
    const headers = new Headers({ Location: "/", "Content-Encoding": "gzip", "Content-Length": "123" });
    headers.append("Set-Cookie", "csrf=test; Path=/");
    headers.append("Set-Cookie", "session=updated; Path=/; HttpOnly");
    return new Response("redirect preview", { status: 302, headers });
  });
  const response = await call({
    ...login, method: "POST",
    headers: { Cookie: "session=test", "x-relay-token": "ignored" },
    body: Buffer.from(form).toString("base64"),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: 302,
    headers: { location: "/", "content-type": "text/plain;charset=UTF-8" },
    setCookie: ["csrf=test; Path=/", "session=updated; Path=/; HttpOnly"],
    body: Buffer.from("redirect preview").toString("base64"),
  });
});
