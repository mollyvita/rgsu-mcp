#!/usr/bin/env bash
set -euo pipefail

state="${STATE_DIRECTORY:?}/registered"
registration="${WORKER_URL:?}"$'\n'"${RELAY_ORIGIN:?}"
if [[ -f $state && $(<"$state") == "$registration" ]]; then
  exit 0
fi

host=${RELAY_ORIGIN#https://}
if ! status=$(curl -q -sS --max-time 10 --resolve "$host:443:127.0.0.1" -o /dev/null -w '%{http_code}' "$RELAY_ORIGIN/fetch") || [[ $status != 404 ]]; then
  printf 'HTTPS relay not ready (HTTP %s); not registering.\n' "${status:-000}"
  exit 0
fi

if ! status=$(curl -q -4 -sS --max-time 20 -o /dev/null -w '%{http_code}' https://my.rgsu.net/login) || [[ $status != 200 ]]; then
  printf 'RGSU not ready (HTTP %s); not registering.\n' "${status:-000}"
  exit 0
fi

if ! status=$(printf 'header = "x-relay-token: %s"\n' "${RELAY_TOKEN:?}" |
  curl -q --config - -sS --max-time 20 -o /dev/null -w '%{http_code}' \
    -H 'Content-Type: application/json' --data "{\"url\":\"${RELAY_ORIGIN:?}\"}" "${WORKER_URL:?}/relay/register") || [[ $status != 204 ]]; then
  printf 'Relay registration failed (HTTP %s); will retry.\n' "${status:-000}" >&2
  exit 1
fi

printf '%s\n' "$registration" > "$state"
printf 'Registered the VPS relay.\n'
