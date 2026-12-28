<!--
@file connecting-an-outside-account.md
@description Outbound connections: how a person attaches their own Gmail, Google or Microsoft
  calendar, Outlook, SharePoint and OneDrive, LinkedIn, X, Mastodon, Bluesky, YouTube, Facebook Page,
  Instagram or Reddit account to this node, what the node can then do with it, and what it
  deliberately cannot. Covers the read direction, the send direction, the write direction (files and
  calendar events), bring-your-own application, the Google alias path, and Microsoft's three
  differences.
@version-history
  2026-12-25 — A post that waits: who answers it, where, and what the node sends by itself (security
    review, decisions of portions 53 and 54).
  2026-12-25 — An outcome nobody confirmed, the callback address of one server, what the switch stops,
    and what one permission given to an app covers (security review portion 54).
  2026-12-11 — Calendar writing (google-calendar-write, microsoft-calendar-write), the Microsoft
    calendar read, AIMEAT_CONNECT_MICROSOFT_CALENDAR, aimeat_calendar_event_add, the publish history
    retention setting; the chat tool list is the 13 the catalog holds.
  2026-11-30 — AIMEAT_CONNECT_GOOGLE_SERVICES: which services the node's own Google app offers.
  2026-11-28 — google-calendar (read-only, the events resource) and the `resources` list in provider
    discovery.
  2026-11-15 — facebook, instagram and reddit in the provider list and the configuration, and the
    history and replies tools; which settings change without a restart.
  2026-11-02 — SharePoint and OneDrive: the microsoft-files read/write pair, the token-free download,
    the write route and Sites.Selected.
  2026-09-26 — The agents' button is the owner's one tap, POST /v1/agents/{name}/read-through.
  2026-09-26 — An unverified alias is refused naming only the alias asked for; the one-time notice
    names the owner's agents too, and an agent refused the read endpoint is told what to do.
  v1.0.0 — 2026-08-26 — Initial. The subsystem had shipped without a document, so the only way to
    learn it was to read providers.ts.
-->

# Connecting an outside account

A **connection** is one person's own account at an outside service, attached to this node so their
apps and their agents can use it in their name. Their Gmail. Their company LinkedIn page. Their
Mastodon server. The node holds the credential, sealed; the account stays theirs, and disconnecting
it stops everything at once.

Two directions, and they are separate on purpose.

**Reading** answers "what does my own account already know". Mail is the case that makes it obvious:
a person forwards themselves an invoice, a booking, a meter reading, and it is in a mailbox no
tool of theirs can see.

**Sending** puts something out under their name: a post, a message, an email that leaves from their
own address, passes their domain's SPF and DKIM checks, and is stored in their own Sent folder, a
file in their SharePoint, or an event in their calendar.

## Read and send are different consent

Gmail is two providers, `google-mail` and `google-mail-send`, and Outlook is two, `microsoft-mail`
and `microsoft-mail-send`. A calendar is two as well: `google-calendar` and `google-calendar-write`,
`microsoft-calendar` and `microsoft-calendar-write`. This is not tidiness. A permission that is never requested cannot be
misused, cannot leak, and does not have to be explained on a consent screen to somebody who only
wanted their invoices read. `google-mail` asks for `gmail.readonly` and nothing else: it cannot
send, cannot delete, cannot modify, because those scopes are not in the request.

A surface may group the pair as one card with two switches (what a person sees is one mailbox with
two permissions), but they are two authorisations, granted separately and revocable separately.

The full list, from `GET /v1/connections/providers`:

