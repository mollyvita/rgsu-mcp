#!/usr/bin/env bash
set -euo pipefail
umask 077

config="$HOME/.rgsu-relay.env"
if [[ ! -f $config ]]; then
  printf 'Missing %s. Run termux-setup.sh first.\n' "$config" >&2
  exit 1
fi
chmod 600 "$config"
# shellcheck source=/dev/null
source "$config"
: "${WORKER_URL:?Set WORKER_URL in the relay config}"
: "${RELAY_TOKEN:?Set RELAY_TOKEN in the relay config}"
export WORKER_URL RELAY_TOKEN RELAY_PORT="${RELAY_PORT:-8788}"

if [[ ! $RELAY_PORT =~ ^[1-9][0-9]{0,4}$ ]] || (( RELAY_PORT > 65535 )); then
  printf 'RELAY_PORT must be between 1 and 65535.\n' >&2
  exit 1
fi

app_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
tunnel_log=$(mktemp)
relay_pid=
ssh_pid=
wake_lock=

stop_tunnel() {
  if [[ -n $ssh_pid ]]; then
    kill "$ssh_pid" 2>/dev/null || :
    wait "$ssh_pid" 2>/dev/null || :
    ssh_pid=
  fi
}

cleanup() {
  stop_tunnel
  if [[ -n $relay_pid ]]; then
    kill "$relay_pid" 2>/dev/null || :
    wait "$relay_pid" 2>/dev/null || :
  fi
  if [[ -n $wake_lock ]]; then
    termux-wake-unlock || :
  fi
  rm -f "$tunnel_log"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if command -v termux-wake-lock >/dev/null 2>&1 && command -v termux-wake-unlock >/dev/null 2>&1 && termux-wake-lock; then
  wake_lock=1
fi

relay_running() {
  kill -0 "$relay_pid" 2>/dev/null
}

tunnel_running() {
  kill -0 "$ssh_pid" 2>/dev/null && relay_running
}

find_url() {
  local provider=$1 line candidate
  while IFS= read -r line || [[ -n $line ]]; do
    while [[ $line =~ https://[[:alnum:].-]+ ]]; do
      candidate=${BASH_REMATCH[0]%.}
      line=${line#*"${BASH_REMATCH[0]}"}
      case "$provider $candidate" in
        serveo\ https://*.serveousercontent.com|serveo\ https://*.serveo.net|pinggy\ https://*.free.pinggy.net|pinggy\ https://*.free.pinggy.link)
          printf '%s\n' "$candidate"
          return
          ;;
      esac
    done
  done < "$tunnel_log"
  return 1
}

register() {
  node --input-type=module - "$1" <<'NODE'
const worker = new URL(process.env.WORKER_URL);
if (worker.protocol !== "https:" || worker.username || worker.password) {
  console.error("WORKER_URL must be an HTTPS URL");
  process.exit(1);
}
try {
  const response = await fetch(new URL("/relay/register", worker), {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json", "X-Relay-Token": process.env.RELAY_TOKEN },
    body: JSON.stringify({ url: process.argv[2] }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    console.error("Worker registration failed (HTTP %d)", response.status);
    process.exitCode = 1;
  }
  await response.body?.cancel();
} catch {
  console.error("Could not reach the Worker to register the tunnel");
  process.exitCode = 1;
}
NODE
}

run_tunnel() {
  local provider=$1 tunnel_url= attempt
  shift
  printf 'Connecting via %s…\n' "$provider"
  ssh -nT -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 \
    -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
    "$@" > "$tunnel_log" 2>&1 &
  ssh_pid=$!

  for ((attempt=0; attempt<25; attempt++)); do
    if ! tunnel_running; then break; fi
    if tunnel_url=$(find_url "$provider"); then break; fi
    sleep 1
  done
  if [[ -n $tunnel_url ]]; then
    for ((attempt=0; attempt<3; attempt++)); do
      if ! tunnel_running; then break; fi
      if register "$tunnel_url"; then
        printf 'Registered %s tunnel.\n' "$provider"
        while tunnel_running; do sleep 1; done
        stop_tunnel
        printf '%s disconnected.\n' "$provider"
        return
      fi
      sleep 3
    done
  fi
  stop_tunnel
  printf '%s tunnel unavailable.\n' "$provider" >&2
}

while :; do
  node "$app_dir/relay.mjs" &
  relay_pid=$!
  while relay_running; do
    run_tunnel serveo -R "80:127.0.0.1:$RELAY_PORT" serveo.net
    if ! relay_running; then break; fi
    run_tunnel pinggy -p 443 -R "0:127.0.0.1:$RELAY_PORT" a.pinggy.io
    if ! relay_running; then break; fi
    sleep 5
  done
  wait "$relay_pid" 2>/dev/null || :
  relay_pid=
  printf 'The local relay stopped; restarting in 5 seconds.\n' >&2
  sleep 5
done
