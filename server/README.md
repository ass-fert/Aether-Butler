# AI Butler Relay Server (v1.1.0)

Minimal WebSocket relay for the AI Butler desktop and mobile clients. The server
package is independently deployable; the v1.1.0 desktop relay client, mobile
PWA/APK and data sync live in the root repository.

The relay stores no chat, ledger, reminder, memory, or secret business data. It
keeps token hashes on disk and a short-lived in-memory offline queue only.
Runtime dependencies are `express` and `ws`; tests use Node's built-in test
runner with `tsx`.

The server package version is **1.1.0**. The root AI Butler application is also
**1.1.0** and has its own build/CI.

## Quick start

Requires Node.js 22.12 or newer.

```bash
npm --prefix server install
npm --prefix server run build
npm --prefix server test
npm --prefix server run typecheck

# PowerShell example:
$env:ADMIN_TOKEN = "replace-with-a-long-random-admin-token"
npm --prefix server start
```

On POSIX:

```bash
export ADMIN_TOKEN="$(openssl rand -hex 32)"
npm --prefix server start
```

The default listener is `0.0.0.0:8787`. `GET http://127.0.0.1:8787/health` is
unauthenticated and read-only:

```json
{
  "ok": true,
  "service": "ai-butler-relay",
  "version": "1.1.0",
  "uptimeSec": 42,
  "onlineDevices": 1,
  "queuedMessages": 0,
  "connections": 1,
  "timestamp": 1797680000000
}
```

The reported `version` is read from `server/package.json`.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | HTTP/WS listening port; `0` is useful for tests only |
| `HOST` | `0.0.0.0` | Listener bind address |
| `ADMIN_TOKEN` | unset | Admin credential. If unset, admin actions are disabled and a startup warning is logged. It is never written to `tokens.json` or logs. |
| `TOKEN_STORE_PATH` | `server/data/tokens.json` | Token store JSON path. A relative path is resolved from the process cwd. |
| `QUEUE_TTL_MS` | `300000` | Offline queue TTL (5 minutes) |
| `QUEUE_MAX_PER_DEVICE` | `100` | Maximum queued envelopes per target device |
| `MAX_FRAME_BYTES` | `65536` | Raw WebSocket frame limit (64 KiB); oversize frames close with `1009` |
| `RATE_LIMIT_PER_SEC` | `10` | Token-bucket capacity and refill per second |
| `MAX_CONNECTIONS` | `1000` | Concurrent authenticated WebSocket connections (devices + admin) |
| `MAX_DEVICES` | `500` | Concurrent device connections (distinct device IDs; admin is not counted) |
| `WS_PING_INTERVAL_MS` | `30000` | Protocol-level WebSocket ping interval |
| `WS_PING_MAX_MISSED` | `2` | Missed pongs allowed before the socket is closed |
| `LOG_FILE` | unset | Optional JSONL log file; stdout is always used |

Local `npm start` reads variables from the process environment; the `.env`
file is used for Docker Compose interpolation and must not be committed.

`MAX_CONNECTIONS` and `MAX_DEVICES` are checked during the WebSocket handshake.
Over-capacity handshakes are rejected with HTTP **503** and a generic
`{"error":"server_busy"}` body. A same-token reconnection replaces the previous
device connection and does not consume an extra device slot; the old socket is
closed with code **4001**. `MAX_DEVICES` is about concurrently connected
devices, not how many token records exist in `tokens.json`.

A device ID is the token record's `id` (UUID). A token is therefore bound to
one device identity. **Token rotation creates a new `deviceId`**: revoke and
re-generate the token, restart after CLI changes, and update the client with
both the new token and new device ID.

## Token management

The CLI works against the same `TOKEN_STORE_PATH`:

```bash
npm --prefix server run build
npm --prefix server run token:create -- --name "Alice Desktop"
npm --prefix server run token:list
npm --prefix server run token:revoke -- --id <deviceId>
```

`token:create` generates a random 32-byte token encoded as base64url, prints it
once, and stores only its SHA-256 hash. Keep the printed token; it cannot be
recovered from `tokens.json`.

`token:list` prints only:

```text
id, deviceName, createdAt, revokedAt, lastSeenAt
```

Optional fields are omitted when absent. It never prints `tokenHash` or a
plaintext token.

`token:create` and `token:revoke` are offline operations for a running server:
the server loads `tokens.json` at start. **Restart the relay after changing the
file through the CLI.** Use the live admin WebSocket action `device.revoke` for
revocation without a restart. The CLI revoke command is useful for a stopped
server or maintenance.

The client connects with:

```text
wss://relay.example.com/ws?token=<device-token>
```

### Admin token and live revocation

