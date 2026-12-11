#!/usr/bin/env bash
set -euo pipefail
umask 077

if (( EUID != 0 )) || (( $# != 2 )); then
  printf 'Usage (as root): bash relay/vps-setup.sh RELAY_HOST WORKER_HTTPS_ORIGIN\n' >&2
  exit 1
fi

host=$1
worker=${2%/}
if ! [[ $host =~ ^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$ && $worker =~ ^https://([a-z0-9-]+\.)+[a-z][a-z0-9-]*$ ]]; then
  printf 'Use a DNS hostname and an HTTPS Worker origin without a path or port.\n' >&2
  exit 1
fi

read -rs -p 'Worker RELAY_TOKEN: ' token
printf '\n'
if ! [[ $token =~ ^[a-fA-F0-9]{64}$ ]]; then
  printf 'Use the Worker relay token generated with openssl rand -hex 32.\n' >&2
  exit 1
fi

if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)'; then
  printf 'Install Node.js 22 or newer before running this installer.\n' >&2
  exit 1
fi
node_bin=$(command -v node)
case "$node_bin" in
  /usr/bin/node|/usr/local/bin/node) ;;
  *) printf 'Install Node.js system-wide at /usr/bin/node or /usr/local/bin/node.\n' >&2; exit 1 ;;
esac

apt-get update
apt-get install -y --no-install-recommends ca-certificates caddy curl

source_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
install -d -m 755 /opt/rgsu-relay /etc/caddy/rgsu-relay
install -m 644 "$source_dir/relay.mjs" /opt/rgsu-relay/relay.mjs
install -m 755 "$source_dir/vps-register.sh" /opt/rgsu-relay/vps-register.sh
install -m 600 /dev/null /etc/rgsu-relay.env
printf 'RELAY_TOKEN=%s\nRELAY_ORIGIN=https://%s\nWORKER_URL=%s\n' "$token" "$host" "$worker" > /etc/rgsu-relay.env
unset token

cat > /etc/systemd/system/rgsu-relay.service <<EOF
[Unit]
Description=RGSU HTTPS relay backend
After=network-online.target
Wants=network-online.target

[Service]
DynamicUser=yes
EnvironmentFile=/etc/rgsu-relay.env
ExecStart=$node_bin /opt/rgsu-relay/relay.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/rgsu-relay-register.service <<'EOF'
[Unit]
Description=Register the VPS relay once RGSU returns HTTP 200
After=network-online.target caddy.service rgsu-relay.service
Wants=network-online.target caddy.service rgsu-relay.service

[Service]
Type=oneshot
DynamicUser=yes
StateDirectory=rgsu-relay
EnvironmentFile=/etc/rgsu-relay.env
ExecStart=/opt/rgsu-relay/vps-register.sh
EOF

cat > /etc/systemd/system/rgsu-relay-register.timer <<'EOF'
[Unit]
Description=Check RGSU reachability once an hour

[Timer]
OnActiveSec=1h
OnUnitActiveSec=1h

[Install]
WantedBy=timers.target
EOF

printf '%s {\n\treverse_proxy 127.0.0.1:8788\n}\n' "$host" > /etc/caddy/rgsu-relay/site.caddy
chmod 644 /etc/caddy/rgsu-relay/site.caddy /etc/systemd/system/rgsu-relay{,-register}.service /etc/systemd/system/rgsu-relay-register.timer
import='import /etc/caddy/rgsu-relay/site.caddy'
if ! grep -Fxq "$import" /etc/caddy/Caddyfile; then
  printf '\n%s\n' "$import" >> /etc/caddy/Caddyfile
fi
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

systemctl daemon-reload
systemctl enable rgsu-relay.service
systemctl restart rgsu-relay.service
systemctl enable --now caddy.service
systemctl reload caddy.service
systemctl enable --now rgsu-relay-register.timer
