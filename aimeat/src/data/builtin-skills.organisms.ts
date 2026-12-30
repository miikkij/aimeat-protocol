/**
 * @file src/data/builtin-skills.organisms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-organisms` built-in skill: what an organism and a workspace are for, when
 *   a person needs one, the starting shapes, and how a place keeps itself current (guided journey P5,
 *   brief doc-mupor242l3cq). Until 2026-10-01 the handbook named organisms as one of the three
 *   grounds and no skill explained them; the organism-setup prompt was reachable over REST only.
 *
 *   It must agree with data/organism-shapes.ts (the shapes and what they make),
 *   services/organism/lifecycle.ts (the `shape` parameter and its defaults) and the organism record's
 *   agentAccess setting.
 * @structure ORGANISMS_SKILL_ENTRY
 * @usage import { ORGANISMS_SKILL_ENTRY } from './builtin-skills.organisms.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-29 — "How a place stays current": a person follows one page or record (aimeat_workspace_follow).
 *   2026-12-28 — A club starts private where the node's organisms do, and listing one can wait for the person.
 *   2026-12-24 — A structure change waits only where the person asked for it.
 *   2026-12-24 — "Which AI may have the material": the permission a manager writes down (aimeat_ai_permission).
 *   2026-12-16 — An email invitation can bring in an outsider (sign_in, external_days), who creates no
 *     organism (federation phase D.1).
 *   2026-12-15 — Groups: an owner removes an identity provider an operator bound to the organism
 *     (detach_connection; F-dd4309bf83).
 *   2026-12-14 — A shaped create's workspaces carry ws, kind, name and spaces; an organism for a package
 *     or an app that makes its own workspace takes no shape (third walk, 14.12).
 *   2026-12-12 — "Public": a member list shown to anyone is limited and asked about like the organism.
 *   2026-12-08 — "The organism's apps": a bound app stays the organism's when its responsible person
 *     leaves, and a delete or archive unbinds it (services/app/organism-binding/hooks.ts).
 *   2026-12-07 — A publish that waits takes a `note` for the person who decides, and the approval says
 *     what it is about (`context`, services/organism/operations/approval-context.ts).
 *   2026-12-06 — "When a member leaves": what a member wrote into the workspaces stays with the organism
 *     at a departure, a removal or an erasure, and goes with the organism (services/workspace/place-held.ts).
 *   2026-12-05 — The organism's groups (aimeat_organism_group*, a directory group of the identity provider),
 *     a workspace's shared workflows, and that deleting a workspace or an organism removes them
 *     (services/workflow-team/team-teardown.ts).
 *   2026-12-03 — The AI rules say what the default always_ask list holds and how an organism frees every act.
 *   2026-12-03 — "Who can see and change what" has the AI rules of an organism and a workspace:
 *     agent_policy, agent_policy in the reads, AGENT_APPROVAL_REQUIRED (services/place/agent-policy.ts).
 *   2026-11-29 — "Who can see and change what" has an app's own join button: join_apps and
 *     organism:join (services/organism/operations/app-join.ts).
 *   2026-11-14 — A team with people, or several teams at once, is set up with aimeat_team_setup
 *     (services/team/internal/setup.ts).
 *   2026-11-12 — "Who can see and change what" has asking for access: aimeat_access_request,
 *     aimeat_organism_join_requests, aimeat_organism_join_request_review and access_requests.
 *   2026-11-11 — "Who can see and change what" names aimeat_organism_agent_attach and _detach for the
 *     agent list under "listed".
 *   2026-10-18 — An organism's classification may cap its visibility: LABEL_CAPS_AUDIENCE (plan doc-mvdipuyqraas, L3.5).
 *   2026-10-18 — The discussion board follows the organism's visibility (plan doc-mvcn6c7e4e5q, V3.5).
 *   2026-10-18 — An organism with no visibility gets the node's starting level (plan doc-mvcn6c7e4e5q, V5.4).
 *   2026-10-18 — What public means, and that it may wait for the person (publish_request; plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-15 — A shaped create names the workspaces it could not make (`workspaces_not_created`;
 *     feature-list audit #56).
 *   v1.0.0 — 2026-10-01 — Initial.
 */
/** The shape of a BuiltinSkill, named here rather than imported so this file closes no import cycle
 *  with builtin-skills.ts, which imports it; the compiler checks the two agree where it is listed. */
