#!/usr/bin/env bash
set -euo pipefail
umask 077

pkg install -y nodejs openssh
source_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
app_dir="$HOME/.rgsu-relay"
config="$HOME/.rgsu-relay.env"
mkdir -p "$app_dir"
install -m 600 "$source_dir/relay.mjs" "$app_dir/relay.mjs"
install -m 700 "$source_dir/run.sh" "$app_dir/run.sh"

if [[ ! -f $config ]]; then
  read -r -p "Worker HTTPS URL: " worker_url
  read -r -s -p "Relay token: " relay_token
  printf '\n'
  if [[ -z $worker_url || -z $relay_token ]]; then
    printf 'Worker URL and relay token are required.\n' >&2
    exit 1
  fi
  printf 'WORKER_URL=%q\nRELAY_TOKEN=%q\n' "$worker_url" "$relay_token" > "$config"
fi
chmod 600 "$config"

termux-wake-lock
printf 'Relay installed. Start it with: bash %q\n' "$app_dir/run.sh"
