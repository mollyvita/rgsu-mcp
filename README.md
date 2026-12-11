# RGSU MCP

A read-only MCP server for `my.rgsu.net`. The Cloudflare Worker exposes stateless Streamable HTTP at `/mcp`. It logs into RGSU with Laravel's CSRF form and keeps a cookie jar in Worker memory. Direct requests from the tested Cloudflare Worker timed out, so the server uses the relay described below.

## Run the Worker

Install Node.js 22 or later and run `npm ci`. Set these Worker bindings for Wrangler:

| Binding | Purpose |
| --- | --- |
| `RELAY_KV` | Workers KV namespace for the phone's current tunnel URL; Wrangler provisions the binding on first deploy |
| `RELAY_URL` | Optional HTTPS fallback when no URL is registered, e.g. `https://rgsu-relay.example.com` |
| `RELAY_TOKEN` | Shared token for the relay |
| `RGSU_LOGIN`, `RGSU_PASSWORD` | Portal credentials; use temporary local bindings when these are session-only |
| `MCP_AUTH_TOKEN` | Independent bearer token required for all MCP requests, including local requests |

For local development, run `npm run dev` with those bindings. Wrangler can read them from your shell with `CLOUDFLARE_INCLUDE_PROCESS_ENV=true`; only use that option in a shell containing no unrelated sensitive variables. Connect your MCP client to `http://127.0.0.1:8787/mcp` with `Authorization: Bearer <MCP_AUTH_TOKEN>`. For Cloudflare deployment, supply private bindings as Worker secrets **only if you want to persist those values**; no production secrets or deployment are needed to run the tests. Never commit credentials or tokens.

```bash
npm test
npm run typecheck
npx wrangler deploy --dry-run --outdir dist
```

## Tools

| Tools | Portal sources |
| --- | --- |
| `get_schedule` | `GET /schedule` for CSRF; read-only `POST /schedule?startDate=YYYY-MM-DD&mode=day\|week\|month` for lessons |
| `search_teachers`, `get_teacher_schedule` | `GET /schedule/teachers?q=...`; teacher schedule at `/schedule/teachers/{id}` |
| `list_disciplines`, `get_attendance`, `get_absences` | `GET /disciplines-active` and `GET /study/journal?discipline_id=...`; only explicit “Не был” marks count as missed classes. Totals cover active disciplines and are paginated if needed. |
| `get_grades`, `get_study_section` | `GET /grades/get/`, `/disciplines-active`, `/disciplines-passed`, `/academ-debts`, `/schedule-educational-process`, `/gia`, `/study/chat` |
| `get_profile`, `get_notifications`, `get_payments` | `GET /student/profile`, `/notification`, `/student/payment` |
| `get_documents` | `GET /request/document`, `/request/log`, `/certificate`; reads ID and record book previews on `/student/profile` without downloading PDFs |
| `get_student_service` | `GET /dormitory`, `/scholarship`, `/portfolio`, `/briefing`, `/check-list`, `/military`, `/committee`, `/instructions`, `/my-articles`, `/science-library`, `/employment` |

The tools do not submit document requests, mark notifications as read, make payments or generate SDO single-sign-on tokens. The account used to verify the portal did not return a grades list with populated rows, and standalone PDF exports could not be verified through the tunnel.

## Relay

The relay runs on a device that can open `https://my.rgsu.net/` directly. The Node server only listens on loopback; a reverse tunnel or a VPS reverse proxy provides HTTPS for the Worker to reach it. It does not store portal passwords, cookies or responses. Access to the relay requires a separate, randomly generated token.

### VPS (Debian/Ubuntu with systemd)