| id | what it does | capability |
|---|---|---|
| `google-mail` | reads Gmail, lists the verified send-as aliases | `read-mail` |
| `google-mail-send` | sends through that Gmail | `send-mail` |
| `microsoft-mail` | reads Outlook / Exchange Online | `read-mail` |
| `microsoft-mail-send` | sends through it | `send-mail` |
| `microsoft-files` | reads SharePoint and OneDrive: sites, libraries, files, lists | `read-files` |
| `microsoft-files-write` | writes there too: files, folders, list rows | `read-files`, `write-files` |
| `google-calendar` | reads the events of the main Google calendar, and changes nothing (`calendar.readonly`) | `read-events` |
| `google-calendar-write` | adds an event to a Google calendar the person owns, and reads nothing (`calendar.events.owned`) | `write-events` |
| `microsoft-calendar` | reads the events and the list of calendars of a Microsoft (Outlook) account, and changes nothing (`Calendars.ReadBasic`) | `read-events` |
| `microsoft-calendar-write` | adds an event to a Microsoft calendar, and reads nothing (`Calendars.ReadWrite`) | `write-events` |
| `linkedin` | publishing | `publish-post` |
| `x` | publishing a post, a thread or an article, metrics and the replies to a post | `publish-post`, `publish-thread`, `publish-article`, `read-metrics`, `read-replies` |
| `bluesky` | publishing, metrics and the replies to a post | `publish-post`, `read-metrics`, `read-replies` |
| `mastodon` | publishing, metrics and the replies to a post | `publish-post`, `publish-video`, `read-metrics`, `read-replies` |
| `youtube` | publishing a video, metrics and the replies to it | `publish-video`, `read-metrics`, `read-replies` |
| `facebook` (a Facebook Page), `instagram`, `reddit` | publishing, metrics and the replies to a post | `publish-post` or `publish-image`, `publish-video`, `read-metrics`, `read-replies` |

Every entry says whether **this node** holds an application for it. When it does not, somebody who
brings their own application can still use it, so a missing registration removes an option from
nobody. Every entry also names its `resources`: what can be read from a connection to it through
`POST /v1/connections/{id}/read/{resource}` (`events` on `google-calendar`; `events` and `calendars`
on `microsoft-calendar`), and an empty list when nothing can.

## How a connection is made

```
POST /v1/connections/start   { provider, mode: 'personal', return_url? }   → { authorize_url }
```

The answer is an address for a **person** to open. They see at the provider exactly what is being
asked for and approve it there. Nothing on this node can approve it for them, and fetching the
address without giving it to the person does nothing.

**The callback finishes only in the browser that the round belongs to** (since 2026-10-09). When the
owner starts the round on a page of this node, the answer sets an httpOnly cookie on the callback
path and `authorize_url` is the provider's address. When anybody else starts it (an agent, a CLI, an
MCP tool), `authorize_url` is the node's own page `/v1/oauth-round?state=…` and `owner_confirms` is
true: the owner opens it signed in, confirms (`POST /v1/oauth-rounds/{state}/approve`), and goes on to
the provider from there. A callback from any other browser is refused with 403 and connects nothing,
so an address given to somebody else cannot put their account under the starter.

**An agent's accounts are its own, and its owner sees them.** An agent connects under its own
identity, so only that agent can use the account. The owner in person lists every account their
agents and their outside apps connected with `GET /v1/connections/agents` (Settings & Controls > Access and security, "Accounts your agents connected")
and takes one away with `DELETE /v1/connections/agents/{id}`; an agent, an app and another owner are
refused. Deleting an agent deletes its connections and its own app registrations with it, and so does
removing an outside app or erasing the account. The node then asks each provider to end the access, as a
disconnect does: at most five requests at once, five seconds for each and fifteen in all, after the
deletion is done, so a provider that does not answer neither stops nor delays it. The answer lists what
was not ended in `provider_access_left`, with the reason (`no_answer`, `not_possible`, or `still_used`
when another connection of the same person uses the account there), and the owner gets a notice that
names the accounts to remove in the service's own settings.

PKCE throughout, with the `state` nonce held server-side rather than round-tripped. The provider
redirects to `GET /v1/connections/callback`, the node exchanges the code, seals the credential with
AES-256-GCM and asks the provider who the account belongs to, so the connection has a name and a
key to deduplicate on. Refresh is single-flight: ten calls arriving at once against an expired token
produce one refresh, not ten.

A service that runs on many servers, such as Mastodon, gets a callback address for each server:
`GET /v1/connections/callback/{32 hex characters}`, made from the server's origin
(`src/services/connections/internal/issuer.ts`). The node registers its application at the server with that
address, so an answer of one server cannot finish a sign-in that was started with another. When the
provider names itself in the answer (`iss`, RFC 9207), the node compares that too, before it exchanges
the code. A server where the node registered its application earlier keeps the plain address.

