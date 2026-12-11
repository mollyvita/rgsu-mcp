import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);

test("VPS registration waits for HTTPS and RGSU, retries a rejected POST and stops after HTTP 204", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rgsu-vps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "curl"), `#!/usr/bin/env bash
set -eu
for url in "$@"; do :; done
case "$url" in
  https://vps.example/fetch)
    [[ " $* " == *" --resolve vps.example:443:127.0.0.1 "* ]]
    printf '%s' "$HTTPS_STATUS"
    ;;
  https://my.rgsu.net/login)
    [[ " $* " == *" -4 "* && " $* " == *" --max-time 20 "* ]]
    printf '%s' "$PORTAL_STATUS"
    [[ $PORTAL_STATUS != 000 ]] || exit 28
    ;;
  "\${WORKER_URL}/relay/register")
    [[ " $* " == *' --data {"url":"https://vps.example"} '* && " $* " != *relay-fixture* ]]
    [[ $(< /dev/stdin) == 'header = "x-relay-token: relay-fixture"' ]]
    printf 'POST\\n' >> "$STATE_DIRECTORY/requests"
    printf '%s' "$REGISTRATION_STATUS"
    ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });

  const script = fileURLToPath(new URL("./vps-register.sh", import.meta.url));
  const run = (httpsStatus, portalStatus, registrationStatus, workerUrl = "https://worker.example") => exec("bash", [script], {
    env: {
      ...process.env, PATH: `${root}:${process.env.PATH}`, STATE_DIRECTORY: root,
      RELAY_TOKEN: "relay-fixture", RELAY_ORIGIN: "https://vps.example", WORKER_URL: workerUrl,
      HTTPS_STATUS: httpsStatus, PORTAL_STATUS: portalStatus, REGISTRATION_STATUS: registrationStatus,
    },
  });

  assert.match((await run("502", "200", "204")).stdout, /HTTPS relay not ready/);
  assert.match((await run("404", "000", "204")).stdout, /RGSU not ready/);
  await assert.rejects(readFile(join(root, "requests")), { code: "ENOENT" });
  await assert.rejects(run("404", "200", "503"), { stderr: /registration failed/ });
  await assert.rejects(readFile(join(root, "registered")), { code: "ENOENT" });
  assert.match((await run("404", "200", "204")).stdout, /Registered the VPS relay/);
  assert.equal((await run("404", "200", "204")).stdout, "");
  assert.equal(await readFile(join(root, "registered"), "utf8"), "https://worker.example\nhttps://vps.example\n");
  const newWorker = "https://another-worker.example";
  assert.match((await run("404", "200", "204", newWorker)).stdout, /Registered the VPS relay/);
  assert.equal((await run("404", "200", "204", newWorker)).stdout, "");
  assert.equal(await readFile(join(root, "registered"), "utf8"), `${newWorker}\nhttps://vps.example\n`);
  assert.equal(await readFile(join(root, "requests"), "utf8"), "POST\nPOST\nPOST\n");
});