`ADMIN_TOKEN` is optional, but deployment with Docker Compose makes it required
via `${ADMIN_TOKEN:?}`. An admin connection uses the same `/ws` endpoint and
may call `device.revoke`, `presence.list`, and `ping`; it cannot
`device.register` or `message.route`.

Example admin WebSocket revocation (run from `server/`, where `ws` is
installed):

```bash
ADMIN_TOKEN='<admin-token>' DEVICE_ID='<device-id>' node --input-type=module -e '
import WebSocket from "ws";
const url = `ws://127.0.0.1:8787/ws?token=${encodeURIComponent(process.env.ADMIN_TOKEN)}`;
const ws = new WebSocket(url);
ws.on("open", () => ws.send(JSON.stringify({
  action: "device.revoke",
  requestId: "revoke-1",
  deviceId: process.env.DEVICE_ID
})));
ws.on("message", (data) => {
  console.log(data.toString());
  ws.close();
});
'
```

Do not paste a WebSocket URL containing a token into public chats, tickets,
issue trackers, screenshots, or logs. If a token leaks, revoke it immediately
and generate a replacement; the old token then fails with HTTP 401.

`device.revoke` is audited with a separate log line containing the target
`deviceId`, the timestamp, and `action: "device.revoke"`. Unknown IDs return
`DEVICE_NOT_FOUND`; repeated revokes are idempotent (`changed: false` and the
original `revokedAt` is preserved). Revocation removes the online entry, clears
that device's offline queue, closes its current socket with **4003**, and makes
future handshakes fail with **401**.

## WebSocket protocol

### Frames and authentication

- Endpoint: `/ws?token=<token>`.
- Missing, invalid, revoked, or non-matching admin token: HTTP **401** during
  the handshake. The response does not distinguish invalid from revoked.
- A valid device token is one active WebSocket at a time. A new connection
  supersedes the old one (close **4001**).
- Control frames use an `action` field. Routed envelopes preserve `type` as the
  business event type. Control errors always use `action: "error"`.
- Every frame is a single JSON object. Non-JSON frames return `INVALID_JSON`.
- Unknown fields are ignored; known fields are validated.
- Business `type` values cannot be control actions:
  `device.register`, `message.route`, `presence.list`, `device.revoke`, `ping`,
  plus server response names `pong` and `error`.

### Client control frames

Register a device and advertise capabilities:

```json
{
  "action": "device.register",
  "requestId": "reg-1",
  "capabilities": ["chat", "media"]
}
```

List registered online devices:

```json
{ "action": "presence.list", "requestId": "presence-1" }
```

Route a message:

```json
{
  "action": "message.route",
  "requestId": "route-1",
  "to": "device-id-or-broadcast",
  "eventId": "evt-1",
  "type": "chat.message",
  "capability": "chat",
  "payload": { "text": "hello" },
  "requiresAck": false
}
```

`to` is either an active device ID or the literal `"broadcast"`.
`eventId`, `type`, `to`, and `payload` are required. `capability` is optional
(`null` when absent); `requiresAck` defaults to `false`.

Revoke a device (admin token only):

```json
{ "action": "device.revoke", "requestId": "revoke-1", "deviceId": "device-id" }
```

Application-level ping:

```json
{ "action": "ping", "requestId": "ping-1", "nonce": "abc" }
```

### Control results

Success responses use the requested action and `ok: true`:

```json
{
  "action": "message.route",
  "requestId": "route-1",
  "ok": true,
  "data": { "eventId": "evt-1", "delivery": "online", "recipients": 1 }
}
```

`delivery` is `online`, `queued`, or `broadcast`. Register returns
`{ deviceId, deviceName, capabilities }`; presence returns
`{ devices: [{ deviceId, deviceName, capabilities, lastSeenAt }] }`; revoke
returns `{ deviceId, revokedAt, changed }`.

Errors use one frame shape, regardless of the action:

```json
{
  "action": "error",
  "requestId": "route-1",
  "ok": false,
  "error": { "code": "TARGET_NOT_FOUND", "message": "Target device is not available" }
}
```

Error codes include: `INVALID_JSON`, `INVALID_FRAME`, `INVALID_ACTION`,
`FORBIDDEN`, `NOT_REGISTERED`, `TARGET_NOT_FOUND`, `DEVICE_NOT_FOUND`,
`RATE_LIMITED`, `FRAME_TOO_LARGE`, and `INTERNAL_ERROR`. An unknown and a
revoked route target intentionally share `TARGET_NOT_FOUND`; only the admin
revoke response distinguishes a missing device via `DEVICE_NOT_FOUND`.
An oversize frame is closed by `ws` with code `1009`; `FRAME_TOO_LARGE` is
recorded in logs rather than sent as an error frame because the connection is
already closing.

Application ping replies:

```json
{ "action": "pong", "requestId": "ping-1", "nonce": "abc", "serverTime": 1797680000000 }
```

### Routed envelope

The relay sends this envelope to recipients:

```json
{
  "eventId": "evt-1",
  "deviceId": "sender-device-id",
  "to": "target-device-id",
  "type": "chat.message",
  "capability": "chat",
  "payload": { "text": "hello" },
  "timestamp": 1797680000000,
  "sequence": 1,
  "requiresAck": false
}
```

The server fills `deviceId` (the authenticated sender), `to`, `timestamp`, and
per-sender `sequence`. Client-supplied `deviceId`, `timestamp`, and `sequence`
values are not used. Sequence starts at 1 for a sender and resets when the
server process restarts. `eventId` is required but not deduplicated in I-1.

`requiresAck` is only passed through in I-1. The relay does not track
acknowledgements, retries, or receipt state; queue entries are removed on
successful send, eviction, or TTL expiry. Acknowledgement tracking is deferred
to I-4.

### Routing and offline queue

- **Unicast**: the target must exist in `tokens.json` and not be revoked.
  - Registered and online: sent immediately, `delivery: "online"`.
  - Not online/registered: queued for that device, `delivery: "queued"`.
  - Missing or revoked: `TARGET_NOT_FOUND`.
- **Broadcast**: delivered only to registered online devices, excluding the
  sender. Offline devices do not receive broadcast messages and no broadcast is
  queued. The result is `delivery: "broadcast"` with a recipient count.
- Offline queue: per-device FIFO, in memory, `QUEUE_TTL_MS` (default 5 min), and
  at most `QUEUE_MAX_PER_DEVICE` (default 100). Adding beyond the cap evicts the
  oldest entries. Expired entries are removed by queue operations, health
  checks, during delivery, and by a periodic cleanup timer.
- Queue entries are removed when delivered successfully. A failed send leaves
  the current entry for retry. The queue is lost on process restart.
- A device must send `device.register` before `message.route` or
  `presence.list`. Registration warms the online table and then drains its
  queue.
- `presence.list` returns online registered devices, including the caller,
  with `deviceId`, `deviceName`, `capabilities`, and `lastSeenAt`.

### Rate limits, frames, and heartbeats

- Each authenticated connection has its own token bucket of
  `RATE_LIMIT_PER_SEC` capacity and refill rate. It resets when a connection is
  established, including a same-device replacement. Every inbound application
  message counts, including invalid JSON. A new connection starts with a fresh
  bucket.
- Exceeding the bucket rejects that frame with `RATE_LIMITED` but leaves the
  connection open. WS protocol-level pong frames are not counted as application
  messages.
- `MAX_FRAME_BYTES` is applied by `ws` as `maxPayload`; an oversized frame closes
  the connection with code `1009`.
- The server also sends WS protocol ping frames every `WS_PING_INTERVAL_MS`
  (default 30 s). After `WS_PING_MAX_MISSED` (default 2) missed pongs it closes
  the socket with code `4008`. Application `action: "ping"` / `action: "pong"`
  is separate and is not the heartbeat.
- On SIGTERM/SIGINT the relay stops accepting new connections, sends WS close
  code `1001` to current sockets, flushes `tokens.json`, clears the offline
  queue, and exits. The container sets `STOPSIGNAL SIGTERM`; Compose uses a
  matching `stop_grace_period` of 15 s.

### Logging and errors

Logs are JSON lines on stdout; `LOG_FILE` optionally mirrors them. Log fields
are limited to `deviceId`, `action`, `type`, `errorCode`, counts, and
connection reasons. Payloads, tokens, token hashes, WebSocket URLs, and
`Authorization` values are never logged. An admin revoke writes its own audit
line with the target `deviceId`, timestamp, and `action: "device.revoke"`.

## Docker Compose deployment

1. Generate an admin token and create `server/.env` from
   `server/.env.example`.
2. Ensure the bind-mounted data directory is writable by the container's
   non-root `node` user (UID/GID 1000 by default):

```bash
cd server
mkdir -p data
sudo chown -R 1000:1000 data
```

3. Build and start:

```bash
cd server
docker compose up -d --build
docker compose logs -f relay
curl -fsS http://127.0.0.1:8787/health
```

Compose requires `ADMIN_TOKEN` (`environment: - ADMIN_TOKEN=${ADMIN_TOKEN:?}`)
and passes the other relay settings through. The container image:

- uses a multi-stage `node:22-alpine` build;
- runs as non-root `node`;
- listens on 8787 and calls `/health` from `HEALTHCHECK`;
- uses `STOPSIGNAL SIGTERM` with Compose `stop_grace_period: 15s`;
- stores tokens in the `/app/data` volume, bind-mounted to `./data`.

The default published port is host-loopback only
(`127.0.0.1:8787`), intended for Nginx/Caddy on the same host. If a proxy runs
in another container, attach both containers to a private network and use the
service name; if you intentionally expose the relay directly, change the port
binding and put TLS in front of the query-token endpoint.

Create a token through the running container, then restart so the server loads
it:

```bash
docker compose exec relay node dist/tokenCli.js create --name "Alice Desktop"
docker compose restart relay
docker compose exec relay node dist/tokenCli.js list
```

If a host bind mount ignores the image ownership, fix `server/data` ownership
or use a named volume; the container must be able to write
`/app/data/tokens.json`.

The health endpoint example:

```bash
curl -sS https://relay.example.com/health
```

## Reverse proxy (WSS)

The token is in the URL query string. The **default proxy access log includes
the query string**, so configure a filtered access log for `/ws`; otherwise a
token can leak into logs. This is also true for CDNs, load balancers, and
container log collectors in front of the relay. Do not log `$request` or
`$request_uri` for this endpoint.

### Nginx

Place the format in the `http` block. It logs `$uri`, which does not include
the query string:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

log_format relay_noquery '$remote_addr - $remote_user [$time_local] '
                         '"$request_method $uri $server_protocol" $status '
                         '$body_bytes_sent "$http_user_agent"';

server {
    listen 443 ssl http2;
    server_name relay.example.com;

    ssl_certificate     /etc/letsencrypt/live/relay.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/relay.example.com/privkey.pem;

    location = /health {
        proxy_pass http://127.0.0.1:8787;
    }

    location /ws {
        # $uri has no query string; never use $request/$request_uri here.
        access_log /var/log/nginx/relay-access.log relay_noquery;
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
```

