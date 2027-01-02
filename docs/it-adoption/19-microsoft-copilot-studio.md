# 19 Microsoft Copilot Studio as an MCP client

> Checked against AIMEAT node 5.0.1 (commit 1b28c44fb) on 2027-01-02. Maintained with the code: see the README for how.

How an organisation connects a Microsoft Copilot Studio agent to its node over MCP, so that each person who talks to the agent signs in to the node with their own account and the agent works in that person's name. Written from the first adoption on an organisation node on 2026-12-18. The node side is read from the code; the Microsoft side is what was observed that day, with Microsoft's documentation under [Sources](#sources). Microsoft changes its products without notice, so treat the Microsoft-side steps as observations with a date.

The result that day: the agent loaded the tools of `/v2/mcp/primitives`, read the node's handbook, and built and published two working apps on the node, each under the signed-in person's own agent identity.

## How the parts connect

Copilot Studio turns the MCP server into a custom Power Platform connector (an id that starts with `shared_new-`) with one operation, `POST /v2/mcp/primitives`, marked `x-ms-agentic-protocol: mcp-streamable-1.0`. Two different Microsoft components then call the node, and each one has its own data loss prevention (DLP) check:

1. **The consent service** (`global.consent.azure-apim.net`) runs the OAuth sign-in: the authorization request in the person's browser and the token request from Microsoft's servers.
2. **The connector runtime** makes the MCP calls themselves (tool listing and tool calls). It applies the tenant's DLP policy again, from a cache of its own.

```mermaid
sequenceDiagram
  participant P as Person (browser)
  participant CS as Copilot Studio
  participant MC as Microsoft consent service
  participant RT as Microsoft connector runtime
  participant N as Node
  CS->>N: POST /v2/mcp/primitives (no token)
  N-->>CS: 401, resource_metadata = /.well-known/oauth-protected-resource/v2/mcp/primitives
  CS->>N: reads the protected-resource and authorization-server metadata
  P->>N: /v1/mcp/authorize (client_id = Microsoft's metadata document URL)
  N->>MC: fetches the client metadata document
  P->>N: signs in, picks or creates an agent, chooses its scopes
  MC->>N: POST /v1/mcp/token (authorization code, PKCE)
  N-->>MC: access token for /v2/mcp/primitives, refresh token
  RT->>N: MCP calls with the person's token (after the runtime's own DLP check)
```

- **Sign-in.** OAuth 2.0 of type *Dynamic (with discovery)*. Microsoft does not register a client (`POST /v1/mcp/register` is not called): its `client_id` is a Client ID Metadata Document at `https://global.consent.azure-apim.net/oauth/client-metadata/<connector>`, and the redirect address is `https://global.consent.azure-apim.net/redirect/<connector>`. The node fetches that document when the sign-in starts, over HTTPS only, with a 5 second timeout and a 32 KB cap, through the node's outbound URL guard, and keeps it in a short cache. It takes the document from that address only: an answer that redirects to another address, or any status other than 200, ends the sign-in. The document's own `client_id` must equal its address, and the redirect address must be one the document lists (`aimeat/src/services/oauth/client-metadata.ts`). This is an outbound connection from the node to Microsoft: see the egress allowlist in [02 Architecture](02-architecture.md), row "The `client_id` URL of an MCP client".
- **Identity.** On the node's consent page the person picks one of their agents or creates one, and chooses its scopes. Everything the Copilot Studio agent does on the node is recorded under that agent, in that person's account ([13 Apps, agents and endpoints](13-apps-agents-endpoints.md#ai-chats-connected-over-mcp)).
- **Where the calls come from.** Both Microsoft components call from Microsoft's cloud. A node that only the internal network can reach cannot serve Copilot Studio.

## What the node provides

The first three items hold on a node built from commit 2c5e2493c or later, and Copilot Studio needs them before it accepts the server. The cache headers on every token answer hold on a node built from the commit "fix(mcp): no-store on every token answer" (2026-12-18) or later; before it, only the jwt-bearer grant sent them, and the authorization code and refresh token answers carried them only when a proxy in front of the node added them.

| What | How the node answers | Source |
|---|---|---|
| A 401 that names the metadata | An MCP address called without a token, by GET or by POST, answers 401 with `WWW-Authenticate: Bearer resource_metadata="<node>/.well-known/oauth-protected-resource<address>"` | `aimeat/src/mcp/unauthenticated-answer.ts`, `aimeat/src/services/subdomain/protected-resource.ts` (`mcpPathOf`) |
| Protected-resource metadata per address (RFC 9728) | `/v1/mcp`, `/mcp` and each `/v2/mcp/<role>` have their own document at that address, and its `resource` is the address itself. Before commit 2c5e2493c only `/v1/mcp` had one: the 401 of `/v2/mcp/primitives` named the `/v1/mcp` document and its own address answered 404, and Copilot Studio refused to add the server ("Can't create MCP server. Try again.") | `aimeat/src/mcp/oauth-metadata.ts`, `aimeat/test/e2e-oauth-resource-metadata.ts` |
| Authorization-server metadata (RFC 8414) | `/.well-known/oauth-authorization-server` lists the issuer, the authorization, token and registration endpoints, `client_id_metadata_document_supported: true`, `code_challenge_methods_supported: ["S256"]`, and `none` among `token_endpoint_auth_methods_supported` | `aimeat/src/mcp/oauth-metadata.ts` |
| Answers that are not cached | Every answer of `POST /v1/mcp/token` (every grant), `POST /v1/mcp/register` (it can carry a client secret) and `POST /v1/mcp/authorize-consent` (it carries an authorization code) has `Cache-Control: no-store` and `Pragma: no-cache` (RFC 6749 §5.1) | `aimeat/src/mcp/oauth.ts`, `aimeat/src/mcp/oauth-register.ts`, `aimeat/src/mcp/oauth-jwt-bearer.ts`, `aimeat/test/e2e-oauth-resource-metadata.ts` |
| Every MCP address | `<node>/v1/mcp` and `<node>/mcp` (every tool), and `<node>/v2/mcp/primitives`, `agent`, `appdev`, `service`, `admin`, `commerce`, `chat`, `full` | `aimeat/src/tool-catalog/surfaces.ts` (`V2_ROLES`) |

The recommended address for Copilot Studio is `/v2/mcp/primitives`: a few tools, with `aimeat_discover` and `aimeat_invoke` to find and run every other capability of the node. Do not write a tool count into the agent's description or instructions; the surface's list in `aimeat/src/tool-catalog/surfaces.ts` is the count, and it changes.

What the node operator checks in front of the node:

- [ ] The node is reachable from the internet over HTTPS (both Microsoft components call from Microsoft's cloud).
- [ ] The token request comes from Microsoft's servers **without a `User-Agent` header**. A firewall, WAF or bot filter in front of the node must not drop it. The node itself accepts it.
- [ ] The node may connect out to `https://global.consent.azure-apim.net` (the client metadata document).
- [ ] When the operator allows only approved AI programs (`AIMEAT_AGENT_APPROVED_CLIENTS`), the program Copilot Studio states is on `AIMEAT_AGENT_APPROVED_CLIENT_LIST`. Its first refused sign-in shows it in the AI tool inventory with the name to add ([13 Apps, agents and endpoints](13-apps-agents-endpoints.md#ai-chats-connected-over-mcp)).

## What the Microsoft tenant needs (IT administration)

- [ ] The agent's maker has the **Environment Maker** role in the Power Platform environment. The former Bot Author role is no longer used for this.
- [ ] Each co-author has their own Environment Maker role, shared one person at a time, not through a group.
- [ ] Testers are in a security group (security enabled, preferably mail enabled) that has the ChatBotReaders permission, for example the Basic User role through a group team.
- [ ] The **tenant DLP policy**, page *Custom connectors*: a URL pattern for the node in the **Business** group, above the last `*` row. The pattern form that worked was `https://<node-host>*`; both `https://<node-host>*` and `https://<node-host>/*` were added.
- [ ] The connector is in the same DLP group (Business) as the agent's other Copilot Studio connectors.
- [ ] The same policy holds no custom connector classified **by name** with PowerShell: a name classification takes precedence over the URL patterns.
- [ ] **Copilot Credits for the environment**: a pay-as-you-go billing plan (an Azure subscription) with **Copilot Studio** in its product list, and the environment linked to it. Its state goes from *Provisioning* to *Enabled* in a few minutes.
- [ ] A monthly limit per agent (*Licensing > Copilot Studio*), so that consumption cannot run away.

## Steps in Copilot Studio

Observed in the new Copilot Studio editor on 2026-12-18.

1. Copilot Studio, the right environment, *Agent*. The new editor has no description field and no separate switch for generative orchestration: orchestration is generative by default.
2. Name and instructions.
3. *Tools > Add > Model Context Protocol (MCP)*: name, description, URL `https://<node-host>/v2/mcp/primitives`, authentication *OAuth 2.0*, type *Dynamic (with discovery)*, *Add*.
4. *Select a connection > Create new connection > Create*. The person signs in to the node and picks or creates an agent identity.
5. *Add*. Open the tool: *Authentication* = **End user account**. The tool list loads; keep *Allow all* on.
6. *Settings > Safety & access*: *Authentication* = *Authenticate with Microsoft*. A tenant DLP policy may block "No authentication".
7. Save, and test in *Preview* with **New chat**.
8. Publish, choose the channels, and share with the security group.

## Pitfalls

Each row is a symptom, its cause and the fix, as seen on 2026-12-18.

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 1 | "Agent creation, editing, and preview aren't available with your current permissions." The editor locks. | The maker has no Environment Maker role. | IT adds the role. Reload the page. |
| 2 | *Add MCP server*: "Can't create MCP server. Try again." | A node older than commit 2c5e2493c: no protected-resource metadata at the address's own `/.well-known` path (404). | Update the node. A node of 4.7.0 from that commit onwards answers it. |
| 3 | A new attempt: "Choose a different server name. This name is already in use." | The failed attempt left a half-made connector (`shared_new-...`). | Do not reuse it. Add the server under a new name, and delete the old connector in *Power Automate > Custom connectors*. |
| 4 | Creating the connection: "...policy "&lt;policy name&gt;" blocked it." | The tenant DLP policy blocks custom connectors (`*` = Blocked). | Add the node's URL pattern to the Business group (the tenant list above). |
| 5 | "Unable to sign in. Please try again.", while the node's log shows the token request answered 200. | A half-made connector (pitfall 3), or the pop-up window and the consent service being unreliable. | Add the server again under a new name. Press *Create* again if needed (it took about three attempts). Allow pop-up windows. |
| 6 | Tools: "Couldn't load MCP tools. The MCP server rejected the request (HTTP 444)." The node receives no request at all. | **Not the node and not nginx.** Microsoft's connector runtime refuses the call by its own DLP check: the call's real answer says *"Request blocked due to data loss prevention (DLP) or advanced connector policies (ACP) ... parameter 'backendurl'. Last refresh: ..."* | The runtime reads the DLP policy from its own cache. The tools loaded about two hours after the DLP change. Wait: a new connection or a new server does not help. |
| 7 | As 6, and `Last refresh` is later than the DLP change. | The DLP rule is wrong: its form, its order, or a connector classified by name. | The pattern as `https://<node-host>*`, above the `*` row, in the Business group. Remove the name classifications (`Remove-CustomConnectorFromPolicy`). |
| 8 | "This agent can't respond because its environment is out of Copilot Credits." | The environment has no credits. | Put Copilot Studio in the billing plan's product list and link the environment. Wait for *Enabled* and test with *New chat*. |
| 9 | Power Automate shows the connector with "No authentication" and `securityDefinitions: {}`. | The dynamic MCP OAuth is stored in the connection's parameters, which that editor does not show. | Normal, not a fault. Do not edit the connector in Power Automate. |
| 10 | "We couldn't share the connection for ... with the agent." | End-user credentials: each person creates their own connection. | Expected. It went away once the connection was made. |
| 11 | The credit counter in the preview does not move on follow-up questions; *Monitor* shows 0. | The counter is an estimate, and *Monitor* shows consumption only after the agent is published. | Estimate from the price list (below). |

## Finding the real error

The Copilot Studio page shows only a code (for example "HTTP 444"). The cause is in the answer of a background call, `POST https://<environment>.environment.api.powerplatform.com/copilotstudio/connectors/<connector>/modelcontextprotocol/listtools`. That call did not always show in the browser's network log. What worked was to wrap `fetch` in the page's console, then press *Try again* in the tool's settings:

```js
const orig = window.fetch; window.__lt = [];
window.fetch = async function (input, init) {
  const url = typeof input === 'string' ? input : input.url;
  const res = await orig.apply(this, arguments);
  if (/modelcontextprotocol/.test(url)) window.__lt.push({ status: res.status, body: (await res.clone().text()).slice(0, 3000) });
  return res;
};
// Press Try again, then read: window.__lt
```

- `Last refresh` in that answer says when the runtime last read the DLP policy. A time before the DLP change means: wait.
- On the node: when the token request answered 200 and no request reaches an MCP address after it, the block is on Microsoft's side (DLP, credits or the connector), not in the node.

## Cost

Copilot Studio is billed in Copilot Credits; pay-as-you-go is 0.01 USD a credit. Microsoft's price list on 2026-12-18: a generative answer 2 credits, an agent action 5 credits, and each MCP tool call is an agent action. A person with a Microsoft 365 Copilot licence is not charged.

| Test | Steps | Credits (estimate) |
|---|---|---|
| Read the node's handbook and answer | 2 tool calls | 33 (the preview counter) |
| Build and publish a calculator app | 15 tool calls | 80 to 140 |
| A to-do list app that saves its data, with a premium model | 62 steps, one question back to the person | 200 to 350 |

Reading the handbook at the start of each conversation adds about 10 credits to every conversation. A Copilot Studio agent suits **the first contact**: questions, search, and starting workflows that already exist. Building apps and workflows costs less with tools at a fixed price (for example Claude Code or a Claude team plan) connected to the same node over MCP.

## Limits

- The two Microsoft DLP checks are separate, and the runtime's cache decides when a DLP change takes effect. Microsoft says a changed data policy is in full force within an hour in most cases and within 24 hours in the most extreme ones ([latency considerations](https://learn.microsoft.com/en-us/power-platform/admin/wp-data-loss-prevention), read 2027-01-02). It names no separate time for the connector runtime's cache; it was about two hours here. Plan a day between the policy change and the first use.
- Copilot Studio shows only a status code for a refused MCP call. The real reason needs the console method above.
- The node cannot see a request that Microsoft refuses before it leaves Microsoft, so the node's logs cannot diagnose pitfalls 4 to 8.

## Open questions

None.

## Sources

- Share agents with other users (Environment Maker, ChatBotReaders, security groups): https://learn.microsoft.com/en-us/microsoft-copilot-studio/admin-share-bots
- Copilot Studio security and governance: https://learn.microsoft.com/microsoft-copilot-studio/guidance/sec-gov-phase3
- DLP for custom connectors (URL patterns, their order, classification by name): https://learn.microsoft.com/en-us/power-platform/admin/dlp-custom-connector-parity
- Copilot Studio and data policies (MCP uses Power Platform connectors): https://learn.microsoft.com/microsoft-copilot-studio/admin-data-loss-prevention
- Credits and capacity, limits per agent: https://learn.microsoft.com/power-platform/admin/manage-copilot-studio-messages-capacity
- Pay-as-you-go billing plan: https://learn.microsoft.com/power-platform/admin/pay-as-you-go-set-up
- Copilot Credits price list: https://learn.microsoft.com/microsoft-copilot-studio/requirements-messages-management
- Copilot Studio licensing guide (0.01 USD a credit): https://www.microsoft.com/licensing/guidance/microsoft-copilot-studio
- OAuth Client ID Metadata Documents and protected-resource metadata in MCP: https://modelcontextprotocol.io/specification
