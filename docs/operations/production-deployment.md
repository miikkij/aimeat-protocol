# Production deployment

How to run a node on a public address: the reverse proxy in front of it, TLS, the wildcard names its
apps run on, what the proxy must pass through, the process manager, and the health checks. Install
and first start are in [Build and operate a node](../coding-guidelines/getting-started.md#build-and-operate-a-node);
every setting named here is described in the [configuration reference](../b-config.md) and in
`aimeat/.env.example`.

## What the node does and does not do

The node is one Node.js process that listens on plain HTTP on `AIMEAT_PORT`. It does not terminate
TLS, so it always runs behind a reverse proxy (nginx, Caddy, a cloud load balancer) that holds the
certificates. Only the proxy should reach the node's port: block it in the firewall.

This guide describes one node process. Several processes on one PostgreSQL database are supported,
as a standby or as more active processes, with `AIMEAT_NODE_PROCESSES=multiple` on every process (the
default, `single`, lets a starting process take all work at once). What the processes share (live updates, short sign-in
steps, Config page changes, AI jobs and sweeps) and what stays in each process (rate limits, the AI
key hold, idempotency keys, requests through a tunnel) is in
[18 Scope and deployment patterns](../it-adoption/18-scope-and-deployment-patterns.md#several-node-processes-on-one-database).

## Names and certificates

A public node uses up to four name families. Each is derived from `AIMEAT_BASE_URL` unless set:

| Family | Setting | Derived name | What runs there |
|---|---|---|---|
| The node | `AIMEAT_BASE_URL` | `example.org` | the site, the API, sign-in |
| Apps | `AIMEAT_APP_HOST`, `AIMEAT_APP_ORIGIN_ENABLED` | `apps.example.org`, and `<app>.apps.example.org` per app | every published app, each on its own origin |
| Portfolios | `AIMEAT_PORTFOLIO_HOST`, `AIMEAT_PORTFOLIO_ORIGIN_ENABLED` | `<person>.portfolio.example.org` | published portfolios |
| Companies | `AIMEAT_CO_HOST`, `AIMEAT_CO_ORIGIN_ENABLED` | `<company>.co.example.org` | company front pages |

**Why apps need their own names.** An app on its own origin cannot read the sign-in of the person who
opens it. With the app origin off, apps share the node's origin. The app origin is on by default when
the security profile (`AIMEAT_SECURITY_PROFILE`) is `public`. The admin Security page reports which
of the two the node runs, and what to set.

For each family you turn on:

1. Point the name itself and the wildcard below it at the server: `apps.example.org` and
   `*.apps.example.org`.
2. Get a certificate that covers both. A wildcard certificate needs the DNS-01 challenge.
3. **The wildcard trap.** If the node's own name answers only through a wildcard record of a parent
   (`*.example.org`), give it a record of its own first. Once any name exists below it (an app name,
   or the certificate's challenge record), the parent wildcard stops answering for the node's own
   name, and the node goes off the air. This took a node off the air for about 20 minutes on
   2026-10-05.
4. Set the host and the switch (`AIMEAT_APP_HOST=apps.example.org`, `AIMEAT_APP_ORIGIN_ENABLED=true`)
   and restart. `aimeat validate` reports an app origin that is on with no host.

Names are one label deep: `<app>.apps.example.org`, never `<a>.<b>.apps.example.org`.

### The page host

The HTML pages of workspaces run on one more name, a single host with no family under it:
`AIMEAT_PAGE_HOST`, for example `pages.example.org`. It is never derived; empty (the default), an
HTML page is shown as its text. Every page is served from it by path (`/p/<frame token>/`), so
nothing in DNS, TLS, the proxy or any header grows with the number of pages.

1. Give the name its own DNS record, and a certificate that covers it. A wildcard certificate of the
   parent (`*.example.org`) covers it; a name that only resolves through a parent wildcard record
   still needs a server block, because the proxy must route it.
2. Add a server block for the name that proxies everything to the node with
   `proxy_set_header Host $host`, and serve nothing else on it. The node answers only the page frame
   there (`/p/...`); every other path is 404, and `/` goes to the node's own address. The node reads
   the host from `Host`; it needs no marker header.
3. Set `AIMEAT_PAGE_HOST=pages.example.org` and restart. The SPA's `frame-src` then names the host.
4. Check: `curl -sI https://pages.example.org/` answers 302 to the node, and a page's frame address
   opened in a tab goes to its viewer.

**Why a host of its own.** The page's script runs in an opaque origin (the CSP sandbox), with no
network exit. The host is the second lock: should a response ever lose its sandbox, the page still
runs on an origin that holds nobody's session. Do not point the page host at the node's own name or
an app's.

**Who may frame a page.** The node's own pages and the apps of this node (`*.<AIMEAT_APP_HOST>`,
not an app's custom domain), and nothing else: both the holder's and the page's `frame-ancestors`
name exactly those. An app gets a frame address through the same member or share check as the
node's own viewer, and the page keeps its sandbox and has no network exit inside an app too.

### Apps on their own domains

An app owner can give their app a domain they hold, such as `calendar.example.com`, beside its
`<app>.apps.example.org` address. The owner adds two DNS records: a TXT record `_aimeat.<domain>`
that proves the name is theirs, and A/AAAA records (or one CNAME for a name under their domain) that
point it at your server. The node checks the records itself, a certificate task on the server gets a
Let's Encrypt certificate with certbot, and the node then serves the app at that name as the app's
own origin. Who may add one is `AIMEAT_APP_DOMAINS` (`auto`: the owner adds it on an open node, an
operator approves on a signed-in one; `self`, `operator`, `off`). The admin page **Own domains**
lists every domain, the approval queue and the task's health.

1. Turn on the app origin (above): an own domain stands in for the app's `<app>.apps.example.org`.
2. Tell the node what owners point at: `AIMEAT_APP_DOMAINS_IPV4` and `AIMEAT_APP_DOMAINS_IPV6` (the
   server's public addresses), and optionally `AIMEAT_APP_DOMAINS_CNAME_TARGET`, a name of yours that
   resolves to them (`domains.example.org`). The node refuses a domain that resolves to any other
   address.
3. Install certbot, make a webroot for its challenge (`/var/www/acme`), and give nginx two server
   blocks for names it does not otherwise know. Mark them `default_server`, so a name that matches no
   other block lands here and nowhere else:

   ```nginx
   server {                                  # the HTTP-01 challenge, then HTTPS
       listen 80 default_server;
       server_name _;
       location /.well-known/acme-challenge/ { root /var/www/acme; }
       location / { return 301 https://$host$request_uri; }
   }
   server {                                  # every own domain, each with its own certificate
       listen 443 ssl default_server;
       server_name _;
       ssl_certificate     /etc/letsencrypt/live/$ssl_server_name/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/$ssl_server_name/privkey.pem;
       location / {
           proxy_pass         http://127.0.0.1:40050;
           proxy_http_version 1.1;
           proxy_set_header   Host              $host;      # the node finds the app from it
           proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
           proxy_set_header   X-Forwarded-Proto $scheme;
           proxy_set_header   X-Subdomain       "";          # no label; the node reads the Host
           proxy_set_header   X-App-Origin      "";
           proxy_set_header   X-Forwarded-Host  "";
           proxy_set_header   Upgrade           $http_upgrade;
           proxy_set_header   Connection        $connection_upgrade;
           proxy_read_timeout 3600s;
       }
   }
   ```

   A certificate named by a variable (nginx 1.15.9 or later) is read at each handshake, so a new
   domain needs no reload; a name with no certificate fails its TLS handshake. The node answers only
   a name it verified, and refuses one under its own names. Keep your main server block's
   `server_name` explicit so it never catches an owner's domain.
4. Set a secret of at least 32 characters as `AIMEAT_APP_DOMAINS_TASK_TOKEN` and restart the node.
5. Install the task: [`aimeat/deploy/app-domains-certs.mjs`](../../aimeat/deploy/app-domains-certs.mjs)
   with its systemd units [`aimeat-app-domains-certs.service`](../../aimeat/deploy/aimeat-app-domains-certs.service)
   and [`.timer`](../../aimeat/deploy/aimeat-app-domains-certs.timer). Write
   `/etc/aimeat/app-domains-certs.env` with the same token, `AIMEAT_URL`, `ACME_WEBROOT` and
   `CERTBOT_EMAIL`, then `systemctl enable --now aimeat-app-domains-certs.timer`. Every five minutes
   it asks the node for its work (`GET /v1/app-domains/task`), runs certbot, and reports
   (`POST /v1/app-domains/task`). Renewals are certbot's own timer; the task reports the new end date.
   The task deletes only certificates it made itself. It keeps their names in
   `/var/lib/aimeat-app-domains-certs/made.json` (`CERTS_MADE_LIST` names another file), so a
   certificate you made for another site on the same server is never touched. The first run with the
   list writes it from the certificates the node knows the task made.
6. Check: an owner adds a domain on the App Catalog's **Own domains** section, adds the records, and
   the domain reaches "Live" within minutes. The admin page shows the task's last run; no run for six
   hours turns it red and opens an incident on the Security page.

The node sends HSTS without `includeSubDomains` on an own domain, because the rest of that domain
is the owner's. A domain whose DNS stops pointing here is marked at once, suspended after 7 days and
removed after 30; a removed domain's certificate is deleted by the task's next run. A domain an
operator suspends stays suspended when it is removed and added again, by any account, until an
operator resumes it. The node makes
outbound DNS queries for these checks, through the resolver the machine is set up with.

## What the proxy must pass through

- **The `Host` header, unchanged** (`proxy_set_header Host $host` in nginx). The node decides from the
  raw `Host` which family a request belongs to. A proxy that rewrites `Host` to an internal name makes
  every app, portfolio and company request look like the node's own site. The node does not read
  `X-Forwarded-Host` for this, because any client can send it.
- **`X-Forwarded-For` and `X-Forwarded-Proto`**, and `AIMEAT_TRUST_PROXY` set to match the path to the
  node: a hop count (`1`) or the proxy's address or subnet. Unset, the node trusts loopback when its
  base address is not localhost, which fits a proxy on the same machine. `true` trusts every hop and
  is safe only when the outermost proxy overwrites the forwarded headers; the node logs a warning.
- **Optional family markers.** A proxy may send `X-Subdomain: <label>` and `X-App-Origin`,
  `X-Portfolio-Origin` or `X-Co-Origin`. The node works without them, from `Host`. When they are sent,
  the node honours a marker only on a `Host` in that family and logs `subdomain: origin marker
  dropped` for any other, and it honours `X-Subdomain` only when it names the label of the `Host`
  itself (`blog` for `blog.example.org`, `notes` for `notes.apps.example.org`) and logs
  `subdomain: X-Subdomain dropped` for any other, so a client cannot claim either. There is no
  setting for this. Set `X-Subdomain` from the server name the proxy routed on, never from the
  client: nginx passes a client's header through unchanged unless the location sets it, so set it
  (to the label, or to `""` on the node's own name) and set `X-Forwarded-Host ""` so a client's copy
  is not passed either.
- **WebSocket upgrades** on `/v1/realtime/ws`, `/v1/connect/tunnel`, `/v1/personal/tunnel` and
  `/v1/home-computers/socket` (people's home computers, each with one long connection). Pass `Upgrade` and `Connection`, and give them a long read timeout. The node closes an upgrade on any
  other path.
- **Streams.** Server-sent events (`/v1/events`, `/v1/public/events`, `/v1/agui/...`, the chat turn,
  `/v1/llm/chat/completions`, `/v1/ai/stream`, `/v1/ai/speak`) and the MCP endpoint (`/v1/mcp`, `/mcp`)
  hold a connection open. The node sends `X-Accel-Buffering: no` on its streams, which nginx honours;
  other proxies need buffering turned off for these paths and a long read timeout.
- **Idle connections.** The node closes a connection that has carried no request for 75 seconds. A
  proxy or load balancer that keeps connections to the node for reuse closes them sooner than that
  (60 seconds is a common default), so a request never goes out on a connection the node is closing.
- **Body size.** The node takes JSON up to `AIMEAT_JSON_BODY_LIMIT_MB`, and up to
  `AIMEAT_JSON_BODY_LIMIT_LARGE_MB` under `/v1/apps`, `/v1/extensions`, `/v1/cortex`, `/v1/storage`,
  `/v1/memory/files`, `/v1/mcp`, `/v1/secret-shares`, `/v1/ai/image` and `/v1/ai/transcribe`. Uploads through a presigned address (`/v1/upload/`) are raw and
  capped per file by `AIMEAT_STORAGE_MAX_FILE_SIZE_MB`. Set the proxy's limit (`client_max_body_size`)
  at least as high as the largest of these, or the proxy refuses before the node can answer with its
  own `413 QUOTA_EXCEEDED`.
- **Response header size.** An app response's security policy names at most one framing origin, so
  its headers stay under 4 kB however many apps the node has (`aimeat/test/e2e-app-origin.ts` holds
  that line). An earlier version listed every app origin of the owner and, at 76 apps, outgrew
  nginx's default 4 kB `proxy_buffer_size`: every app address answered 502. If your proxy adds headers of its
  own, raise its response-header buffer to leave room.

### Post-quantum key exchange

Offer the hybrid group `X25519MLKEM768` (X25519 combined with ML-KEM-768, FIPS 203) before the
classical groups. Traffic that someone records today can otherwise be decrypted later by a quantum
computer, and current browsers already offer the group. The proxy's TLS library decides it: nginx
needs OpenSSL 3.5 or later at run time (`nginx -V` names the version it was built with, `ldd` the one
it loads). OpenSSL 3.5's default group list already offers `X25519MLKEM768` first, so nginx needs no
line for it; a config that sets its own `ssl_ecdh_curve` must name it first, as the starting point
below does. Caddy offers it by default from version 2.10. To check, connect with a client that offers
only that group; it fails the handshake when the proxy does not have it:

```bash
node -e "const s=require('tls').connect({host:'example.org',port:443,servername:'example.org',ecdhCurve:'X25519MLKEM768'},()=>{console.log(s.getEphemeralKeyInfo());s.end()}).on('error',e=>console.log('refused:',e.message))"
```

Run it on Node 24 or later, whose OpenSSL has the group. Check the node's name, the app host, one app
name and one app's own domain, because each can be served by a different certificate block. The node
asks its own public address the same question when an operator reads the security overview, and says
the answer there (`post_quantum.key_exchange`, the Security page, `aimeat_admin_security_overview`).

#### When the system OpenSSL is older than 3.5

Ubuntu 22.04 and 24.04 ship OpenSSL 3.0, and the nginx packages for them, the distribution's and
nginx.org's alike, load that library. A config line cannot help there. The ways that do, smallest first:

1. **Build nginx with OpenSSL 3.5 inside it.** Take the configure arguments `nginx -V` prints, add
   `--with-openssl=<OpenSSL 3.5 source directory>` and the modules your config loads, build, and install
   the result beside the package binary (for example `/usr/local/sbin/nginx-pq`). Check the OpenSSL
   source's SHA-256 and signature first. Test the running config with the new binary (`nginx-pq -t`)
   while the old one serves, then point the service at it with a systemd drop-in and restart nginx: the
   break is under a second, and open WebSocket and event-stream connections reconnect. To go back,
   remove the drop-in and restart. From then on you rebuild it, not the package manager, when nginx or
   OpenSSL 3.5 has a security fix; keep the build in a script. OpenSSL 3.5 is a long-term release.
2. **Run nginx from a container image whose OpenSSL is 3.5 or later** (`nginx -V` inside the image says
   which), with the same config and certificate directories mounted. Check first that the image has
   every module your config loads.
3. **Caddy 2.10 or later**, if you can move the config.
4. **A load balancer or CDN in front** that terminates TLS with the hybrid group.

Mail servers and other TLS listeners on the host use their own TLS library; the same probe shows what
each one offers.

The node itself sends `X-Content-Type-Options`, `X-Frame-Options` and `Referrer-Policy`, and
`Strict-Transport-Security` when `AIMEAT_BASE_URL` is `https://`. Do not add a second copy of these at
the proxy.

### An nginx starting point

This is a sketch of the requirements above for one family, not a copy of a running deployment. Adapt
names, paths, certificates and limits.

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

# The label nginx routed on, taken from the server name, never from the client. Empty on the node's
# own name and on the bare app host; an empty value is not sent.
map $host $aimeat_label {
    ~^(?<label>[a-z0-9-]+)\.apps\.example\.org$  $label;
    default                                      "";
}

server {
    listen 443 ssl http2;
    server_name example.org apps.example.org *.apps.example.org;
    ssl_certificate     /etc/ssl/example.org/fullchain.pem;
    ssl_certificate_key /etc/ssl/example.org/privkey.pem;
    # Post-quantum key exchange first, classical after it for old clients. Needs nginx linked to
    # OpenSSL 3.5 or later (nginx -V); with an older OpenSSL, nginx -t refuses the first name.
    ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1:secp384r1;

    client_max_body_size 64m;          # at least the largest node limit you set
    proxy_buffer_size    16k;          # room for headers the proxy adds
    keepalive_requests   100000;       # one page load makes several hundred requests; see below

    location / {
        proxy_pass         http://127.0.0.1:40050;
        proxy_http_version 1.1;
        proxy_set_header   Host              $host;            # verbatim, required
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_set_header   X-Subdomain       $aimeat_label;     # from the server name, replaces a client's
        proxy_set_header   X-Forwarded-Host  "";                # a client's copy is not passed
        proxy_set_header   Upgrade           $http_upgrade;     # WebSocket paths
        proxy_set_header   Connection        $connection_upgrade;
        proxy_read_timeout 3600s;                               # streams and tunnels
    }
}
```

`keepalive_requests` is the number of requests one browser connection may carry before nginx closes
it; over HTTP/2 the default is 1000. The node's pages load their modules one file at a time, so one
page load makes several hundred requests (438 on a signed-out Settings page, 804 on an admin page,
measured on 2026-12-02), and the default closes a connection every one to three page loads. With
the default, Safari on macOS and iOS showed some pages at their loading text until the page's
30-second request timeout; Chrome, Edge and Firefox did not. A high value keeps one connection for
the whole visit.

## Process manager

- **systemd:** [`aimeat/deploy/aimeat.service`](../../aimeat/deploy/aimeat.service) contains the start
  command, restart on failure with a back-off, the memory limits, the jemalloc preload and the heap
  ceiling (`NODE_OPTIONS`). `LD_PRELOAD` must be in the unit or the environment; a `.env` read by Node
  is too late for it.
- **Docker:** `aimeat/Dockerfile` with `aimeat/docker-compose.yml` (PostgreSQL) or
  `aimeat/docker-compose.sqlite.yml` (SQLite); `docker compose up --build` in `aimeat/` builds the
  image. To build the image alone, run `docker build --build-context repo=.. .` in `aimeat/`: the
  build also reads files from the repository root (the API contract and two catalogues), which it
  gets as the build context `repo`, and a build without it stops at once and names this command. **Neither compose file keeps the node's key directory
  on a volume.** Mount one at the key path, or set `AIMEAT_NODE_KEY_PATH` to a file on a volume, or a
  new container starts without the node's identity (see [backup and restore](backup-and-restore.md)).
  The image's `HEALTHCHECK` calls `/v1/health/ready` on 127.0.0.1 every 30 s, after a 120 s start
  period; a node bound to another address (`AIMEAT_BIND_HOST`) needs its own.

On `SIGTERM` or `SIGINT` the node drains first: `GET /v1/health/ready` answers 503, the listening
socket closes so a new connection is refused, the live streams and the MCP notification streams end
(browsers and MCP clients reconnect by themselves, to the process that serves next), and the
requests in flight get up to 5 seconds to finish; one still running then is cut. The operator
sets that time with `AIMEAT_SHUTDOWN_DRAIN_SECONDS` (1-600, Config `node.shutdown_drain_seconds`, read
when the stop begins), so a deploy does not cut a long chat turn or an upload. Scheduled runs get 4
seconds beside that. Then the node writes its buffered counters and audit rows, closes its tunnels and
exits with code 0. It exits with code 1 at the latest 20 seconds after the drain time (25 seconds with
the default), and at once on a second signal. Give the process manager a stop timeout longer than that
(the systemd unit uses 30 seconds, which fits the default; a longer drain needs it raised).

## Health checks

| Route | Answers | Use it for |
|---|---|---|
| `GET /v1/health/live` | 200 `live` while the process runs; no storage read | the process manager's liveness check: restart only when this does not answer |
| `GET /v1/health/ready` | 200 `ready`, or 503 `NOT_READY` while the process boots, while it drains after SIGTERM or SIGINT, and when one storage read fails or takes over 2 s | the load balancer's and Docker's readiness check: send traffic only on 200. The image's `HEALTHCHECK` calls it |
| `GET /v1/health` | `status` (`healthy` or `degraded`), uptime, memory, a storage probe under `subsystems.storage`, and the running build | a person's or a monitor's view of the node. **It answers 200 even when degraded**: a check must read `status`, not only the HTTP code. With personal nodes on it reads two rows per personal node, at most every 10 seconds, so probe the two routes above instead |
| `GET /v1/build` | the running version, when this process started (`build`, base-36 milliseconds), the commit, and whether the build matches its source | proving which code is live after a deploy; never cached |

All four answer in maintenance mode, and none needs a sign-in. The two probes cost the same on every
node. Metrics for Prometheus are in the
[observability guide](../../aimeat/docs/observability-guide.md).

## Before the first public start

Run through the [security deployment checklist](../security/deployment-checklist.md) and
`aimeat validate`. Then take the first [backup](backup-and-restore.md) before anyone signs up.