1. Install [Node.js LTS](https://nodejs.org/en/download) (22 or newer) system-wide at `/usr/bin/node` or `/usr/local/bin/node`. A PTY is needed for the token prompt when installing over SSH.
2. Point a hostname at the VPS or use `<IPv4-with-dashes>.sslip.io`. Allow inbound TCP 80 and 443 for Caddy and certificate issuance, plus your SSH port for administration. Do not open 8788; the relay listens only on `127.0.0.1:8788`.
3. From the checkout on the VPS, run the installer as root and enter the **existing** Worker `RELAY_TOKEN` when prompted. It installs Caddy and the systemd units. Only the relay token is stored on the VPS, in root-owned `/etc/rgsu-relay.env` (mode `600`).

```bash
sudo bash relay/vps-setup.sh '<VPS hostname>' 'https://<Worker hostname>'
```

The installer does not change the Worker immediately. The hourly timer registers the VPS after RGSU's IPv4 `/login` returns HTTP 200 and the local Caddy HTTPS check succeeds. After receiving HTTP 204 from the Worker, it records the successful registration locally and stops posting for that Worker and relay URL. Stop any old relay runner once the VPS takes over so that it doesn't overwrite the KV registration on reconnect.

```bash
systemctl list-timers rgsu-relay-register.timer
sudo journalctl -u rgsu-relay-register.service
curl -sS -o /dev/null -w '%{http_code}\n' 'https://<VPS hostname>/fetch' # 404 without a token
```

### Android (Termux)

1. Install **Termux** from F-Droid. Exempt it from battery optimization in Android settings, and make sure the phone can open `my.rgsu.net`.
2. Copy the repository's `relay/` directory to Termux (or clone the repository there). From the checkout, run `bash relay/termux-setup.sh`. Enter the deployed Worker HTTPS URL and its `RELAY_TOKEN`. The installer saves these in `~/.rgsu-relay.env` (mode `600`); no portal credentials go on the phone.
3. Run `bash ~/.rgsu-relay/run.sh`. It starts the relay on port `8788`, tries Serveo and then Pinggy, and registers the HTTPS URL with the Worker whenever a tunnel connects. Leave it running. Free tunnels can disconnect or change hostname; KV updates may take around a minute to propagate.
4. To start automatically at boot, install and open **Termux:Boot** from the same source. Exempt it from battery optimization too, then create `~/.termux/boot/20-rgsu-relay` with the following contents and run `chmod 700 ~/.termux/boot/20-rgsu-relay`:

```bash
#!/data/data/com.termux/files/usr/bin/bash
exec bash "$HOME/.rgsu-relay/run.sh"
```

The phone registers with `POST /relay/register` using `x-relay-token` and a JSON body `{"url":"https://<tunnel-host>"}`. The Worker saves that origin in KV and prefers it over `RELAY_URL`. Keep the relay token private: it authorizes changing the destination used to reach RGSU. The tunnel provider terminates TLS and can see portal traffic, so use only a provider you trust.

### Manual relay setup

Install Node.js 22 or later and an SSH client. On macOS, SSH is built in; install Node with `brew install node` if needed.

On the device that will run the relay, enter a strong shared token (for example, generated by `openssl rand -hex 32`) without saving it in shell history. From the checkout:

```bash
printf 'Relay token: '
stty -echo
IFS= read -r RELAY_TOKEN
stty echo
printf '\n'
export RELAY_TOKEN
node relay/relay.mjs
```

The default port is `8788`; set `RELAY_PORT` to change it.

### Reverse SSH tunnel

Some Russian ISPs block the Cloudflare Tunnel edge on port 7844. In that case, use a reverse SSH tunnel over port 22. For example, in a second terminal on the relay device:

```bash
ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -R 80:127.0.0.1:8788 nokey@localhost.run
```

For a manual tunnel, configure its HTTPS URL in `RELAY_URL` or send it to `/relay/register`. Keep SSH connected. If the hostname rotates, register the new address; an old registration takes precedence over the env fallback.

If localhost.run is rate-limited, try Serveo or Pinggy instead:

```bash
# Serveo
ssh -NT -o ServerAliveInterval=30 -R 80:127.0.0.1:8788 serveo.net
# Pinggy (a free session expires after about an hour)
ssh -NT -p 443 -o ServerAliveInterval=30 -R 0:127.0.0.1:8788 a.pinggy.io
```

A reserved hostname (for example, a Serveo subdomain configured with an SSH key) can reduce downtime, but is not required with automatic registration. The relay needs to run continuously on the device.

### Optional Cloudflare Tunnel

If the relay device can reach Cloudflare's tunnel edge, install `cloudflared`. In Cloudflare Zero Trust, create a Cloudflared tunnel and use its connector command on the device in a second terminal (`cloudflared tunnel run --token <TUNNEL_CONNECTOR_TOKEN>`). Keep the connector token private. Add a published application route for a hostname in a domain you manage in Cloudflare, for example `rgsu-relay.example.com`, with the service URL `http://127.0.0.1:8788`. No inbound ports on the local network need to be opened.

Use `https://rgsu-relay.example.com` as `RELAY_URL` and the same `RELAY_TOKEN` in the calling Worker. A short-lived smoke test can instead use `cloudflared tunnel --url http://127.0.0.1:8788`; its generated hostname stops working when the tunnel exits.

### Relay protocol

`POST /fetch` uses the `x-relay-token` header. The JSON body is `{ "url": "...", "method": "GET", "headers": {}, "body": null }`, where `body` can be a base64 string on POST. The successful reply is `{ "status": 200, "headers": {}, "setCookie": [], "body": "..." }`, with the upstream status and base64 body. The relay does not follow redirects. Only HTTPS on `*.rgsu.net` is allowed; access to arbitrary proxy destinations is not supported.

Run the relay tests with `node --test relay/relay.test.mjs`.