If you need all request paths in one log, use a `map` to strip the query from
`$request_uri` and log that mapped value instead. Never add `$args` or
`$query_string` to the WebSocket log line.

### Caddy

Caddy's `format filter` with the `query` filter can remove or redact the token
parameter from `request>uri`:

```caddyfile
relay.example.com {
    log {
        output file /var/log/caddy/relay-access.log
        format filter {
            wrap json
            fields {
                request>uri query {
                    replace token REDACTED
                }
            }
        }
    }

    handle /ws {
        reverse_proxy 127.0.0.1:8787
    }

    handle /health {
        reverse_proxy 127.0.0.1:8787
    }

    handle {
        respond 404
    }
}
```

The `query` filter is documented in the
[Caddy `log` directive](https://caddyserver.com/docs/caddyfile/directives/log).
Replace with `delete token` if you prefer the parameter to be absent entirely.
Configure the same redaction in any CDN or external log pipeline.

## Tests

```bash
npm --prefix server run typecheck
npm --prefix server test
npm --prefix server run build
```

Server tests use Node's built-in test runner with `tsx`, temporary token
directories, and random TCP ports. They do not read or write the real
`server/data/tokens.json`. Coverage includes token hashing/authentication and
revocation, token CLI output, FIFO/TTL/eviction behavior, unicast/broadcast/
offline routing, presence, rate limits (including invalid JSON and replacement
reset), frame size, handshake limits, protocol heartbeat, `lastSeenAt`
persistence, admin-disable mode, audit lines, and `/health`.

## Scope and limitations

- No database and no persistence of payloads.
- Offline queue is process memory only.
- `requiresAck` is pass-through in I-1; acknowledgement tracking is I-4 work.
- Broadcast is online-only and excludes the sender.
- No capability filtering, per-message ACL, message deduplication by `eventId`,
  or sequence persistence across restarts.
- `MAX_DEVICES` limits concurrently connected device IDs; token records are
  managed separately by the CLI.
- `ADMIN_TOKEN` is optional for a minimal deployment but strongly recommended
  for any internet-facing deployment. Without it, only device tokens can
  authenticate and live admin revocation is disabled.
- Token creation/revocation through the CLI requires a restart to take effect;
  admin WebSocket revocation is immediate.
- The in-memory queue is bounded per device and by TTL, but not globally. With
  the defaults, worst-case memory is `MAX_DEVICES * QUEUE_MAX_PER_DEVICE *
  MAX_FRAME_BYTES`; lower the limits for tighter memory budgets.
- Device token lookup uses a SHA-256 hash dictionary. Hash comparisons and the
  admin-token comparison use timing-safe equality.
- The server is designed to sit behind a TLS-terminating reverse proxy. Do not
  paste a token-bearing WebSocket URL into public channels or logs.