`DELETE /v1/connections/:id` revokes at the provider where the provider supports it, and deletes the
credential either way, together with what the account's owner allowed apps to publish through it. It
works also while the operator has outbound connections switched off. The lists (`GET /v1/connections`,
`GET /v1/connections/agents` and `aimeat_connection_list`) answer then too, with
`connections_enabled: false`, so the person sees what is stored and can disconnect it.

**A connection belongs to the exact principal that made it.** An account the owner connected in
their own browser does not appear to their agent, and one member of a team cannot send through
another's mailbox. A mailbox is the most private thing on this node, and inheriting one silently is
not a permission anybody knowingly grants.

## Bring your own application

A node operator does not have to register an application for every service, and one tenant's Entra
registration cannot be shared anyway.

```
PUT    /v1/connections/clients    { provider, client_id, client_secret, tenant? }
GET    /v1/connections/clients
DELETE /v1/connections/clients/:provider
```

The secret is sealed the same way a credential is. `tenant` is Microsoft-only: a single-tenant Entra
registration needs its own tenant id in the authorize and token URLs, and `common` is the default
for multi-tenant.

## Reading

```
POST /v1/connections/:id/read/:resource    { …parameters }
```

**The caller names a RESOURCE and supplies parameters; the node builds the URL.** That direction is
the security property. A provider declares an allowlist of resources (`messages`, `message`,
`attachment`, `profile`, `sendAs`), each with the scopes it needs and a function that constructs the
URL from validated parameters. Ids that go into a path are pattern-checked rather than trusted. A
caller cannot point a sealed credential at an address this node never meant to send it to, because
the caller never supplies an address.

Narrow the query before widening it. The `query` parameter is the provider's own search syntax
(`from:lasku@example.com has:attachment newer_than:90d`), and it is the difference between a useful
answer and forty thousand messages. Reading a whole mailbox to see what is in it is not a search.

Gmail returns a message as a **tree of parts** with the text in base64url, which is not base64:
`-` for `+`, `_` for `/`, and the padding is usually missing. Prefer `text/plain` and fall back to
stripping the HTML. Attachments come by reference; fetching one is a real download on the person's
own allowance, and most of the time the answer is already in the text.

### A Google calendar

