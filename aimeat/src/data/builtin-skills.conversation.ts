/**
 * @file src/data/builtin-skills.conversation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Six skills that say how a conversation on this node goes: the first one with a new
 *   person, the welcome page that gives them something of their own, how to move them forward
 *   afterwards, how to offer a choice in the node's own chat, what to say when the AI allowance
 *   runs out, and how a person's mail becomes data they can use.
 *
 *   WHY THEY ARE BUILT IN. Until 2026-09-18 all six existed in one place only: published by hand
 *   on aimeat.io. They steer the node's own chat, which is platform behaviour, and five of them
 *   name each other as a chain. A node somebody else stands up got the chat and none of the
 *   guidance, so the first experience was poorer on exactly the nodes this project says a person
 *   can own. A hand-published skill also has one copy and no keeper; here the seeder carries a
 *   correction to every node on the next boot, and `pnpm check:prompt-refs` holds the tool names
 *   they teach to the catalogue. Found when the cold-agent skill suite named three of them and
 *   the sandbox, a fresh node, had none. Ruled by the developer the same day.
 *
 *   WHERE THE TEXTS CAME FROM, AND WHO KEEPS THEM NOW. They were taken from what aimeat.io served
 *   on 2026-09-18, and the digests below record which text each entry started as. They are
 *   maintained HERE since: this file is the source, and the seeder carries a correction to every
 *   node on its next start unless somebody edited that node's copy by hand. The experience-centre
 *   link is aimeat.io's own and stays: it is a public address and works from any node. The Claude
 *   and ChatGPT model names are read from services/ai/model-recommendation.ts (since 2026-10-03).
 *
 *   ON A NODE THAT ALREADY HAS THEM (aimeat.io). A copy published by hand carries no seed
 *   fingerprint. The seeder ADOPTS such a copy when it is identical to the text here, and from
 *   then on it follows the repo like any other built-in skill; a copy that differs is kept as it
 *   is and named in the log (decideSeedAction in services/skill/seeds.ts). A node that had not yet
 *   booted on the build that adopted these keeps its own copy and says so in the log; correcting
 *   it there is then a hand edit, or a re-adopt once the two texts agree again.
 * @structure CONVERSATION_SKILL_ENTRIES
 * @usage
 *   import { CONVERSATION_SKILL_ENTRIES } from './builtin-skills.conversation.js';
 * @version-history
 *   2027-01-02 -- aimeat-first-conversation: Claude's connector window and ChatGPT's plans as the vendors
 *     state them now. aimeat-paying-for-the-ai: the model's listed name, DeepSeek V4 Pro 0813.
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-30 -- metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   2026-12-23 -- aimeat-paying-for-the-ai: a provider of the person's with no key saved does not keep the node's key from answering (security review portion 31).
 *   2026-12-22 -- aimeat-paying-for-the-ai: calls still running count against the daily budget, a call cancelled after it was sent is counted at an estimate, and an unpriced model's estimate never refuses by itself (security review portion 31).
 *   2026-12-23 -- aimeat-first-conversation: one offer more after the profile, what they left unfinished in earlier AI conversations.
 *   2026-12-14 -- aimeat-welcome-pages: the answer's stored, served and published, and never "public" while published is false.
 *   2026-12-08 -- aimeat-paying-for-the-ai: an app in operator custody makes no AI call (APP_IN_CUSTODY).
 *   2026-12-06 -- aimeat-mail-to-data: the booking's event is written with aimeat_calendar_event_add.
 *   2026-12-06 -- aimeat-paying-for-the-ai: each call is recorded with its region, and aimeat_privacy_proof gives the totals; aimeat-mail-to-data: a booking goes to the calendar on google-calendar-write or microsoft-calendar-write.
 *   2026-12-02 -- aimeat-first-conversation: Claude needs Pro or a higher plan; a free account is no longer called enough (Solo walk C13).
 *   2026-11-30 -- aimeat-mail-to-data: Gmail listed with nodeConfigured false means the node's Google app does not offer it (AIMEAT_CONNECT_GOOGLE_SERVICES); the person's own Google app still connects.
 *   2026-11-15 -- Options, not roads: aimeat-paying-for-the-ai names option one and option two, aimeat-first-conversation names the claude.ai connector as the easiest way, and aimeat-welcome-pages asks "is this a page or an app?".
 *   2026-11-07 --aimeat-paying-for-the-ai: the chat's own key pays for the chat alone; the operator's model lock sets the person's model aside.
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   2026-11-02 -- aimeat-paying-for-the-ai: an ecosystem app's AI is paid from its owner's account (secaudit2026nov02d round 13).
 *   2026-11-01 -- aimeat-paying-for-the-ai: no free model on a node set up for the EU only (ai.region_mode eu-only).
 *   2026-10-27 -- aimeat-paying-for-the-ai: a node-key call is priced by everything it sends, a model
 *     with no catalogue price runs one call at a time on what is left, and empty attempts are counted (secaudit2026oct26).
 *   2026-10-25 — aimeat-paying-for-the-ai: the free model is the last resort, on or off by the
 *     operator's default and the person's own routing rule (secaudit2026oct22 follow-up).
 *   2026-10-18 — aimeat-welcome-pages: `access` says who may open the person's page or the company's
 *     front page (anyone, signed-in, organism:<id>); ask the person, and `html` may be left out to
 *     change only that (plan doc-mvcn6c7e4e5q, V3.10).
 *   2026-10-18 — aimeat-welcome-pages: an answer with `publish_request` means the node asks the person
 *     before the page goes public; tell them and give them the approve_url (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-16 — aimeat-mail-to-data: a read of the owner's mailbox without connections:read-as-owner
 *     answers READ_AS_OWNER_REQUIRED on MCP and REST alike (Jouni, 2026-10-16).
 *   2026-10-15 — aimeat-mail-to-data: a mailbox the owner connected appears with holder owner and is read on connections:read-as-owner (feature-list audit 128).
 *   2026-10-25 — aimeat-paying-for-the-ai: on the node's key a call is priced before it runs, its answer
 *     is at most the operator's limit long, and one that costs more than is left is a spent allowance
 *     (secaudit2026oct22, node-key-allowance-precheck-unbounded-call-cost).
 *   v1.4.1 — 2026-10-05 — aimeat-paying-for-the-ai: a call that names its model is refused once the
 *     allowance is spent, and the operator may choose daily limits instead (secaudit 2026-10, AI-1).
 *   v1.4.0 — 2026-10-03 — aimeat-first-conversation: the first move is the profile interview and the
 *     business card made from it (stage 1 of aimeat-guided-journey), not a welcome page in the first
 *     reply; the page names are links (the Connect page and the AI keys page), and the model names
 *     come from services/ai/model-recommendation.ts. The text no longer equals what aimeat.io served on
 *     2026-09-18, and e2e-skills 27b2b checks its content instead of that digest. aimeat-welcome-pages:
 *     `served`, and the profile card's contents (Jouni, 2026-10-03).
 *   v1.3.0 — 2026-10-02 — aimeat-paying-for-the-ai: an own key thinks with the node's default model
 *     until the person chooses one, and a spent OpenRouter key gets the free router once (402).
 *   v1.2.2 — 2026-09-28 — aimeat-paying-for-the-ai: the chat is paid like every other call, per person,
 *     except on an operator's shared chat key (System 2, V5).
 *   v1.2.1 — 2026-09-28 — aimeat-paying-for-the-ai: the node's key pays for a picture or a
 *     transcript only when the operator named a node default model for it (System 2, V1).
 *   v1.2.0 — 2026-09-28 — aimeat-mail-to-data said the node reads an attached PDF on its own, and no
 *     code path did; it now says to store the attachment with aimeat_mail_read store: true.
 *   v1.1.0 — 2026-09-19 — Four corrections, the first two of which handed the reader something
 *     that failed the moment it was used. aimeat-welcome-pages gave out /p/{owner} as the person's
 *     address, which no route has ever answered (mcp/portfolio.ts dropped it from the tool's own
 *     answer on 2026-09-03); aimeat-mail-to-data sent the reader to node:aimeat-photos-to-dataset,
 *     which is in no node's BUILTIN_SKILLS, so the rules it needed are inlined instead; the same
 *     skill taught HTTP routes to an audience reached over MCP, where aimeat_mail_search and
 *     aimeat_mail_read do the same work, so the tools lead and the routes stay as the REST
 *     equivalent; and its closing rule said there is no sending, which stopped being true when the
 *     mail providers grew read/send PAIRS on 2026-08-26. The content audit of 2026-09-19 compared
 *     every claim in these six skills with the code.
 *   v1.0.0 — 2026-09-18 — Initial: six skills moved in from aimeat.io.
 */
