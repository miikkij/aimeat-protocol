# AIMEAT-boosted OpenHands

A **repeatable, preconfigured** deployment of [OpenHands](https://github.com/OpenHands/OpenHands)
that is wired to an AIMEAT node out of the box and knows how to build & publish AIMEAT apps.

Proven: OpenHands + **Kimi K2.7 Code** (via OpenRouter, ~**$0.4/app**) fetched the node's
build-app spec, built single-file AIMEAT apps, and **published them live over MCP** — e.g.
`tetrisat.apps.aimeat.io`. This bundle turns that from a fiddly one-off into a scripted setup.

## What you get

| Piece | What it does |
|-------|--------------|
| `skills/aimeat-app-builder/` | An always-available OpenHands **skill**, a seed of `node:aimeat-app-builder-atelier` on the node. Its golden rule: fetch `GET /v1/prompts/build-app-atelier` from the node at runtime (canonical, never drifts) → build one HTML file → verify locally → publish via the `aimeat_app_publish` MCP tool → return the live URL. Kills the hallucinated-`src` failure mode. |
| `config.toml.template` | Preconfigured **MCP** (AIMEAT `/v2/mcp/appdev`, bearer token) + **LLM** (Kimi via OpenRouter) + **microagent pruning**. Rendered to a git-ignored `config.toml` with your secrets. |
| `runtime/Dockerfile` + `scripts/build-runtime.sh` | Build a thin **custom agent-server runtime image** that bakes the skill into the container the app spawns. Required — see "How the skill reaches the agent" below. |
| `nginx/openhands.conf.example` | Reverse-proxy template (TLS + **Basic Auth** + WebSocket) for exposing the UI on a subdomain. OpenHands has **no login of its own** — this auth gate is mandatory before any internet exposure. |
| `docker-compose.yml` | Runs `openhands:1.8`, persistent `~/.openhands` volume, LLM env, config mount, and points the runtime at the custom image. |
| `scripts/aimeat-connect.sh` | Runs the AIMEAT **device-auth** flow; you approve the agent once in the browser; the token is captured and stored. No manual token juggling. |
| `scripts/render-config.sh` | Fills the config template with your secrets and installs the skill into `~/.openhands/skills/`. |
| `scripts/setup.sh` | One-shot: `.env` → connect → render → `up`. Idempotent. |

## Quick start (on the Docker host: any Linux machine, or WSL2 on Windows)

```bash
cd tools/aimeat-openhands
cp .env.example .env
# edit .env: set OPENROUTER_API_KEY (openrouter.ai/keys) and AIMEAT_OWNER (your username)
bash scripts/setup.sh
```

`setup.sh` will:
1. print an **approve-this-agent** URL + code → open it, approve in your AIMEAT's Settings & Controls → Agents;
2. capture the agent token into `secrets/aimeat.env` (git-ignored);
3. render `config.toml`, install the skill, and `docker compose up -d`.

Then open **http://localhost:3000** and say *"Build an AIMEAT app that …"*. It fetches the
spec, builds, publishes over MCP, and gives you the live URL.

The UI listens on this computer only (`OPENHANDS_PORT_BIND=127.0.0.1:3000` in `.env`): it has no
login, it can run code on the host, and it holds your agent token. From another machine, use
`ssh -L 3000:localhost:3000 <user>@<host>`. `.env.example` says how to open it to your network
instead, and `setup.sh` warns when it is.

## Re-deploying / another machine

Everything needed is in this folder + `.env`. On a fresh host: `cp .env.example .env`,
fill it, `bash scripts/setup.sh`. The only interactive step is the one-time browser approval.
State persists in `~/.openhands`, so restarts (`docker compose restart`) keep the config.

## Notes & gaps to verify on the live container

- **Model slug**: `moonshotai/kimi-k2.7-code` was listed by OpenRouter on 2026-10-11. Check
  openrouter.ai/models again before a new deployment, and adjust `LLM_MODEL` in `.env` if the slug
  has changed. The cost per app (~$0.4) was measured once and is not checked again.
- **config.toml vs GUI**: the GUI reliably reads `LLM_*` env (set in compose) and its own
  `~/.openhands/settings.json`. If the mounted `config.toml` MCP block isn't picked up by the
  web app, add the MCP server **once** via the UI (Settings → MCP → Streamable HTTP,
  url `<node>/v2/mcp/appdev`, bearer = the token in `secrets/aimeat.env`); it then persists in
  the mounted volume forever. `config.toml`'s `api_key` is sent as `Authorization: Bearer`.
- **Pruning defaults**: list the bundled microagents the image ships and add the unwanted ones
  to `disabled_microagents` in `config.toml.template`; set `load_public_skills=false` in the
  agent context to skip the public catalog. See `DEPLOY-PROMPT.md`.
- **How the skill reaches the agent** (important): OpenHands runs the agent in a **separate
  agent-server runtime container** (user `openhands` uid 10001, HOME `/home/openhands`) that does
  **not** see the app container's `~/.openhands`. So a file dropped there is invisible to the
  agent, and bind-mounting a host dir into the runtime's HOME breaks its permission setup
  (conversations 500 on `~/.openhands/profiles`). The working mechanism — what this bundle does —
  is a **custom runtime image**: `runtime/Dockerfile` COPYs the skill into
  `/home/openhands/.openhands/skills/aimeat-app-builder` and `chown`s it to `openhands`;
  `scripts/build-runtime.sh` builds `aimeat/agent-server:1.26.0-python` locally (the app uses a
  local image as-is — no registry push); `docker-compose.yml` points the runtime at it via
  `AGENT_SERVER_IMAGE_REPOSITORY/TAG`. `setup.sh` runs the build automatically. Verify after
  deploy by asking a fresh conversation *"quote the golden rule of the aimeat-app-builder
  skill"* — it should recite the `/v1/prompts/build-app-atelier` rule (confirmed: the skill appears in
  the agent's `SystemPromptEvent`). Edit the skill → re-run `build-runtime.sh` → restart.

Token lifetime: the agent token is long-lived (node `agentJwtTtlSeconds`, ~90 days). When it
expires, delete `secrets/aimeat.env` and re-run `scripts/setup.sh`. Keep
`secrets/<agent>@<owner>.key`: the connect script keeps the agent's key there and signs the
reconnect with it, so your approval page shows the agent coming back and not a new device
taking it over.
