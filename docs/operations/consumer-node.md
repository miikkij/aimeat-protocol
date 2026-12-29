# A node for customers who do not know each other, step by step

For the operator, or the operator's AI, that sets up one AIMEAT node and sells accounts on it to
people who do not know each other. No customer sees another customer's content, or the profile of
another customer, unless a customer shares something or makes it public. The setting that does this is
`AIMEAT_NODE_MODE=consumer`. What it changes, setting by setting:
[One node for many customers](../it-adoption/18-scope-and-deployment-patterns.md#one-node-for-many-customers).

Steps 3 to 7 were run on 2026-12-26 on a node process with an empty PostgreSQL database and a test
mail server, at a local address. Step 2 (DNS, certificates, proxy) follows the production guide and was
not part of that run.

## Before you start

- **Use a new node.** Do not turn the mode on on a node that already has people. The mode gives new
  content other defaults and changes nothing that exists: what was public stays public, and accounts
  that people registered themselves stay.
- **On a server that already runs a node**, the new one gets its own folder with its own `.env`, its
  own database, its own port, its own node id, its own service unit and its own names in DNS. Change
  nothing in the other node's files.
- **The node version must have the setting.** Run `aimeat config` in the folder of step 3, after you
  wrote the `.env`. It must print `AIMEAT_NODE_MODE [env]`. An older version does not know the setting,
  and starts as an ordinary node where anybody can register.
- You need: a PostgreSQL database, a domain name, a reverse proxy with certificates, and an account at
  a mail service that the node can send with. A customer signs in with a link sent by email, so
  without mail nobody but the operator gets in.

## 1. Install the node

Install it as in [Build and operate a node](../coding-guidelines/getting-started.md#build-and-operate-a-node).
The service unit to adapt is [aimeat.service](../../aimeat/deploy/aimeat.service).

With `docker compose`, the compose file passes only the settings its `environment:` list names. Add the
settings of step 3 to that list, or in a `docker-compose.override.yml`. A setting that is only in the
`.env` file beside the compose file does not reach the node.

## 2. Names, certificates and the proxy

Follow [Production deployment](production-deployment.md). Two names need extra care here:

- **Apps need their own names** (`apps.example.org` and `*.apps.example.org`). Customers publish apps,
  and one customer may open another's public app. On its own name an app cannot read the sign-in of the
  person who opens it.
- **The page host** (`AIMEAT_PAGE_HOST`) is for the HTML pages customers make in their workspaces.

Let the proxy pass WebSocket connections on `/v1/connect/tunnel`. The customers' computers connect there.

## 3. Write the settings

One `.env` file in the folder the node starts in, readable by the node's user only (`chmod 600`):

```bash
AIMEAT_NODE_MODE=consumer

AIMEAT_NODE_ID=<a node id of its own>
AIMEAT_BASE_URL=https://example.org
AIMEAT_PORT=40050
AIMEAT_BIND_HOST=127.0.0.1            # when the proxy runs on the same machine
AIMEAT_TRUST_PROXY=<hop count or proxy subnet>
AIMEAT_SECURITY_PROFILE=public

AIMEAT_STORAGE=postgres-kysely
DATABASE_URL="postgresql://<user>:<password>@<host>:5432/<an empty database>?schema=public"

AIMEAT_ADMIN_PASSWORD=<long and random>
AIMEAT_ENCRYPTION_KEY=<64 hex characters: openssl rand -hex 32>
AIMEAT_KEY_PASSPHRASE=<long and random>

AIMEAT_APP_HOST=apps.example.org
AIMEAT_APP_ORIGIN_ENABLED=true
AIMEAT_PAGE_HOST=pages.example.org

AIMEAT_EMAIL_ENABLED=true
AIMEAT_SMTP_HOST=<mail server>
AIMEAT_SMTP_PORT=587
AIMEAT_SMTP_USER=<user>
AIMEAT_SMTP_PASS=<password>
AIMEAT_SMTP_FROM="Example <noreply@example.org>"

AIMEAT_OPERATOR_NAME="<who runs this node>"
AIMEAT_OPERATOR_EMAIL="<privacy contact>"
```

- **The name of the storage setting is `AIMEAT_STORAGE`.** Without it the node keeps everything in
  memory and loses it at the next restart.
- **Never change `AIMEAT_ENCRYPTION_KEY` after the first start**, and store it with
  `AIMEAT_KEY_PASSPHRASE` outside the server too. With another key the node refuses to start.
- **Do not set the settings the mode gives.** A value you set wins over the mode's. If you want one of
  them different, set that one, and read what the start log says about it.
- **Leave `AIMEAT_EMAIL_CONFIRMATION_REQUIRED` unset.** An account made in step 6 has a verified address
  from the start, and the first operator has no address yet and could not sign in.
- **Do not set `AIMEAT_CONTENT_ACCESS=signed-in`.** That is for a company node.

Then run `aimeat validate` in the same folder and correct every error it prints. The rest of the operator's
details are in `aimeat/.env.example`, and the hardening list is
[09 Hardening guide](../it-adoption/09-hardening-guide.md).

## 4. Start it and read the start log

| The log says | It means |
|---|---|
| `Storage:   postgres-kysely` | The database is in use. With `memory`, stop and correct `AIMEAT_STORAGE` |
| `Setup code: …` | The code for step 5. It works once |
| `NODE MODE: …` | One of your settings takes something away from the mode. The line names it. No such line is the right answer |

`GET /v1/health/ready` answers 200 when the node is ready.

## 5. Make the first operator

Open `https://example.org/v1/setup/wizard`, enter the setup code from the log, and choose the
operator's name and password. Then sign in and:

1. add an email address to the operator's account and verify it (this also shows that mail works),
2. turn on two-step sign-in,
3. open `/v1/admin?tab=config` and look at `registration.mode`. Its value is `provisioned` and its source is
   the mode,
4. when the node pays for the customers' AI with its own key (`AIMEAT_OPENROUTER_INSTANCE_KEY`), open the
   Security page and set the alert "AI key out of money" to email. When that key is empty, AI stops for
   every customer who has no key of their own.

## 6. Make a customer's account

Nobody can register, and no invitation makes an account. The operator makes each account with an
**install set**, or the operator's AI does it with the tool `aimeat_admin_install_set`.

**Once: publish the package that says what every new account starts with.** It may be empty. Keep it
`private`: the node reads it with the rights of the operator who applies the set. The packages it lists in
`packages` are installed by the customer, so each of those must be one the customer may read.

```bash
TOKEN=<the operator's token>
curl -X POST https://example.org/v1/packages -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" --data-binary @bundle.json
```

```json
{
  "name": "customer-account",
  "description": "What every customer account starts with",
  "category": "utility",
  "visibility": "private",
  "components": [{
    "id": "install-bundle", "type": "memory", "label": "Install bundle", "dependencies": [],
    "content": "{\"spec\":\"aimeat.install-bundle/1\",\"name\":\"Customer account\",\"packages\":[],\"organisms\":[],\"agents\":[]}"
  }]
}
```

The answer has `packageGroupId`, for example `customer-account::<operator>`. To give every new account
apps or a ready workspace, list them in `packages` and `organisms`.

**For each customer: apply a set.** Send it first with `"dry_run": true`. That answer lists every problem
and writes nothing.

```bash
curl -X POST https://example.org/v1/install-sets/apply -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" --data-binary @customer.json
```

```json
{
  "install_set": {
    "spec": "aimeat.install-set/1",
    "bundle": { "group_id": "customer-account::<operator>" },
    "owner": { "name": "alice", "email": "alice@example.com", "display_name": "Alice" }
  },
  "dry_run": true
}
```

The customer gets an email with a sign-in button that works once, for 7 days. Later the customer
chooses "Email me a sign-in link" on the sign-in page. The same set applied again makes nothing twice.

- **Send one set per customer.** The people listed in `members` of one set belong together, so never put
  two customers in the same set.
- **Do not use an organisation's directory (SCIM) for consumers.** It verifies only addresses in the
  organisation's own domains, so a customer with an ordinary mailbox could not sign in by email.

**To give one customer the limits they bought**, open the menu (⋯) of the customer's row on the admin
page Accounts and operators and press "Limits", tell your AI "give alice 40 agents and 10 GB of files", or call:

```bash
curl -X PUT https://example.org/v1/admin/owners/alice/limits -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"limits":{"agents":40,"files_mb":10240,"ai_monthly_usd":5}}'
```

A number is the customer's own, and `null` gives the server's setting again. `GET` on the same address
lists every limit. A smaller number deletes nothing: the customer adds no more until they are under it. The
customer reads the change in their account history. `ai_monthly_usd` is what the customer's AI calls may
cost your key in a calendar month. The customer's own daily AI budget, 1 USD unless they change it, holds
beside it.

**To keep a customer from changing anything without closing the account**, for example while a bill is open,
choose "Set to read only" in the same menu, or call:

```bash
curl -X PUT https://example.org/v1/admin/owners/alice/read-only -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"on":true,"reason":"Your invoice of 1 December is open."}'
```

The customer signs in, reads and exports, and reads your reason when a change is refused. They can also end a
subscription or its renewal, take away an access they gave (an agent, an access token, an app's permission, a
share) and delete the account. An app reads the refusal without your reason. An outside program that has an
incoming webhook of the account still delivers to it. What the server does by itself in the customer's name
waits: schedules, workflows, automatic replies, living documents, reports and payment reminders.
`{"on":false}` lets the account write again.

**To stop an account**, use the admin page or `POST /v1/admin/owners/<name>/disable`. It ends the customer's
sessions at once and deletes nothing.

## 7. Prove that customers are separate

Make two test accounts with two addresses of your own, and check each line:

| Do this | Right answer |
|---|---|
| Without signing in: `POST /v1/ghii` with a name and a password | 403 `REGISTRATION_CLOSED` |
| As the second customer: `GET /v1/ghii/username-available?name=<the first customer>` | 403. The node does not tell which names exist |
| As the first customer, make a board and give no visibility | the board is `private` |
| As the second customer, open the list of boards and the contacts | nothing of the first customer. The operator may be there, because the welcome message comes from the operator |
| As the operator: `GET /v1/admin/exposure` | what is public on the whole node, by kind. On a new node: only what you published yourself |

Two calls still tell a program that does not sign in whether an exact account name is in use:
`POST /v1/ecosystem-apps/hello`, with which an outside app asks that person for a connection, and
`POST /v1/agents/device-authorize`, with which an agent does. Both answer 404 `NO_ACCOUNT` for a name
nobody has, and give nothing else about the person.

Delete the two test accounts afterwards. Their names are not given to anybody again, so do not use a name
a customer could want.

## 8. Name the moderators and try one report

The mode turns on what moderation needs: a closed account's content is off the internet, a decision needs
a reason and holds, and anybody can report content without an account.

- Give the role to a person: tell your AI "make alice a moderator" (`aimeat_admin_moderator_set`), or call
  `POST /v1/admin/roles/grant` with `{ "owner": "alice", "role": "moderator" }`. A moderator reads the
  reports, and reads, hides and deletes content. Private content opens to a moderator only when a person who
  could read it reported it; an operator opens the rest. A moderator reaches no settings, and only the operator
  closes or erases an account.
- Name two people, or be ready to decide appeals yourself: whoever made a decision does not decide its appeal.
- Open an app, open its information panel and press "Report this app". The page `/v1/report` opens with the
  address filled in. Send the report. The operator and each moderator get a notification.
- Ask your AI for the open reports (`aimeat_admin_flags`), read the content
  (`aimeat_admin_content`) and decide (`aimeat_admin_content_decide`: hide, show or delete, with a
  reason). The person whose content it is reads the reason and can appeal.
- Set a contact address (`AIMEAT_SITE_CONTACTS`): the report page has a link to it for a person who wants an
  answer.

The limits every account starts with are in the same table of [the adoption package](../it-adoption/18-scope-and-deployment-patterns.md#one-node-for-many-customers), and step 6 says how one customer gets their own.

## 9. Before the first real customer

- Turn on backups and restore one on another machine: [Backup and restore](backup-and-restore.md).
  What one customer has lost comes back [without touching the others](backup-and-restore.md#one-account-from-a-backup).
- Go through the [hardening guide](../it-adoption/09-hardening-guide.md).
- Read the operator's texts on `/v1/privacy` and `/v1/terms`: they must name who runs this node.
- **Check what your extensions store.** An extension's record is public when its code does not name a
  level: `ctx.memory.set(key, value)` stores it so that anybody who knows the extension's name and the
  key reads it without signing in. The mode does not change this. Before you offer an extension to
  customers, read its code, or ask its author, for every write that holds a customer's data. Each of
  them must say `ctx.memory.set(key, value, { visibility: 'private' })`. A record stored before the
  code was corrected stays public until the extension writes it again or deletes it. The rule is in
  [Extension memory architecture](../coding-guidelines/extension-memory-architecture.md).
- **Decide who installs extensions.** Every customer can, and the same rule applies to what they install.
  With `AIMEAT_EXT_INSTALL_ROLE=operator` only the operator's account does, so every extension on the
  node is one you have checked.

## The calls of a program that sells accounts

A shop makes and holds the accounts with an agent of the operator that has the permissions
`operator:admin` and `memory:write`. Every call can be sent again when no answer came: the second one
changes nothing.

| The shop does | Call | The same call again |
|---|---|---|
| Makes an account | `POST /v1/install-sets/apply` (step 6) | makes nothing twice |
| Asks where an account is | `GET /v1/admin/owners/{name}/state`: `active`, `read_only`, `closed` or `deleted` | the same answer |
| Sets the bought limits | `PUT /v1/admin/owners/{name}/limits` | the same limits |
| Holds an account | `PUT /v1/admin/owners/{name}/read-only` with `{"on":true,"reason":"…"}` | `changed: false` |
| Lets it write again | the same address with `{"on":false}` | `changed: false` |
| Starts an export for the customer | `POST /v1/owners/{name}/exports` | 409 `EXPORT_RUNNING` with the export that runs in `details.export`. The customer downloads the file; the shop gets no download link |
| Gives, renews or ends an agent computer | `PUT` and `DELETE /v1/admin/owners/{name}/computers/{ref}` ([Agent computers](#agent-computers)) | `changed: false` |
| Closes and opens an account | `POST /v1/admin/owners/{name}/disable` and `/enable` | stays closed, or open |
| Deletes a closed account | `DELETE /v1/admin/owners/{name}` | `already_deleted: true` |
| Brings back what a customer lost | `POST /v1/admin/owners/{name}/restore` with `{"backup":"…"}`, then `GET` of the same address ([One account from a backup](backup-and-restore.md#one-account-from-a-backup)) | brings nothing twice |

- **The order when a customer stops paying:** read only, then the customer has time to export, then closed,
  then deleted. A deletion cannot be undone, and the name is not given to anybody again.
- **A deleted account is not restored from a backup.** Close the account first and delete it later: a closed
  account comes back with everything it has when you open it.
- **An operator's own account** cannot be read only. The answer is 409 `CONFLICT`.
- **After a restore of the whole node from a backup**, let the shop read the state of every account and send
  its calls again. The backup does not know what was made, limited or paid after it was taken.

## Agent computers

An account's agents need a computer to run on. A customer can connect their own, and you can sell one that you
run: one container or virtual machine for one account. The node does not start or stop it. The node gives it
its identity, shows it to the customer and ends its keys.

Set these on the node, then restart it:

| Setting | Value | Why |
|---|---|---|
| `AIMEAT_AGENT_OPERATOR_ANCHORS` | `true` | Without it the node refuses to give an account a computer |
| `AIMEAT_CONNECT_TUNNEL_ENABLED` | `true` | Consumer mode gives this value. On a node without the mode, set it: a computer connects through it. While it is off, a new order gets 503 `FEATURE_DISABLED` |
| `AIMEAT_SITE_STORE_COMPUTER_URL` | the page of your shop | The customer's page "Your computers" and their AI offer it. Empty: none is offered |

**From an order to a working computer**

1. Start the container with an empty disk. It makes an Ed25519 key pair and gives your program the public
   key only. The private key never leaves the container.
2. Send `PUT /v1/admin/owners/{name}/computers/{ref}` with `{"public_key":"…","name":"…"}`. `ref` is your own
   order number. The answer has `connector_id` and `anchor` (its `name` and `gaii`).
3. Write three files into the connector's home (`AIMEAT_HOME`):
   - `install-id`: the `connector_id`.
   - `keys/<anchor name>@<account>.key`: `{"privateKey":"…","publicKey":"…","kid":"…","gaii":"…","nodeId":"…"}`, readable
     by its own user only. `kid` is the RFC 7638 thumbprint of the public key.
   - `agents/<account>/<anchor name>/config.yaml`: `node_url: <the node's address>` and `anchor: true`.
4. Start `aimeat connect serve --http` and the crew runtime. The customer gets a notification that the computer
   is ready, and presses one button on the Agents page to get their first agents.

**While it runs**

| What happens | What your program does |
|---|---|
| You want to know how it is | `GET` of the same address: `waiting`, `online`, `offline`, `detached` or `removed`, and how many agents are on it |
| A bill is open | Send the `PUT` again with a `notice` in the customer's language, and stop the container. The agents' work waits. Start it again when the bill is paid, and take the text away with `"notice":null` |
| The disk is lost, or you make the container again | Make a new key pair and send `PUT …/{ref}/key`. The keys that were on the old disk end, and the agents start on the new one by themselves. Write the three files again: the anchor has another name |
| The customer removed the computer from their list | The state is `detached`, the keys on it have ended, and the order still runs. Ask the customer, then end the order or send a new key |
| The order ends | `DELETE` of the same address, then destroy the container and its disk. The customer's agents and their data stay on the node |

- **Every container makes its own key pair.** An image or a copied disk must not carry one: the node refuses a key
  that another computer has (`KEY_IN_USE`) and a key that has ended (`KEY_ENDED`).
- **A `503 RETRY` means that another call changed the same computer at the same time.** Send the call again.
- **Do not back up the disk of a container.** Everything a customer owns is on the node, and a copy of the disk
  is a copy of their agents' keys. A lost disk is made again with a new key.
- **Keep the containers away from everything else.** A customer decides what their agents do, so the code in the
  container is not yours. Put the containers on a host of their own, and let a container reach only the node
  and the public internet: not your own network, not the host, not another customer's container.
- **Limit each container**: memory, processor, disk and processes. One customer's agents must not take what the
  others paid for.
- **Let nobody but you decide what the container runs.** Set these in the environment of the crew runtime's
  process (crewaimeat), not in a file on the disk that an agent could change:

  | Setting | Value | Why |
  |---|---|---|
  | `CREW_DEFINITIONS_ONLY` | `true` | An agent runs only a definition the node holds, never a program file, and its browser opens no address of your own network |
  | `CREW_TOOLS_DENY` | the ids of tools, with commas between them | Tools this size does not offer, for example the browser |
  | `SPAWN_MAX_WORKERS` | how many agents may work at the same time | The usual value of 8 is too much for a small container |
  | `SPAWN_RUN_TIMEOUT_S` | the longest run in seconds | One task cannot hold the computer |
  | `SPAWN_FAIL_ENDED_TASKS` | `true` | A run that was ended (too long, no memory, full disk) closes its task with the reason, and the customer sees it |
  | `SPAWN_STATS_RETENTION_DAYS`, `SPAWN_MEDIA_RETENTION_DAYS`, `SERVE_LOG_MAX_MB` | fitted to the disk | Without them old statistics and pictures stay, and the disk fills |
- **Stop the crew runtime first, then the connector.** Send `SIGTERM` to the crew runtime's own process and wait
  `SPAWN_STOP_GRACE_S` and 20 seconds more: the runs that are going on end in order. The container's first
  process must collect ended child processes (`tini`, without `-g`).
- **Ask the container how it is** with `python -m crewaimeat.health --not-sold`.
- **An account's own limits still hold.** The number of agents is a limit of the account (step 6), and the
  AI calls of the agents are paid like the customer's other AI calls.

## What the node does not do yet

| Not there | Until then |
|---|---|
| A shop: a page where people buy, and payments | Your own shop sends the calls above |