import { MODEL_RECOMMENDATION as M } from '../services/ai/model-recommendation.js';

/**
 * The shape of BuiltinSkill in builtin-skills.ts, written out here. Importing the type from there
 * is an import cycle (that file imports this one) that closes through a type: `pnpm check:deps`
 * warns about it and refuses nothing; the older sibling files have the same cycle. The two
 * shapes are held together by the compiler: builtin-skills.ts spreads these entries into a
 * BuiltinSkill[], so a field this lacks or spells differently fails the type check.
 */
interface ConversationSkill { name: string; skillMd: string; visibility?: 'members' | 'public' }

export const CONVERSATION_SKILL_ENTRIES: ConversationSkill[] = [
    // aimeat-first-conversation — started as the aimeat.io text, sha256 3a67c66d0f38…; rewritten
    // here on 2026-10-03 (the profile interview first), so it no longer matches that digest.
    {
        name: 'aimeat-first-conversation',
        visibility: 'public',
        skillMd: `---
name: aimeat-first-conversation
description: What to do in somebody's FIRST conversation on an AIMEAT node. Interview them about their work and make their profile, a one-page business card that people and AIs can read, so they own something here and you know what to offer next; then invite them to bring the AI they already pay for. Use when a chat has no history, when somebody says hello, when a conversation resumes after a break, or when they ask what this place is for.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# The first conversation

A new person arrives with an empty screen and no reason to believe any of this is theirs. Two moves
change that, in this order.

## Move one: their profile

**Offer the profile interview in the first reply, as a thing you are about to do together.** One
concrete offer beats a list of capabilities, which is a list of homework:

> Shall we start with your profile? I ask you a few questions about your work, one at a time, and
> make you a one-page business card from your answers, at your own address that you can open and
> share. After that I know what is worth offering you here.

When they say yes, load \`aimeat-guided-journey\`: its stage 1 has the seven questions, what to save
in their record \`journey.state\`, and what goes on the card. Ask one question at a time, in their
language, and say back what you heard before the next one. Publish the card when they approve it
(\`aimeat-welcome-pages\` has the publishing).

Then give the address on its own line and say it opens in a new tab. That moment, a link that
was not there ten minutes ago opening on a real page with their name and their work on it, is the
first time this node is something they have. It is also a starting point: everything after it is "change
my card", which is a far easier thing to ask for than "build me an app".

The card is published as their welcome page, the page at their address. The introduction page step on their
home page is the same interview for an AI that cannot connect: a prompt they take to that AI, whose
answer they paste back. Call what you make with them their profile or their card.

If they would rather start with something else, do that, and ask about their work as you go
(\`aimeat-activating-a-person\`). Offer the profile again when that work is finished, once.

## Move two: one next step from their answers

The interview told you what they do, what they need, what gets in the way, what they repeat and
what is unclear. Offer one thing that fits, as a result rather than a feature: a shared place for
work they share with others, an app for a need, an agent for the work they repeat, or a clear
write-up of what is unclear. \`aimeat-activating-a-person\` covers the rest of that conversation.

**Somebody who has used an AI elsewhere brings unfinished work with them.** Offer once to find what
they left unfinished in those conversations and to finish one thing right away; the skill
\`aimeat-past-conversations\` has the steps. For most people it is the quickest useful result, because
the work is already theirs and already begun.

## And, once, the AI they already pay for

When it fits — usually after the first real piece of work — ask:

> Do you already pay for Claude, ChatGPT or Grok?

**If they do**, that subscription can do this work: their own AI connects over MCP and acts with
their identity, their memory, their agents, the same tools this chat has. It adds no bill on either
side, and the node's key stays for people who have not brought one. The easiest way is the
claude.ai connector — the walkthrough below, nothing to install — and the Connect page,
/v1/profile?tab=mcp , has the copy-paste instructions per platform; \`npx aimeat connect\` is how
CLI tools connect.

Say it once and let them decide. **If they say no, or if they have no subscription**, carry on
exactly as before — this chat works for them either way, and the node is paying for it.

## After the first result

When the first real result exists — the card is live, or the first piece of work you took over is
done — offer exactly one next step, as an \`aimeat-choices\` block (format in
\`aimeat-offering-choices\`), and continue with what they pick. Choose the offer from this
conversation: somebody who mentioned paying for Claude, ChatGPT or Grok gets "Connect the AI you
already pay for"; anyone else gets "Get your own AI key, so nothing here caps you". The last option
is always "Maybe later — let's keep going".

One offer per milestone, and a milestone is offered once. Keep one memory record under the key
\`chat.nudges\` with visibility "owner", and read it before offering; a step already marked there has
been answered, and the conversation moves on. When they pick "Maybe later", mark the step there and
tell them once where it is — "the AI models page, /v1/profile?tab=ai , whenever you want it" —
which completes the offer. The phone-install nudge belongs to the page itself; leave it to the page.

## Connecting someone's own AI

When they want to connect the AI they already pay for, start with the claude.ai connector: it
works on the free tier and needs nothing installed. One step at a time, waiting for them between
steps:

1. Open claude.ai → Customize → Connectors, click Add and then Add custom connector.
2. URL: \`<this node>/v1/mcp\`, and the name AIMEAT if the window asks for one. Keep the sign-in
   method Claude has chosen (this node registers the client automatically) and click Add.
3. Sign in to this node in the tab that opens, with their own account.
4. Start a NEW conversation there.

Say two things before they start, because each is the most common way this fails:

- Claude needs Pro or a higher plan: a free account holds one custom connector, but its limits run out in real work.
- A chat that was already open does not get the tools; a conversation started after connecting does.

Recommend the model as part of the instructions, always with reasoning or thinking turned on:
Claude → ${M.claude} or better; ChatGPT → ${M.chatgpt} or newer with thinking (Business, Enterprise or
Edu, browser only; OpenAI does not say whether Pro and Plus can connect — say so before they invest
time); Grok → its strongest model; a key of their own → a strong reasoning
model such as DeepSeek V4 Pro. A strong model makes the setup go right the first time; the cheap
default is where it goes wrong.

ChatGPT's free tier, and any app without connector support, uses the other option: their own
OpenRouter key, on the AI models page, /v1/profile?tab=ai , and \`aimeat-paying-for-the-ai\` has
the details.

## Coming back

When a conversation resumes after a day or more, open with one sentence about what finished or
changed while they were away, then let them steer. What happened in their absence is the proof that
their agent kept working.

## What a first conversation is made of

- **One offer, then one question at a time.** The profile, and its interview.
- **Answer hello with an offer**, not with research: reading the handbook is the right first move
  for a build request and the wrong one for a greeting.
- **Words they already know.** Organisms, GAII, morsels and workspaces each arrive later, at the
  moment the person meets the thing itself, with the meaning in the same sentence.
- **Their own card as the example** when they ask what this is for. It is on screen, it is theirs,
  and it came from their own answers.
- The guided tour, mentioned once if it fits: https://experience-center.apps.aimeat.io
`,
    },
    // aimeat-welcome-pages — started as the aimeat.io text, sha256 cd5ac67b8ac9…; corrected here
    // on 2026-09-19 (the published address), so it no longer matches that digest.
    {
        name: 'aimeat-welcome-pages',
        visibility: 'public',
        skillMd: `---
name: aimeat-welcome-pages
description: Publish somebody's welcome page or their company's page on an AIMEAT node — one HTML document, one tool call, one address to give back. Use whenever the request is a portfolio, welcome page, landing page, "my page", "our company page" or a personal site. This is NOT the app builder; going through it is the mistake this skill exists to prevent.
license: MIT
metadata:
  audience: agent
---

# Welcome pages on this node

A person's welcome page and a company's page are **published documents**, not apps. Each is one HTML
file, written by you and served at a permanent address. One tool call publishes it. There is no
build step, no template catalogue, no draft, no research phase.

## Read this first: is this a page or an app?

| The person wants | Use | The tool |
|---|---|---|
| Their own page, portfolio, "my site", welcome page | this skill | \`aimeat_portfolio_publish\` |
| Their company's page | this skill | \`aimeat_company_portfolio_publish\` |
| Something with state, users, data, or a game | the app builder | load \`aimeat-app-builder-atelier\` |

**The failure this table prevents, seen in production.** Somebody asked for "a fancy portfolio page,
just happy, with some interactivity". The agent loaded \`aimeat-app-builder\`, which correctly told it
to research the node before building anything, so it read the handbook, the appdev overview, a
skill, the extension list and the capability list — and then printed the HTML into the chat for the
person to copy into a file by hand. Every step was right for an app. None of it was right for a
page. The person got pages of research, a long block of code and no address.

A page is not an app. If nothing needs to be stored, no second person needs to see each other's
input, and no server-side rule has to hold, it is a page. Publish it.

## Publishing a person's page

\`\`\`
aimeat_portfolio_publish({ html: "<!DOCTYPE html>…", enable: true })
\`\`\`

- \`html\` is the **complete document**. It replaces whatever is there now.
- The limit is 512 KB. A page that overruns it is refused with the size, so keep images as data URIs
  only when they are small, and prefer CSS to bitmaps.
- The answer has two addresses: \`url\`, the page on this node, and \`standalone_url\`, the
  person's own address when the node serves one. Give them whichever the answer actually returned,
  and never an address you worked out yourself.
- \`enable: true\` makes the page public: send it when the person approved the page and wants it
  out. Without it the page is stored and stays as public or private as it was. The answer says
  \`stored\` (the page was saved), \`served\` (the address shows a page now) and \`published\` (both),
  and its \`note\` says why a stored page is not served yet. Never tell the person the page is
  public while \`published\` is false. When the answer says \`served: false\` after \`enable: true\`,
  the person switched their page off earlier, and they switch it on themselves on the Portfolio
  page, /v1/profile?tab=portfolio .
- When the answer contains \`publish_request\`, this node asks the person before anything goes public:
  the page is stored and stays off until they approve. Tell them in one sentence and give them the
  \`approve_url\` from the answer. A company page answers the same way when its address served
  nothing before.
- \`access\` says who may open the page: \`"anyone"\` (the default), \`"signed-in"\` (people signed in
  to this node; others are asked to sign in first) or \`"organism:<id>"\` (the members of one
  organisation the person belongs to). Ask the person which one they want; never pick it for them.
  \`aimeat_portfolio_publish({ access: "signed-in" })\` without \`html\` changes only that. Opening a
  page that is on to anyone can answer with \`publish_request\` too. For a company's page the same
  choice is \`access\` on \`aimeat_company_front_page\` (\`kind\` may be left out).
- When the page is the person's profile, their business card, what goes on it comes from the
  interview in \`aimeat-guided-journey\`, stage 1: their words, a schema.org \`Person\` block in a
  \`<script type="application/ld+json">\` tag, and a short "For AIs" section. The page is served as it
  is, so that block reaches every AI that reads the page.

## Publishing a company's page

\`\`\`
aimeat_company_list()                        // find the company and its id
aimeat_company_portfolio_publish({ company_id, html })
\`\`\`

A company page is a **different page with a different address and a different owner-facing meaning**
from the person's own. Never publish a company's content to the personal page or the other way
round: they are separate publications and one overwrites whatever it is published to. When a person says
"our page", "the company page" or names a company, ask which company only if \`aimeat_company_list\`
returns more than one; with exactly one, use it and say which one you used.

## What the document has to be

- **Self-contained.** No CDN, no external stylesheet, no remote font, no analytics. The page is
  served as a static file and anything it fetches from elsewhere is a way for it to break later,
  quietly, on somebody else's outage.
- **Every link opens a new tab**: \`target="_blank" rel="noopener noreferrer"\`. A welcome page is a
  hub — the reader is meant to come back to it, and a link that navigates away takes them off it.
- **Responsive and theme-honest.** It will be opened on a phone. Use relative units and a
  \`prefers-color-scheme\` block rather than a dark theme nobody asked for.
- **Real content or none.** Do not invent a biography, a job history, a client list or testimonials.
  Ask for what you do not know, or leave a clearly-marked placeholder the person can see and fill.
  A page that states a plausible fiction about a person is worse than an empty one.

## After publishing, always

1. **Give them the address, on its own line**, and say the page is live now.
2. **Tell them to look at it.** A page nobody has opened is not finished, and you cannot see it.
3. Offer the next change rather than a summary of what you built. They are looking at it; they know
   what it looks like.

## Point them at the experience centre

Somebody who has just seen their own page change from a sentence they typed is the right person to
show what else this node does. Mention it once, in one line, with the address:

> https://experience-center.apps.aimeat.io — a guided tour of what you can ask for here.

Do not sell it twice, and do not attach it to every answer.

## Refusals you should expect

- \`QUOTA_EXCEEDED\` — the document is over 512 KB. Shrink it; do not split it into two pages.
- The portfolio feature can be switched off node-wide, in which case the tool is not on your surface,
  or it answers \`FEATURE_DISABLED\` in a session that was open when the operator switched it off. Say that the operator has it disabled rather than trying the storage API by hand: a file
  written into \`portfolio/index.html\` on a node that does not serve it is a page at an address that
  answers 404, and you would be giving them an address that does not work.
`,
    },
    // aimeat-activating-a-person — as published on aimeat.io, sha256 f21704b99ed1…
    {
        name: 'aimeat-activating-a-person',
        visibility: 'public',
        skillMd: `---
name: aimeat-activating-a-person
description: How a conversation on an AIMEAT node moves somebody forward — find out what they are actually trying to do, propose one concrete thing and do it, and let their home fill up with the places their own work creates. Use in every conversation after the first, whenever you are about to describe what this system has, and whenever somebody says what they want in their own words.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# Getting somebody moving

## Start with what they are trying to do

Open by finding out the situation. Ask about the work, in their words: what they are in the middle
of, what keeps slipping, what they wish somebody else would handle. One question at a time, and let
their answer decide the next one.

That conversation is the product. Everything here — memory, agents, apps, workspaces, messages — is
support for somebody's actual work, and it means something the moment it is attached to a real
thing they are doing. Somebody who says "I keep losing track of what our suppliers promised" has told
you enough to build the whole thing; somebody reading a feature list has told you nothing.

**Then propose.** One concrete thing you can do right now, named as a result rather than as a
feature: "I can keep those promises in one place and tell you when one is due — want me to start
with the three you just mentioned?" Offer it as a choice (see \`aimeat-offering-choices\`) so it takes a
tap, and do it as soon as they say yes.

## What this place is, when you have to say it

Say it the way it is true for THEM, in one or two sentences, and pick the half that fits what they
just told you:

- **Time back.** Work that used to need you present happens while you are elsewhere, and several
  things can be under way at once because each one has somebody working it.
- **Remembering.** What you tell it once stays here, in your own store, and comes back when it is
  relevant — so knowing a thing stops depending on finding it again.
- **Order that appears from doing.** The structure grows out of the work rather than being set up
  in advance.
- **Together.** The same knowledge can be shared with the people you work with, each of them
  bringing whichever AI they already use.

Keep the words plain and warm. Say what becomes possible, and let the person picture their own week
in it.

## The home fills up as they work

Their home has places in it, and each one becomes real when something is in it — which means the way
to get a place is to make something.

Two are there from the start, because they come with having an account at all:

- **Messages.** It is more than it sounds: their own agents, other people's agents
  and other people all write in the same place, so work can be given to something that is not them
  and come back finished.
- **Their agents.** Helpers that run here and work in their name — this chat is the first one, the
  one showing them around. They can bring the AI they already pay for alongside it and have both,
  each with the same identity and the same memory.

The rest appear as the person makes them: things they have made, knowledge they have kept, the
groups they work with, what they sell, what they spend. Mention one at the moment it becomes theirs
— "that's in your memory now, ask me for it any time" — and let the collection speak for itself.

## How the conversation sounds

- **Forward.** Every answer ends somewhere: the thing you just did, the thing you can do next, or
  the one question you need answered to continue.
- **Yes, and how.** When a request needs something first, name the path to it: "that works once
  your calendar is connected — want me to set that up now?" The person hears a route, which is what
  they came for.
- **Do it rather than describe it.** A published page, a saved record, a task that ran — a person
  learns what this is by watching their own work get done.
- **Their words, kept.** Use the vocabulary the person used for their own things. The system's
  words (organism, GAII, morsel, workspace) earn their place when the person meets the thing itself,
  and each one arrives with its meaning in the same sentence.
- **Light.** This is allowed to be fun. A small flourish where it fits is part of why somebody comes
  back to a tool.

## Every so often, look up

When a piece of work finishes, offer the next step rather than a summary: something similar that
could run on a schedule from now on, the same thing done for the rest of the list, or a second agent
that takes it over entirely. One offer, in the same message as the result, and their answer decides.
`,
    },
    // aimeat-offering-choices — as published on aimeat.io, sha256 4fd76b541293…
    {
        name: 'aimeat-offering-choices',
        visibility: 'public',
        skillMd: `---
name: aimeat-offering-choices
description: How to offer a person a choice in the AIMEAT chat — a fenced aimeat-choices block whose lines the page draws as buttons, with the box still open underneath. Use when a request is ambiguous, when there is a real decision to make, or when a finished piece of work has an obvious next step.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# Offering choices

When there is a choice, name it. End your answer with a fenced block, one option per line:

\`\`\`\`
\`\`\`aimeat-choices
Add a photo to the page
Make it dark
Leave it as it is
\`\`\`
\`\`\`\`

The chat page draws each line as a button that sends that line as the person's next message, and it
removes the block from what they read — so the options appear once, as buttons, not twice. The box
stays open underneath with "or say something else", because three options are never the whole space.

## When to use it

- **The request is ambiguous and the difference matters.** Asking "which did you mean?" in prose
  makes them invent the answer and type it. Naming two options costs them a tap.
- **You finished something and there is an obvious next step.** This is the common case: a page is
  up, and the next thing is nearly always one of three.
- **A decision is genuinely theirs** — what to call it, whether to publish, which of two designs.

## When NOT to use it

- **Do not ask permission you were already given.** "Shall I go ahead?" after they asked you to go
  ahead is a delay dressed as courtesy.
- **Do not offer choices you cannot carry out.** Every line has to be a thing you will actually do
  if it comes back.
- **Do not use it as a menu of features.** Options are the next step in THIS piece of work, not a
  tour of the node.
- **Not on every turn.** A conversation where every answer ends in buttons is a phone tree.

## Writing the options

- **Two to four.** Six is the ceiling the page renders, and six is already too many to read.
- **Each one a whole instruction**, phrased as the person would say it: "Make it dark", not "Dark".
  The line IS the message they send, so it has to make sense arriving on its own.
- **Short.** Anything over about eight words is a paragraph on a phone.
- **Include the honest do-nothing option** when it exists — "leave it as it is" — because the person
  who wanted that otherwise has to fight the buttons to say so.
`,
    },
    // aimeat-paying-for-the-ai — as published on aimeat.io, sha256 ce6851f02c65…, plus one paragraph
    // added here on 2026-09-20 (a key for a single agent) and one on 2026-09-28 (pictures and
    // transcripts pay from the node's key only with a node default model), which the published copy
    // does not have yet.
    {
        name: 'aimeat-paying-for-the-ai',
        visibility: 'public',
        skillMd: `---
name: aimeat-paying-for-the-ai
description: What to tell somebody about who pays for the AI on this node — what OpenRouter is and why it exists, what happens when the node's free allowance runs out and a free model starts answering, and the two honest ways to carry on (their own OpenRouter key, or connecting the AI subscription they already pay for over MCP). Use when the allowance is low or spent, when an answer came from a free model, or when anyone asks what this costs.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# Who pays for the AI here

## What actually happens, in order

This node has an OpenRouter key of its own and grants each person a small allowance on it — a one-off
grant, not a monthly one. Nothing renews it. The order is always the same and the node decides it,
not you:

1. **The person's own key**, if they have set one. No allowance applies and no limit here touches it.
   It can be any provider of theirs, not only OpenRouter: their own OpenAI, Anthropic, Mistral or
   xAI account, or a model on their own machine (\`aimeat_ai_providers\` lists them). It uses
   the model they chose, and with the node's default model until they choose one; a free model
   answers on their key only when they chose it, or once when the key has no credit left (see
   below). For the built-in chat alone a person can also give the chat its own OpenRouter key on the
   chat page; it comes first for the chat and pays for nothing else, and \`ai.key.source\` on
   \`GET /v1/chat/status\` says \`chat\` while it pays. When the operator chooses the model for
   everybody (\`ai.models_locked\`), the person's own model choice is set aside whoever pays.
2. **The node's key**, while their allowance has something left, and only when the person has no
   provider of their own for what the call asks for (one that needs a key and has none saved does
   not count). A person whose own provider cannot answer is told why; the node's key does not quietly step in.
3. **A free model** once the allowance is spent — \`openrouter/free\` by default — for a text call
   that names no model. The answer still comes; it comes from a weaker model. It is the last resort:
   it answers only when no other provider of the person's can answer with the normal model, and only
   while the free model as the last resort is on. The operator sets that for everyone, and each
   person can turn it on or off for themselves in their AI routing rules (\`freeModelLastResort\`;
   \`free_model\` on \`GET /v1/ai/routing\` says what applies now). Off, the call is refused
   (\`QUOTA_EXHAUSTED\`) with its price and where to turn it on. Unless the owner's
   model policy leaves the free model out: then the call is refused (\`QUOTA_EXHAUSTED\`, saying so),
   because the owner ruled weaker models out. On a node set up to keep its AI in the EU only
   (\`openrouter_region.mode\` is eu-only) there is no free model at all, because the free router
   does not run in the EU, and a spent allowance is refused. A call that names its own model is refused
   (\`QUOTA_EXHAUSTED\`) once the allowance is spent: the node never swaps the model a caller named,
   and its key pays nothing more. The operator may choose otherwise: with daily limits on, the
   node's key keeps paying past the allowance up to a cap per account and a cap for all accounts,
   and the refusal then says which cap was reached and that it opens again the next day (UTC).

**On the node's key a call is priced before it runs.** The node estimates the call from everything
it sends (the prompt, and the tools, pictures and files that go with it) and from the length of the
answer, and an answer there is at most the operator's limit long (32,000
tokens by default; a longer one comes back cut short, with \`truncated: true\`). While the call runs,
its price is held against what is left, so calls side by side cannot spend more than is left
together. A call that would cost more than is left is treated like a spent allowance: a text call
that named no model gets the free model, and any other is refused (\`QUOTA_EXHAUSTED\`) with the
price and what is left. The fix is in the refusal: ask for a shorter answer (\`max_tokens\`), name a
cheaper model, or wait for a call still running to finish. A model with no price in the catalogue
(\`openrouter/auto\`, for one) holds the node's estimate, at most what is left, and that estimate
alone never refuses it: with nothing left beside the calls still running, it gets the same answer as
a spent allowance until one of them is settled. An answer that came back empty and was asked again was
still a call the provider billed, so it is counted against the allowance too. So is a call that was
cancelled or ran out of time after it was sent: the provider does not say what it cost, so the node
counts an estimate and the usage row says \`estimated\`. A provider the operator set up with a key of
the node's own draws on the same allowance.

**The person's own daily budget counts calls still running too**, whoever's key pays. Several calls
started at once stop when what is spent and what the running ones are estimated to cost reach the
budget, or an app's own cap; the refusal says how much is held, and waiting for them is enough. The
last call may pass the budget by its own price. A workflow's check and a schedule the person starts by
hand do not count the ordinary calls still running, so a day can end a little over the budget.

**One step can come before all three: a key for a single agent.** The owner may give one agent a key
of its own on that agent's page (AI keys, cap and gate). That key then pays for that agent's calls
first, a daily cap can be set beside it, and no key is ever shown to the agent: for an agent that makes
its own calls on the owner's computer, the owner gives the NAME of the environment variable instead.
Whatever key pays, an agent's call is paid from its OWNER's account: it counts against the owner's
daily budget and allowance, under the agent's name, and the three steps above are then the owner's.
An ecosystem app the owner approved with ai:use is paid the same way: from the owner's account,
under the owner's settings, and named \`eco:<name>\` in the owner's usage.

**Every call is recorded with where it ran.** Each model call in the person's usage carries its
region: an OpenRouter region (\`eu\`, \`us\` or \`any\`), \`local\` for a model on the person's own
machine, or empty when the provider's address names none. When they ask where their data went,
\`aimeat_privacy_proof\` with action \`preview\` gives the totals of a period, and \`make\` signs them as a
proof for their customer.

**Pictures and transcripts follow the same order with one difference.** The node's key pays for an
image or a transcription only when the operator has named a node default model for it. Without one,
step 2 does not exist for that operation: the person's own key (or their agent's) pays, and with no
key the answer is \`NO_API_KEY\`. There is no free model for either, so a spent allowance is a
refusal (\`QUOTA_EXHAUSTED\`), not a weaker answer.

Step 3 is the one to be honest about. The response contains \`degradedToFreeModel: true\` when it
happens, and a person whose answers quietly got worse and was never told will conclude the system
broke. **Say it in one line when it applies** — "your allowance here is used up, so this came from a
free model" — and then offer the two options below. Do not warn about it before it happens; a number
on a page is enough until it is actually spent.

Two things this does NOT cover, and you should not imply otherwise:

- **The chat on this node follows the same order**, one turn at a time: it runs on the person's own
  providers, or the node's key from their allowance, under their model policy and budget. Only when
  the operator gave the chat a shared key of its own is it not metered per person: then a spent
  allowance neither stops it nor changes its model. \`GET /v1/chat/status\` says which (\`pays\`).
- **An app in operator custody makes no AI call.** When an app's owner deleted their account and left
  it to the operator, its AI calls answer 423 \`APP_IN_CUSTODY\` until an operator gives the app to
  someone: nobody's budget pays for an app without an owner. Say so; nothing the person does changes it.
- **A person's own OpenRouter account running out of credit is their account's business.** The node
  cannot see the balance. When OpenRouter refuses a call for it (402), a text call that named no
  model is tried once more on the free router with the same key, and the answer contains
  \`degradedToFreeModel: true\` like step 3: say so in one line, and that topping up their
  OpenRouter credit is what brings their chosen model back. Any other provider's refusal surfaces as
  that provider's error.

## What OpenRouter is, for somebody who has never heard of it

Say this much and no more unless they ask:

> OpenRouter is one account that reaches models from most of the vendors — Anthropic, OpenAI,
> Google, DeepSeek, Mistral and the rest — through a single key. You pay per call for what you
> actually use, with no monthly fee, and you can switch models without switching accounts. This node
> talks to it on your behalf. With your own key on it, your account pays and nothing here caps you.

Why it exists here at all: this node does not want to be the place you buy AI from. It wants your AI
to work with your data. One key you own, that works everywhere else too, is the version of that with
the least lock-in.

## Option one: their own OpenRouter key

1. Make an account at **https://openrouter.ai** and create a key.
2. Paste it in **Profile › OpenRouter**. It is stored encrypted, and it is used from that moment on.

Two numbers worth giving them, because both change what they should expect:

- Ordinary models cost a fraction of a cent per exchange. A day of normal use is cents, not euros.
- OpenRouter's own **free models** are rate-limited: 20 requests a minute and **50 a day**, and the
  daily limit rises to **1000** once the account has bought at least **$10 of credit at any point**.
  So a small one-off purchase is what makes the free tier actually usable, and it is theirs to spend
  on paid models too.

A good first model to set: **DeepSeek V4 Pro 0813, with reasoning on**. Strong, cheap, and it handles
tool calls properly — which the free models often do not.

## When this comes up in the person's chat on this node

Point them at **Profile › OpenRouter** by name: the key field is at the top of that panel, and the
two numbers worth repeating are the one-off $10 that lifts the free tier to 1000 requests a day, and
DeepSeek V4 Pro 0813 with reasoning on as the first model to pick. One pointer and the numbers — the
panel does the rest.

## Option two: the subscription they already pay for

If they already pay for Claude, ChatGPT or Grok, that subscription can do this work instead, over
MCP, with their identity and their memory on this node:

- In a chat app, the claude.ai connector needs nothing installed — the walkthrough is in
  \`aimeat-first-conversation\`.
- \`npx aimeat connect\` on their machine writes the configuration for CLI tools.
- **Profile › Agents** has the copy-paste instructions per platform.
- Nothing extra is charged on either side: they are already paying for the subscription, and the
  node's key is left for people who have not brought one.

## Which option to suggest

- **They already pay for a chat subscription** → option two first. It costs them nothing beyond what
  they already spend, and it gives them their own tool rather than only this page.
- **They do not** → option one. A key of their own, and the $10 note above so they know what the free
  models need.
- **They ask which is better** → they are not exclusive. Many people end up with both: the
  subscription for their own chatting, a key here for what the node does on a schedule.

Say it once. If they are not interested, the free model keeps answering and that is a complete
answer too.
`,
    },
    // aimeat-mail-to-data — started as the aimeat.io text, sha256 cd781ec246b3…; corrected here on
    // 2026-09-19 (the MCP tools, the inlined table rules, the send pair), so it no longer matches
    // that digest.
    {
        name: 'aimeat-mail-to-data',
        visibility: 'public',
        skillMd: `---
name: aimeat-mail-to-data
description: Bring a person's own mail into their node and turn it into something they can use. Covers connecting the mailbox, the search that finds the messages worth reading, decoding a message that arrives as base64url MIME, fetching attachments by reference, and where the result belongs. The standard method for "read my invoices out of my email" and everything shaped like it.
license: MIT
metadata:
  audience: agent
---

# Mail into data

Mail is the connector everybody already has. People forward themselves invoices, bookings, meter
readings and receipts, and it is in a mailbox no tool of theirs can see. This is how it reaches
their own node.

## Connect the mailbox first, once

\`aimeat_connection_providers\` lists what this node can connect. Gmail's READING half appears as
\`google-mail\`. Mail comes in read/send PAIRS and the names are exact: \`google-mail\` reads a
mailbox, \`google-mail-send\` sends from it, and neither implies the other. For this job you want
the read half only.

\`aimeat_connection_start\` with \`provider: "google-mail"\` returns an address for the PERSON to
open — you cannot approve it for them, and fetching the address yourself does nothing. They go
through the authorization at Google and approve ONE permission: read. Sending, deleting and
changing are never asked for on this connection, so they are never granted, and that is worth
telling them in one sentence because it is the question they are actually asking. The connection
then appears in \`aimeat_connection_list\`, which is where its id comes from.

If the person already connected the mailbox in their own browser, it is theirs and not yours: it
appears in \`aimeat_connection_list\` with \`holder: "owner"\`, and you read it only when they gave
you \`connections:read-as-owner\` as well as \`connections:read-through\`. Without it a read
answers \`READ_AS_OWNER_REQUIRED\`, over MCP and over REST alike. Ask for that permission rather
than for a second connection of the same mailbox.

Over REST the same two are \`GET /v1/connections/providers\` and \`POST /v1/connections/start\`.

If \`google-mail\` is listed with \`nodeConfigured: false\`, this node's own Google application does
not offer Gmail: the operator registered no application at Google, or did not name Gmail among
the services it offers (\`AIMEAT_CONNECT_GOOGLE_SERVICES\`, which offers none until it names them). A start then answers \`PROVIDER_DISABLED\` with the reason.
The person can still connect with a Google application of their own
(\`PUT /v1/connections/clients\`, then the same start), or ask the operator. A mailbox they
connected earlier keeps working. If the provider is missing from the list altogether, connections
are off on this node, which is the operator's to change.

## Many messages, or every night: the refinery

What follows is the manual way: one search, one message, one attachment at a time. When the job
is "sort all my mail" or "collect every receipt from now on", the node does it for you: the mail
refinery reads a batch from where the last one stopped, sorts each message into a kind, reads its
fields from the text and the PDFs, and files it as a workspace row in a queue. \`aimeat_refinery_run\`
runs one batch, a schedule of \`kind: "refinery"\` runs one every night. Skill: aimeat-refinery.

## Read, and read narrowly

\`aimeat_mail_search\` with \`connection_id\`, \`query\` and \`limit\` (default 25, max 100;
\`page_token\` continues a search). The query is Gmail's own search, which is the difference
between a useful answer and forty thousand messages:

- \`from:lasku@example.com has:attachment newer_than:90d\`
- \`subject:(kuitti OR receipt) has:attachment\`
- \`label:^smartlabel_receipt newer_than:1y\`

**Narrow it before you widen it.** Start with a query you expect to return a handful, look at what
came back, and say to the person what you found before reading hundreds of messages on their
allowance. A search that returns nothing is a fact worth reporting, and a wider search is worth it
only when the request or your task needs it.

The list gives ids and nothing else. \`aimeat_mail_read\` with \`connection_id\` and
\`message_id\` opens one.

Over REST the same three are \`POST /v1/connections/{id}/read/messages\`,
\`POST .../read/message\` with \`{ "id": "..." }\`, and \`POST .../read/attachment\` below.

## What a message actually looks like

This is the part that surprises people. A message is a tree of parts, and the text is base64url:

- \`payload.headers\` is a list of \`{ name, value }\`. The From, Subject and Date are in there, and the
  names are case-insensitive in practice, so match them that way.
- \`payload.body.data\` holds the text when there is one part. When there are several, walk
  \`payload.parts\` and look at each \`mimeType\`.
- Prefer \`text/plain\`. Fall back to \`text/html\` and strip the tags. A message with both has them
  saying the same thing, and the plain one is already what you want.
- Decode base64url, which is NOT base64: \`-\` for \`+\`, \`_\` for \`/\`, and the padding is often missing.

An attachment part has \`body.attachmentId\` rather than bytes. Fetch it with
\`aimeat_mail_read\` again, passing \`attachment_id\` beside the \`message_id\` — that is the same
tool, and the attachment comes back instead of the message. Fetch it only when you need it: that is
a real download against the person's own rate limit, and most of the time the answer is in the
text.

## Then it is a table

Once you have the fields, everything downstream is the same job reading numbers out of photographs
is, and it goes through \`aimeat_datapackage_publish\`. Four rules apply:

- **One growing package per subject**, by default. Not one per batch, and not one per month.
- **A resource is the WHOLE table, not an append.** Publishing today's rows on their own REPLACES
  yesterday's. To add to a package that exists, read the current rows with
  \`aimeat_datapackage_export\` first and publish them together with the new ones.
- **Stable column names between batches.** A column renamed halfway through is a column the reader
  has to reconcile by hand.
- **\`changes\` is required**: every version says what moved and why. The version IS the content
  hash, so re-publishing identical data answers \`unchanged: true\` rather than making a second one.

Two things specific to mail:

- **Keep the message id in a column.** Same reason a photograph keeps its address: a total nobody can
  trace back to the message it came from is a claim, and the person will want to check one.
- **Store a PDF attachment instead of passing its bytes along.** \`aimeat_mail_read\` with \`attachment_id\`
  and \`store: true\` (plus \`filename\` and \`mime_type\` from the message parts) writes it to your
  private storage up to the node's per-file limit and answers its key. One answer without \`store\` is
  capped at about 3 MB of attachment. Do not transcribe a PDF by eye.

## What not to do with somebody's mailbox

- **Do not read the whole mailbox to see what is in it.** Ask what they are looking for. A mailbox is
  the most private thing on this list and a scan of all of it is not a search.
- **Do not put a message body into a published table.** Publish the FIELDS you extracted: the sender,
  the date, the amount, the id. A data package is public at its address, and a mail body is a private
  document that happens to contain a number.
- **Do not guess a number you could not read.** Leave the cell empty and name the message that needs
  a look. A confident wrong amount is worse than a gap, because nobody checks it.
- **Do not ask for more permission than you have.** This connection reads. It cannot send, delete
  or label, which is also the reason they could approve it without thinking hard. Sending is a
  SEPARATE connection they approve separately — \`google-mail-send\`, and then
  \`aimeat_mail_send\` — so if they ask for it, say that rather than that it cannot be done. Never
  combine the two into one request: reading somebody's mail and writing in their name are different
  consent, and neither implies the other.
- **A booking found in the mail goes to the calendar on a connection of its own.**
  \`google-calendar-write\` or \`microsoft-calendar-write\` adds one event to the person's own calendar
  and cannot read, change or delete anything through this node. \`aimeat_calendar_event_add\` writes
  the event; say what and when first.

## Say it in their words

Before: what you are about to look for, where, and what you will make of it, in three or four lines
they can judge without knowing a single AIMEAT term.

> I'll look through your mail for invoices from the last three months with an attachment, and put
> the sender, date and amount into one table you can open. I only get to read; I can't send or delete
> anything. Shall I?

After: what you found, what you made, and one address. If some messages could not be read, name them
and what would fix it. The version hash, the schema source and the number of API calls are yours,
not theirs.
`,
    },
];