`google-calendar` reads the events of the person's main Google calendar and nothing else. It asks
for `calendar.readonly` alone, so it cannot add, change or remove an event, and the account it
connects is named by the primary calendar itself (its id is the account's address), with no second
scope. It has one resource:

```
POST /v1/connections/:id/read/events    { from: "2026-12-01T00:00:00Z", to: "2026-12-08T00:00:00Z", limit: 100 }
```

`from` and `to` are ISO 8601 dates or times; without them the window is now and a week later, and a
time without a zone is UTC. `limit` is clamped to 1..250 (default 100), and `page_token` carries on
from Google's `nextPageToken`. A recurring event comes as its occurrences, in start order. The answer
is Google's own `events.list` JSON, passed through: `items` with `id`, `start` (`dateTime` or `date`),
`end`, `summary`, `attendees`, `location` and `description`. The path is always the primary calendar:
no parameter names another calendar or another host.

### A Microsoft calendar

`microsoft-calendar` reads an Outlook or Microsoft 365 calendar with `Calendars.ReadBasic`, the least
privileged Graph read: it leaves out an event's body and attachments. It uses the same Entra app as
the Outlook mail pair, with the same three Microsoft differences (below). It has two resources:

```
POST /v1/connections/:id/read/events       { from, to, limit, page_token?, calendar? }
POST /v1/connections/:id/read/calendars    {}
```

`from`, `to` and `limit` work as on Google. `calendar` is an id from the `calendars` answer; without
it the read is the default calendar. `page_token` is the `$skip` value of the last answer's
`@odata.nextLink`. The answer is Graph's own `calendarView` JSON, with `subject`, `start`, `end`,
`isAllDay`, `location`, `showAs`, `isCancelled`, `organizer` and `webLink`
(`src/services/connections/internal/providers-calendar.ts`).

### Adding an event to a calendar

`google-calendar-write` and `microsoft-calendar-write` add one event and do nothing else: they have
one write resource, `event`, and no read resource. Neither provider has a scope that only creates,
so the consent screen at the provider says more than the node does (Google asks for
`calendar.events.owned`, calendars the person owns; Microsoft for `Calendars.ReadWrite`). The node
never changes or deletes an event, and never shares a calendar.

```
POST /v1/connections/:id/write/event   { title, start, end?, time_zone?, place?, note?, calendar? }
```

The route needs `connections:use`, the word that publishes and sends. `title` and `start` are
required. A time with its offset (`2026-12-10T10:00:00+02:00`, or `Z`) is exact; a time without one
needs `time_zone` (an IANA name such as `Europe/Helsinki`); a bare date (`2026-12-24`) is an all-day
event, and `end` is then its last day. A timed event needs `end`. `calendar` names another calendar
than the account's main one, by its id at the provider. Nothing else reaches the provider: no
attendee, so nobody is sent an invitation in the person's name, and no recurrence
(`src/services/connections/internal/calendar-event.ts`).

Every event written is kept in the connection's history (`aimeat_connection_history`) with its link
at the provider. The same event asked twice is written once: the second call answers
`repeated: true` with the first one's link (`src/services/connections/write-history.ts`). An event the
provider did not confirm may be in the calendar, so it is recorded as `unconfirmed` and is not written
again by itself: the same request answers 409 `WRITE_UNCONFIRMED`, and `retry_unconfirmed: true` in it
writes the event again after the person has looked.

From chat the same write is `aimeat_calendar_event_add`, with `connection_id` and the fields above.

## Sending mail through your own mailbox

```
POST /v1/outbound/send   { contact_id, subject, body, connection_id?, from_alias?, ai_disclosure? }
```

**The outbound endpoint stays the only sending path.** It owns the policy chain (a saved recipient
rather than a free address, suppression, opt-out on marketing, the rolling daily allowance, the
unsubscribe link), and passing `connection_id` changes only how the accepted message physically
leaves. Three ways, in order: the caller's own connected mailbox, the company's own SMTP, the node's
shared sender.

The connection is resolved and authorised **before the first gate**, so a refused send is logged
with the sender who attempted it. It must be the caller's own and must have `send-mail`; otherwise
the refusal names the repair. Scopes: `outbound:send` and `connections:use`, both.

A send that did not go out is an error on every endpoint and tool, and it is still in the send log. Over REST
it is `SEND_FAILED`, with the log row and the reason in `error.details`
(`{ message_id, status, channel, reason }`); a tool answers the same fields as an error result.
The HTTP status says which of two things happened:

| Status | What happened | Reasons you will see |
|---|---|---|
| **502** | The channel refused or failed the message: the node's SMTP server, the company's own server, the connected mailbox's provider, or the recipient's AIMEAT inbox | `SMTP_SEND_FAILED`; `MAILBOX_NOT_PERMITTED`, `MAILBOX_RATE_LIMITED`, `MAILBOX_NEEDS_REAUTH`, `MAILBOX_UNREACHABLE`, `MAILBOX_UNCONFIRMED` (the answer was lost, so the message may have gone out: look in the Sent folder first), `MAILBOX_HTTP_<status>`; `BLOCKED`, `RECIPIENT_NOT_FOUND`; or the company server's own words |
| **503** | The node had nothing to send through: no shared transport, and no mailbox or company server was named | `EMAIL_DISABLED` |

Until 2026-09-13 the REST answer was a 200 with `data.status` "failed", which a caller reading the
status took for a sent message. A 200 now means the message was accepted for sending, which is still **not a
delivery**: a bounce shows up on the contact afterwards.

### The Google alias, which is the button people mean

An address verified once at Google appears in the From picker here, and a message sent as it really
leaves through that Gmail. No DNS work, no second mailbox licence, and SPF and DKIM already come
from the company's own domain.

Three steps, and the first two happen at Google:

1. Define the alias in the Workspace admin console or in Gmail's own settings, and verify it.
2. Connect the mailbox here, once.
3. The alias is in the From picker.

`GET`ting the alias list is `POST /v1/connections/:id/read/sendAs`, and it needs only
`gmail.readonly`; the read connection already has it, so the picker costs nothing. The id may be the
send connection's too: the list is read through the read connection of the same account. **Only
verified addresses are in `addresses`** (`data` is Google's own list), because an unverified one is refused at send time for a reason the message
does not state. An alias added at Google after the mailbox was connected can take a day to appear;
read the list live rather than caching it, so the delay is Google's and not ours.

A send with a `from_alias` the mailbox has not verified is refused with `400 ALIAS_NOT_VERIFIED`.
The refusal names only the alias that was asked for. The list itself is a read of the mailbox:
`aimeat_mail_aliases`, or the call above, which takes `connections:read-through`, a word a caller
that may only send does not hold.

Microsoft has no equivalent that a delegated permission can read, so the same call returns nothing
there rather than guessing. Sending as an alias on Microsoft is an Exchange SendAs right rather than
a Graph permission, and it is not promised here until it has been proven against a real tenant.

### Microsoft's three differences

Each one is silent if it is missed.

- **The tenant is in the URL**: `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize`
  and `/token`, defaulting to `common`.
- **`offline_access` is a SCOPE, not a parameter.** Google wants `access_type=offline&prompt=consent`
  on the authorize URL, which is what the provider's `offlineAccess: true` produces. Microsoft wants
  the words in the scope list and the flag `false`. This is YouTube's trap exactly inverted, and it
  shows up the next day when the first refresh fails.
- **Identity comes from Graph** `/me` → `mail ?? userPrincipalName`, which needs `User.Read`. Without
  it the connection has no name and no key to deduplicate on, and identity failure is fatal.

`/me/sendMail` needs only `Mail.Send`, takes the MIME as a base64 string, and leaves the message in
the person's own Sent Items. A custom header on Graph must begin with `x-`; that is why the AI
disclosure header is `X-AI-Disclosure` and not something tidier.

## SharePoint and OneDrive

A company's documents, read and written by the person's own AI. The same Entra app as Outlook signs
in, so an operator who has Outlook set up adds two Graph permissions and nothing else; no Microsoft
365 Copilot licence is needed. Microsoft's own SharePoint MCP server is not used: it is a Copilot
Studio preview that Microsoft says not to use in new projects, and its successor needs a Copilot
licence for every user.

**Two providers, read and write**, for the reason mail has two. `microsoft-files` asks for
`Files.Read.All` and `Sites.Read.All`; `microsoft-files-write` for `Files.ReadWrite.All` and
`Sites.ReadWrite.All`. Both add `User.Read` and `offline_access`. The person reaches what they reach in
SharePoint themselves. Nothing either can do deletes or shares.

**Named sites only.** With `AIMEAT_CONNECT_MICROSOFT_FILES_SITES=selected` both ask for
`Sites.Selected` instead. That consent grants nothing by itself: a SharePoint administrator grants the
app each site it may reach (`POST /sites/{site-id}/permissions`). This is the setting for a company that
wants the reach written down site by site.

**Browsing** is the ordinary read route, `POST /v1/connections/:id/read/:resource`, with the resources
`sites` (`query`), `site` (`site_id`, or `hostname` and `path`), `drives` (a site's libraries; no
`site_id` is the person's OneDrive), `children`, `item`, `search`, `changes` (Graph's delta: the first
call answers everything and a `deltaLink` whose `token` the caller keeps), `lists` and `list_items`.
Every id that goes into a path is pattern-checked, so an id that tries to walk elsewhere is a 400 and
Graph never hears of it.

**One file** is `POST /v1/connections/:id/files/text` (a Word, Excel, PDF or text file as text) or
`/files/store` (kept as a private file, tagged `sharepoint` and `sharepoint-item:<id>`; needs
`storage:write`). The node reads the item with the token and downloads the bytes from the
pre-authenticated address Graph gives, **with no token**: the token is spent on Graph and nowhere else.
Every answer includes `source`: the file's address in SharePoint, its eTag and its last change. A kept
copy does not update itself; `changes` with the last token says when it went stale.

**Writing** is `POST /v1/connections/:id/write/:resource` with `connections:use`, the word that
publishes and sends: `upload` (a new file into a folder; `conflict` rename, replace or fail),
`replace` (an existing file; pass the `etag` you read and a change made in between is a 409
`CHANGED_SINCE_READ`), `folder`, `list_item` and `list_item_update`. A file's content is `from_key`,
one of the caller's stored files, or `text`. A stored file whose classification may not leave the
node is refused with 403 `CLASSIFIED` and nothing is sent, the same gate a publish has.

**An agent** reads its owner's SharePoint on `connections:read-as-owner` and writes through it on
`connections:use`, exactly as with the owner's mailbox. From chat: `aimeat_files_browse`,
`aimeat_files_get` (`as: "text"` or `"store"`) and `aimeat_files_write`.

## Saying a machine wrote it

Optional, off by default, and a header rather than a line in the body:

```
ai_disclosure: 'none' | 'ai-assisted' | 'ai-generated' | 'autonomous'
```

`X-AI-Disclosure` contains the word, and `X-AI-Disclosure-Record` contains a resolvable address when a
provenance id is supplied. `none` adds no header at all: a recipient's filter reading
`X-AI-Disclosure: none` would be reading a claim nobody made about a message nobody generated. A
word outside the four is refused rather than coerced.

It is optional because the EU AI Act does not oblige it here. Article 50(4), the deployer
obligation, is scoped to text published to inform **the public** on matters of **public interest**,
and exempts even that where a person reviewed the content and holds editorial responsibility. A
message to one customer is neither, and the person pressing send is that editorial control. Article
50(2) is the **provider's** obligation about its own system's outputs, and this node already mints a
provenance record for every completion it runs.

An app or an agent cannot declare a level and then ask for the header to be left off. What cannot be
promised is that nobody downstream strips it: a DKIM signature makes removal detectable rather than
impossible, and only where we hold the key: sending through somebody's own Gmail, that provider
decides what it signs.

## From chat

These tools, on all three MCP surfaces (`src/tool-catalog/definitions/connections.ts` and
`connection-files.ts`):

`aimeat_connection_providers` · `aimeat_connection_list` · `aimeat_connection_start` ·
`aimeat_connection_history` · `aimeat_connection_waiting` · `aimeat_connection_replies` ·
`aimeat_mail_search` · `aimeat_mail_read` · `aimeat_mail_aliases` · `aimeat_mail_send` ·
`aimeat_files_browse` · `aimeat_files_get` · `aimeat_files_write` ·
`aimeat_calendar_event_add`

The three `aimeat_files_*` tools are described under SharePoint and OneDrive, and
`aimeat_calendar_event_add` under "Adding an event to a calendar"; it needs `connections:use` and a
calendar writing connection.

`aimeat_connection_history` lists what the owner published through their connections, calendar
events included. The status `unconfirmed` means the post was sent and the provider did not confirm it,
a thread stopped half way, or the node stopped while it was sending (an entry still `in_flight` an hour
after it began becomes `unconfirmed`): it may be public, it counts against the limits, and
`POST /v1/connections/publish` sends it again only with `retry_unconfirmed: true`.

**What one permission given to an app covers.** `POST /v1/connections/{id}/delegations` lets an app
publish on a shared account with one action, and one publish is one post. A thread or an article at X
takes an action of its own, `publish-thread` or `publish-article`, given beside `publish-post`. The
limit per publisher counts a person together with all their agents, and a provider's daily allowance
(YouTube's) is one number for the node's application on every path.

**A post that waits.** A permission given with `moderation: hold` keeps every post (`held`) until the
account's owner answers it. The owner gets a notification, the home lists it under what waits, and the
Access page (Settings & Controls, "Your accounts in other services") shows the whole post: who made it
and through which app, the account, the text, the parameters and the file. `Publish` sends it and
`Refuse` ends it (`refused`), and the one who made it is told either way. The same list and answer are
`GET /v1/connections/waiting`, `POST /v1/connections/waiting/{id}` and `aimeat_connection_waiting`,
for the owner in person and for an agent of theirs with `connections:write`; the agent that made a post
does not answer it, and an app does not answer at all. The answer names the post it was given for (its
`fingerprint`), so a post that changed after it was read answers 409 `POST_CHANGED` with the post as it
is now. The rights, the permission and the daily limits are those of the moment it is sent. A post whose
account, permission or maker is gone is closed and never sent.

A post that waits for the provider's daily allowance (`queued`) is sent by the job
`core:publish-waiting`, which runs every ten minutes, when there is room again. It is in the same list,
and the owner can still refuse it. A post that began to wait before the node kept waiting posts has no
text to show or send: refuse it, or let its maker publish it again.

`aimeat_connection_replies` reads, from the provider at that moment, the replies to one published
post (`POST /v1/connections/attempts/{id}/replies`); the node stores none of them. It needs
`connections:use` or `connections:read-through`. It answers 409 `NOT_READABLE` when the provider
will never give them (LinkedIn, comments turned off, a deleted post) and 502 `REPLIES_UNAVAILABLE`
when it cannot answer now.

`aimeat_mail_send` is registered only when the agent holds **both** `outbound:send` and
`connections:use`. An agent without them does not see a tool that would refuse; it sees no tool.

`aimeat_mail_search`, `aimeat_mail_read` and `aimeat_mail_aliases` read what is in the mailbox, and
need `connections:read-through`, as does `POST /v1/connections/{id}/read/{resource}` behind them.
`connections:use` publishes and sends; it does not read. An app granted before 2026-09-24 that
reads mail needs the owner to grant the new word, and there are two ways:

- **The owner's one tap.** Once per node, every owner who has a mailbox this node can read and apps
  holding `connections:use` gets one notification that names those apps, with a button per app
  (three at most; the rest are named, and can ask themselves).
  The button is `POST /v1/app-grants/{grantId}/read-through`, the owner in person only: it adds that
  one word to that one grant, only to a grant that holds `connections:use`. `DELETE` on the same
  address takes it away, as does narrowing the grant in Settings & Controls > Access and security.
- **The app asks.** An app refused read-through access is told the word and the way: it adds
  `connections:read-through` to its `<meta name="aimeat-scopes">`, and the owner approves it in the
  consent window.

An agent reads only the connections that are its own, and one that holds `connections:use` by name
(not `*` or `connections:*`) reads its mailbox no more until its owner gives it the word. The same
run tells each owner whose agents hold `connections:use` by name beside a mailbox of their own, in a
notification of its own that names those agents, with a button per agent (three at most). The
button is `POST /v1/agents/{name}/read-through`, the owner in person only: it adds that one word to
that one agent, only to an agent that holds `connections:use`, and `DELETE` on the same address
takes it away. An agent refused read-through access is told the word, and that its owner gives it on the
agent's page (Settings & Controls > Agents).

A word the owner added by hand is recorded on the grant (`owner_added_scopes` in
`GET /v1/app-grants`). A refresh and a silent sign-in bring a grant down to what the app declares,
and they keep that word until the owner takes it away.

## Configuration

Off by default. `AIMEAT_CONNECTIONS_ENABLED=true` turns the subsystem on; a provider with no client
credentials is simply not offered, and says so in `disabledReason`. Switched off again, the node uses no
stored credential on any path (`CONNECTIONS_DISABLED`): scheduled posts, background reads and mail
through a connected mailbox stop too. The connections stay as they are and work again when it is on.

```
AIMEAT_CONNECTIONS_ENABLED=false
AIMEAT_CONNECT_GOOGLE_CLIENT_ID=            # Google Cloud → Clients → Web application
AIMEAT_CONNECT_GOOGLE_CLIENT_SECRET=        # NOT the sign-in client
AIMEAT_CONNECT_GOOGLE_SERVICES=             # e.g. google-calendar; unset offers no Google service
AIMEAT_CONNECT_MICROSOFT_CLIENT_ID=
AIMEAT_CONNECT_MICROSOFT_CLIENT_SECRET=
AIMEAT_CONNECT_MICROSOFT_TENANT=common
AIMEAT_CONNECT_MICROSOFT_CALENDAR=          # microsoft-calendar, microsoft-calendar-write; unset offers neither
AIMEAT_CONNECT_LINKEDIN_CLIENT_ID=
AIMEAT_CONNECT_LINKEDIN_CLIENT_SECRET=
AIMEAT_CONNECT_MICROSOFT_FILES_SITES=
AIMEAT_CONNECT_X_CLIENT_ID=
AIMEAT_CONNECT_X_CLIENT_SECRET=
AIMEAT_CONNECT_FACEBOOK_CLIENT_ID=          # Meta app id, for a Facebook Page
AIMEAT_CONNECT_FACEBOOK_CLIENT_SECRET=
AIMEAT_CONNECT_FACEBOOK_CONFIG_ID=          # Facebook Login for Business configuration id; empty: scopes only
AIMEAT_CONNECT_INSTAGRAM_CLIENT_ID=         # Instagram Login app id, not the Meta app id
AIMEAT_CONNECT_INSTAGRAM_CLIENT_SECRET=
AIMEAT_CONNECT_REDDIT_CLIENT_ID=
AIMEAT_CONNECT_REDDIT_CLIENT_SECRET=
AIMEAT_CONNECT_REDIRECT_URI=                # default: <baseUrl>/v1/connections/callback
AIMEAT_CONNECT_PUBLISH_HISTORY_RETENTION_DAYS=365   # 30..3650: how long a finished publish or calendar event stays in the history
```

Every one of these is shown in the admin dashboard's Config tab (`aimeat/src/services/config/internal/schema-connections.ts`).
The client ids and the redirect address change there without a restart. The client secrets show
only whether they are set, and a new value takes effect after a restart.

**One thing to check at Google before promising the send button in production.** `gmail.send` is a
restricted scope, which means the application is either verified or in testing mode with a user cap.
`gmail.readonly` is restricted too, so an existing Gmail read connection already answers this, but
check the console rather than assuming. Microsoft has no equivalent review, so the Outlook path can
be in production first.

**The calendar uses the same Google client.** Before `google-calendar` works, enable the Google
Calendar API in the same Google Cloud project and add the `calendar.readonly` scope to its OAuth
consent screen. Google counts `calendar.readonly` as a sensitive scope, not a restricted one, so it
needs the app's verification for production use but no security assessment. `google-calendar-write`
asks for `calendar.events.owned` and `userinfo.email` (the write scope cannot read which account it
is), so add those two to the consent screen before offering it.

**The Microsoft calendar is offered only when named.** The mail and files pairs come on with the
Microsoft client; the calendar pair does not, because it is a new permission the node's Entra app
asks people for. `AIMEAT_CONNECT_MICROSOFT_CALENDAR` (the Config tab's
`connections.microsoft_calendar`) names `microsoft-calendar`, `microsoft-calendar-write` or both;
unset or empty offers neither. Add the delegated Graph permission `Calendars.ReadBasic` for reading
and `Calendars.ReadWrite` for writing to the app registration first. It behaves like the Google list
below: a service left out still works with a person's own Entra app, a connection already made keeps
working, and a change takes effect at the next start (`src/services/connections/providers.ts`,
`src/services/config/internal/schema-connections.ts`).

**Offer only what the Google app declares.** `AIMEAT_CONNECT_GOOGLE_SERVICES` (the Config tab's
`connections.google_services`) lists the services the node's own Google app offers, out of
`youtube`, `google-mail`, `google-mail-send`, `google-calendar` and `google-calendar-write`. Unset
or empty offers none of them, so an operator names each service the app is set up for. When a
service asks Google for a scope that the app does not declare on its consent screen (Google Auth
Platform → Data Access), the person sees an "unverified app" warning. So an app that declares only
`calendar.readonly` is `AIMEAT_CONNECT_GOOGLE_SERVICES=google-calendar`. A service left out:

- is refused for a new connection through the node's app (`PROVIDER_DISABLED`, with the reason), and
  provider discovery marks it `nodeConfigured: false`;
- still works for a person who brought their own Google app for it (`PUT /v1/connections/clients`);
- leaves a connection already made with the node's app working: it keeps renewing until its owner
  disconnects it. The setting decides what the node asks new people for; it takes back nothing a
  person already granted.

The node reads the list when it starts, so a change in the Config tab takes effect at the next start.
