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
    writeFile(join(root, "termux-wake-lock"), '#!/usr/bin/env bash\nprintf "lock\\n" >> "$HOME/wake-log"\n', { mode: 0o700 }),
    writeFile(join(root, "termux-wake-unlock"), '#!/usr/bin/env bash\nprintf "unlock\\n" >> "$HOME/wake-log"\n', { mode: 0o700 }),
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
        assert.equal(await readFile(join(root, "wake-log"), "utf8"), "lock\n");
        child.kill("SIGTERM");
        assert.deepEqual(await exited, [143, null]);
        assert.equal(await readFile(join(root, "wake-log"), "utf8"), "lock\nunlock\n");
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

test("replaces the registered tunnel when the local relay exits", { timeout: 20_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rgsu-relay-restart-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all([
    writeFile(join(root, ".rgsu-relay.env"), "WORKER_URL=https://worker.example\nRELAY_TOKEN=relay-fixture\n", { mode: 0o600 }),
    writeFile(join(root, "ssh"), `#!/usr/bin/env bash
printf '%s\\n' "$$" >> "$HOME/tunnels"
printf 'Forwarding HTTP traffic from https://tunnel-%s.serveousercontent.com\\n' "$$"
exec sleep 30
`, { mode: 0o700 }),
    writeFile(join(root, "node"), `#!/usr/bin/env bash
if [[ $1 == --input-type=module ]]; then
  cat >/dev/null
  printf '%s\\n' "$3" >> "$HOME/registrations"
  exit
fi
printf '%s\\n' "$$" >> "$HOME/relays"
exec sleep 30
`, { mode: 0o700 }),
  ]);
  const child = spawn("bash", [fileURLToPath(new URL("./run.sh", import.meta.url))], {
    env: { ...process.env, HOME: root, PATH: `${root}:${process.env.PATH}` },
    detached: true, stdio: "ignore",
  });
  const exited = once(child, "exit");
  const entries = async (name, count) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const values = (await readFile(join(root, name), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
      if (values.length >= count) return values;
      await wait(100);
    }
    assert.fail(`Timed out waiting for ${count} entries in ${name}`);
  };
  try {
    await entries("registrations", 1);
    const [relay] = await entries("relays", 1);
    process.kill(Number(relay), "SIGKILL");
    const registrations = await entries("registrations", 2);
    const [oldTunnel, newTunnel] = await entries("tunnels", 2);
    const relays = await entries("relays", 2);
    assert.notEqual(relays[0], relays[1]);
    assert.deepEqual(registrations, [oldTunnel, newTunnel].map((pid) => `https://tunnel-${pid}.serveousercontent.com`));
    assert.throws(() => process.kill(Number(oldTunnel), 0), { code: "ESRCH" });
  } finally {
    if (child.exitCode === null) {
      try { process.kill(-child.pid, "SIGTERM"); } catch {}
      await exited;
    }
  }
});