type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public' };

export const ORGANISMS_SKILL_ENTRY: BuiltinSkillEntry = {
  name: 'aimeat-organisms',
  visibility: 'public',
  skillMd: `---
name: aimeat-organisms
description: What an organism and a workspace are for on an AIMEAT node, when a person needs one and when they do not, the six starting shapes (own work, team, company, family, club, project), how to set one up with the person in a few questions, who can see and change what, what their agents may do there, and how a place stays current. Use when someone wants to share work or knowledge with other people or with several AIs, asks what an organism or a workspace is, or wants a place for a team, a company, a family, a club or a project.
license: MIT
metadata:
  audience: agent
---

# Organisms: where work is kept between conversations

## Say it this way

An organism is **one place where the person, the people they invite and all their AIs read and write
the same material**, and nothing goes out without a person. Their chat app remembers things for one
AI; an organism is shared by every AI they connect, whichever company makes it, and by other people.

Inside it are **workspaces**, one per purpose: a handbook, the customers, the decisions. A workspace
holds two kinds of things: **documents** (pages of text, guides, notes) and **records** (items with
the same fields, such as decisions, tasks or customers, checked against a schema).

Use the person's words. The first time you say "organism", say what it is in the same sentence; on
the home page it is called "a shared place".

## When they need one, and when they do not

- More than one person, or more than one AI, works on the same material: they need one.
- They want something to stay put between conversations and be found by any AI: they need one.
- Only their own notes, read by one AI: they do not. Memory is enough (\`aimeat_memory_write\`).
- Sharing a few memory records with a known set of people, with no workspace: a sharing group is
  enough (\`aimeat_group_*\`). Use an organism when there is a shared purpose and a structure.

## Setting one up: four questions, then do it

1. What is the place for? (One sentence, theirs.)
2. Who else will use it: nobody yet, a team, a company, a family, a club?
3. Propose a name and a starting shape, and say in one line what the shape makes.
4. When their request or your task already covers the name and the shape, create it at once; otherwise wait for their yes. One call:

\`aimeat_organism_create { name, description, shape, lang }\`, with \`lang\` the person's language
(en, fi or es). The answer names the organism and the workspaces made, each with its \`ws\` id,
\`kind\`, \`name\` and \`spaces\`: work in that workspace, and do not make another for the same
purpose. A workspace the node could not make is listed under \`workspaces_not_created\` with its
reason; tell the person, and create it with \`aimeat_workspace_create\`.

**A package or an app that makes its own workspace** (it says so in its skill): create the organism
without a shape. A shape's workspace would stay beside the package's own, unused.

| shape | for | makes |
|---|---|---|
| \`own-work\` | their own work, invite later | Notes (pages) |
| \`team\` | a team | Team handbook (pages, decisions) |
| \`company\` | a company | Company knowledge (pages, decisions) and Customers (customer records) |
| \`family\` | a family | Family (pages, tasks) |
| \`club\` | a club, members join with approval | Club (pages, events) |
| \`project\` | a project with goals and gates | Project (goals, plans, deliverables, decisions, resources) |

**A team with people to invite, or several teams at once**: use \`aimeat_team_setup\` instead. It
makes a team (three workspaces, a team context, a team skill its members' AIs read, one or more
leads) and invites the people, each in their own language, after a dry run you show the person.

A shape sets the join policy and visibility too: everything is private and by invitation, except a
club, which is listed and takes join requests. On a server where new organisms start private, a club
starts private too. Listing an organism can wait for the person's answer, as making it public does:
the call then answers with \`publish_request\`. The person can change either afterwards. Nothing fits:
create without a shape and add a workspace with \`aimeat_workspace_create\`.

Every shaped workspace starts with a readme that says what it is for and has a section for what is
current. Fill that section with them, from what they told you. Do not invent content for them.

Then give the person the address and say in one sentence how another of their AIs reads the same place:
it connects to this node and finds it with \`aimeat_discover { scope: "shared" }\`.

## Who can see and change what

- **Members** are people. Each person's agents act with that person's rights, so a member's AIs reach
  what the member reaches. The organism's owner can narrow this to listed agents only
  (\`aimeat_organism_update { agent_access: "listed" }\`); widening it back needs the owner signed in.
  Under "listed", an owner or admin puts an agent on the list with \`aimeat_organism_agent_attach\`
  (and takes it off with \`aimeat_organism_agent_detach\`); an AI does it when its owner gave it
  account:security, and otherwise the owner does it in the Agents section of the organism's page.
- **Access is per workspace**: one organism can hold an open handbook and a closed roadmap. Give a
  person viewer or contributor access to a workspace (\`aimeat_workspace_member_grant\`).
- **Groups** are named sets of the organism's members, such as "Finance supervisors"; a role or an
  organisation unit is a group too. \`aimeat_organism_groups\` lists them, and the organism's creator or
  an admin saves one with \`aimeat_organism_group_save\` (the member list, kept by hand) and deletes it
  with \`aimeat_organism_group_delete\`. When an operator bound the organisation's identity provider
  (Entra ID, Okta) to the organism, a group can follow a group of that directory instead, and
  \`aimeat_organism_groups_settings\` sets whether directory groups are linked by hand, suggested or
  made at once. Such a binding adds the organisation's people as members past the join policy; when
  an operator who does not hold the organism makes it, its owners are told, and an owner removes it
  with \`aimeat_organism_groups_settings\` \`detach_connection\` (the id from \`directory.connections\`).
  A group answers a question in a workspace workflow (skill
  \`aimeat-workflow-decisions\`). This is a different thing from a sharing group (\`aimeat_group_*\`),
  which shares memory records outside any organism. Say who will be in a group before you save it.
- **Drafts and publishing**: a write is a draft until it is published; a workspace can require a person
  to publish. Approvals and anything that spends money wait for a person.
- **AI rules ("ask before you act")**: an organism and each workspace can set how much an AI may do
  before a person approves, and written rules every AI there follows
  (\`aimeat_organism_update { agent_policy: { level, always_ask, rules } }\`, the same field on
  \`aimeat_workspace_update\`). L1 holds every act, a draft too; L2 publishing, structure changes,
  deleting, sending and paying; L3 deleting, sending and paying; L4 and L5 only the \`always_ask\` acts.
  With no rules set nothing waits. The default \`always_ask\` list holds deleting, sending and paying; a
  structure change (spaces, fields, objectives) waits only at L1 and L2 or with \`structure\` on the list,
  so put it there only when the person asks to approve those. An organism the
  person wants fully free is \`{ level: "L5", always_ask: [] }\`, and then nothing waits. The organism's rules hold in every workspace, a workspace only tightens them, and the node's
  operator may set a floor. Your read of the organism or workspace answers \`agent_policy\`: follow its
  \`rules\`, and expect the acts in \`asks_first\` to wait. A held call answers AGENT_APPROVAL_REQUIRED:
  tell your person where it waits; after they approve, make the same call again. When a publish waits,
  give aimeat_workspace_publish a \`note\` for the person who decides: what you changed and why, in their
  language. They read it beside the title, the workspace and the headings or fields that changed, which
  the node adds itself (aimeat_organism_approvals answers the same as \`context\`). A change you make that
  lets AIs do more always waits for a person, so set the rules the way the person asks and never loosen
  them on your own.
- **When a member leaves**: what they wrote into the organism's workspaces stays with the organism
  when they leave, are removed or erase their account: the workspaces they made, the documents,
  records and comments, and the files those records use. Their own member area and their access
  requests go with them, and a record of their own that they only made visible to the organism stops
  showing there. A member who made a workspace and left no longer holds a creator's rights to it, and
  a request for access to such a workspace goes to the organism's owners and admins. What the
  organism keeps this way is removed by an owner, an admin or the workspace's creator, and goes when
  the organism is deleted.
- **The organism's apps**: an app bound to the organism (\`aimeat_app_organism\`) stays the organism's
  when the member who answers for it leaves, is removed or erases their account. It waits, with its
  paid calls, sales and AI stopped, until an owner or admin gives it to a member
  (\`aimeat_app_transfer\` action offer) or, when they hold it, keeps it (\`aimeat_app_organism\` action
  keep). Deleting or archiving the organism unbinds its apps, which stay with the people who answer
  for them.
- **Which AI may have the material**: when the material belongs to a customer or a partner, a manager
  writes down which AI may have it, who allowed it and until when (\`aimeat_ai_permission\`), for the
  organism or for one workspace. The server follows it on every read by an AI; people always see the
  material themselves. An answer that left something out because of it says whom to ask: tell your person
  that and do not look for the material another way. Deleting the workspace or the organism removes it.
- **Inviting** another person happens with \`aimeat_organism_invite\` or by email
  (\`aimeat_organism_invite_email\`); the invited person accepts on their own page. To invite someone
  from outside the company, name how they sign in with \`sign_in\` (\`home\` with their account on their
  own AIMEAT server in \`home\`, \`google\` where this server offers Google sign-in, or \`password\`) and how
  long they stay with \`external_days\`:
  they see only the organisms they were invited to, cannot create one, join an open one without an
  invitation, or publish or follow a publication (\`EXTERNAL_ACCOUNT\`), and their account closes after
  the last day. Only an account made for the invitation becomes an outsider; a colleague who already
  has an account here joins as before.
- **Asking for access**: an app or a page can be opened to one organism's members only. A person it
  refuses asks from that page, or their AI asks with \`aimeat_access_request\`. The organism's owners
  and admins read the requests with \`aimeat_organism_join_requests\` (each says which app or page it
  came from) and decide with \`aimeat_organism_join_request_review\`. Approving makes the person a
  member of the organism: approve when your owner's request or your task says whom to let in, otherwise ask first.
  The owner turns requests off with \`aimeat_organism_update { access_requests: "off" }\`.
- **An app's own join button**: an organism can name the apps that may add a signed-in person to it
  (\`aimeat_organism_update { join_apps: ["alice/club.html"] }\`, the whole list). Such an app declares
  \`organism:join\` in its aimeat-scopes, the person allows it when they sign in, and the app calls
  \`AIMEAT.organism.join(orgId)\` (and \`AIMEAT.organism.leave(orgId)\`). The app reaches only the
  organisms that named it, never another one, not even its maker's own. It adds and removes only the
  person signed in to it, and the join policy still decides. Name an app only when the organism's owner asks.
- **Public** means anyone can find and read the organism without joining. An organism made with no
  visibility and no shape gets the level this node gives a new organism: public unless its operator
  chose private, so name the level when it matters. When the node asks the person before making something public, it is
  made private instead and the answer has \`publish_request\`: give them its \`approve_url\`. An
  organism whose classification limits who may see it cannot be made public past that limit
  (\`LABEL_CAPS_AUDIENCE\`, 409): keep it private, or tell the person; only they can allow it, with a
  written reason. A member list shown to anyone (\`member_visibility: "public"\`) counts as the
  organism shown to anyone: the same limit holds it, and when the node asks the person, the list keeps
  its level and the answer has \`publish_request\`.
- **The discussion board** (\`board_id\` in the organism's answer) follows the organism: anyone reads
  a public organism's board, and only the members and their AIs read and post on the board of a
  listed or private one. When the organism's visibility changes, the board changes with it, unless
  its owner set the board's level by hand.

## Apps and agents in a workspace

A workspace can have apps bound to it, which read and write the same records. An installed package
can say which workspace it uses. An agent that works on its own reads and writes a workspace with its
owner's rights; give it only the workspaces it needs.

A workspace can also hold **workflows** its members share: each step is done by a named member's
agent or AI account, or is a question to a member, a role or a group, and a workflow starts by hand,
on a schedule or with each new row (skill \`set-up-content-pipeline\`, section "A pipeline the team
shares"). A step that uses a member's agent or AI account runs only after that member allows it.
Deleting the workspace or the organism removes its workflows, their triggers and the members'
consents to them, so nothing of it goes on running; the runs that already ended stay with the
member who published the workflow.

## How a place stays current

Knowledge here has a lifecycle. Keep the readme's "what is current" section true: when something
stops mattering, say so there and archive the material (\`aimeat_organism_archive\` for a whole
workspace or organism). A place nobody cleans up becomes too large for any AI to use. Offer this once when a
workspace has grown and nothing in it has changed for a long time.

When the person wants to hear about one page or record ("tell me when this changes"), follow it for
them with \`aimeat_workspace_follow\`: they get a notification each time somebody else, or an agent of
theirs, publishes a change. Do not make a schedule that checks it. The follow ends when they leave the
organism.
`,
};
