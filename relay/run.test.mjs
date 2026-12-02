import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("falls back to Pinggy and registers a new Serveo URL after disconnect", { timeout: 20_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rgsu-relay-test-"));
  const registrationLog = join(root, "registrations");
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all([
    writeFile(join(root, ".rgsu-relay.env"), "WORKER_URL=https://worker.example\nRELAY_TOKEN=relay-fixture\nRELAY_PORT=18788\n", { mode: 0o600 }),
    writeFile(join(root, "ssh"), `#!/usr/bin/env bash
for host in "$@"; do :; done
case "$host" in
  serveo.net)
    [[ " $* " == *" -R 80:127.0.0.1:18788 "* ]] || exit 1
    printf 'Help: https://serveo.net\\n'
    if [[ ! -e "$HOME/serveo-attempted" ]]; then
      touch "$HOME/serveo-attempted"
      exit 1
    fi
    printf 'Forwarding HTTP traffic from https://rotated.serveousercontent.com\\n'
    exec sleep 30
    ;;
  a.pinggy.io)
    [[ " $* " == *" -p 443 -R 0:127.0.0.1:18788 "* ]] || exit 1
    printf 'Help: https://pinggy.io URL: https://fallback.free.pinggy.net\\n'
    exec sleep 3
    ;;
esac
`, { mode: 0o700 }),
    writeFile(join(root, "node"), `#!/usr/bin/env bash
if [[ $1 == --input-type=module ]]; then
  [[ $WORKER_URL == https://worker.example && $RELAY_TOKEN == relay-fixture ]] || exit 1
  cat >/dev/null
  printf '%s\\n' "$3" >> "$HOME/registrations"
  exit
fi
exec sleep 30
`, { mode: 0o700 }),
  ]);
  const child = spawn("bash", [fileURLToPath(new URL("./run.sh", import.meta.url))], {
    env: { ...process.env, HOME: root, PATH: `${root}:${process.env.PATH}` },
    detached: true, stdio: "ignore",
  });
  const exited = once(child, "exit");
  try {
    for (let attempt = 0; attempt < 120; attempt++) {
      const entries = (await readFile(registrationLog, "utf8").catch(() => "")).trim().split("\n");
      if (entries.length >= 2) {
        assert.deepEqual(entries, ["https://fallback.free.pinggy.net", "https://rotated.serveousercontent.com"]);
        return;
      }
      await wait(100);
    }
    assert.fail("Timed out waiting for the runner to register both tunnel URLs");
  } finally {
    if (child.exitCode === null) {
      try { process.kill(-child.pid, "SIGTERM"); } catch {}
      await exited;
    }
  }
});
