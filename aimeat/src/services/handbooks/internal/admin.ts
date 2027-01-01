/**
 * @file admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operating handbook for the v2 `admin` surface (/v2/mcp/admin). Self-contained; tool
 *   list mirrors MCP_SURFACES.admin. Operator/owner governance — the operator tools are offered only
 *   to an operator's agent holding the operator:admin permission, and ask again at call time.
 * @version-history
 *   2027-01-02 -- aimeat_admin_usage: when the chat's calls are in the figures and when they are not.
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-29 -- Computers the operator runs for the accounts: aimeat_admin_computers (consumer accounts phase 9).
 *   2026-12-28 -- An appeal is not decided by who made the decision (security review portion 85, A-4).
 *   2026-12-28 -- The incident app_grant_words_repaired and its two decisions (security review portion 86).
 *   2026-12-27 -- Moderation: opening and deciding content, and the moderator role (consumer accounts phase 5).
 *   2026-12-26 -- The incident of the rows an earlier account of a name left (Jouni, 2026-12-26).
 *   2026-12-26 -- A feature turned off is off at once, and on at the next start (security review portion U8).
 *   2026-12-25 -- The incident of account names in other people's older records (security review portion 59).
 *   2026-12-25 -- A change of an approved incoming webhook waits for the operator (security review, decisions
 *     of portions 53 and 54).
 *   2026-12-24 -- Account lifecycle: reading and clearing what a person's profile shows (security review, item 45.1).
 *   2026-12-24 -- An operator's agent sets the classification switch, the regulated modes and the
 *     enterprise grant either way, and decides on the node policy with classification:decide (security
 *     review, items 50.5a and 50.5d).
 *   2026-12-24 — Federation: tier home_account, the account here connected to the account at the joined AIMEAT.
 *   2026-12-24 -- Federation: tier home, this AIMEAT as a person's home computer.
 *   2026-12-24 -- Federation: aimeat_admin_federation_support_set, and what waits for an earlier support server (Jouni, 2026-12-24).
 *   2026-12-23 -- Federation: a waiting peering request is decided with aimeat_admin_federation_request_decide (security review portion 47).
 *   2026-12-23 -- Federation: the member accounts of a removed peer's people, and close_member_accounts (security review portion 46).
 *   2026-12-23 -- Networks: preview_rules before publish_rules, how a withdrawn server may come back, the
 *     networks a removed peer is still in, and an agreement that asks before a handover (security review
 *     portion 47).
 *   2026-12-22 -- Federation: aimeat_admin_federation_join, joining another node at a chosen tier.
 *   2026-12-22 -- Security incidents: erased_group_members (security review portion 32).
 *   2026-12-22 -- consent.app_party_signups_per_hour also counts sign-in requests and opened links;
 *     a closed account's paid contracts run to their end, and stop_paid_contracts stops them.
 *   2026-12-23 -- Typical uses: marking an app's errors as looked at (aimeat_admin_app_errors_review).
 *   2026-12-21 -- Typical uses: where apps break (aimeat_admin_app_errors).
 *   2026-12-19 -- Typical uses: the node's event targets and the operator alerts (aimeat_admin_event_targets,
 *     _event_target_set, _delete, _test, aimeat_admin_operator_alerts).
 *   2026-12-17 -- Typical uses: the usage watch's findings and steps (aimeat_admin_usage_watch, _decide, _steps).
 *   2026-12-15 -- SSO: an agent changes the mcp_ fields while the grant is on; create's restore and the
 *     organism owners' notice (the developer's decisions of 2026-12-15).
 *   2026-12-15 -- The incidents with entries name the usernames an erasure keeps reserved
 *     (erasure_name_reserved, "retry" or "keep"; F-2eeac82ed3).
 *   v1.59.0 -- 2026-12-19 -- Third-party libraries for apps: an operator adds one to the running node
 *     with aimeat_cortex_install (spec.shelf: node, the licence fields, asset files).
 *   v1.58.0 -- 2026-12-15 -- The federation paragraph says that the name on a relay without a claim is
 *     not verified (not_ready_note, last_unclaimed_note; F-29cf179106).
 *   v1.57.0 -- 2026-12-14 -- Merging two networks: aimeat_network_agreement hand_over and retire (federation phase 4, 4.5).
 *   v1.56.0 -- 2026-12-14 -- Network agreements: aimeat_network_agreement (federation phase 4, 4.4).
 *   v1.55.0 -- 2026-12-13 -- Networks of nodes: the members behind, and the network's AIMEAT group (federation phase 3).
 *   v1.54.2 -- 2026-12-29 -- One account from a backup: aimeat_admin_account_restore.
 *   v1.54.1 -- 2026-12-27 -- An account that only reads: aimeat_admin_account_read_only and _state.
 *   v1.54.0 -- 2026-12-13 -- Account lifecycle: aimeat_admin_owner_delete erases an account already deactivated.
 *   v1.53.0 -- 2026-12-13 -- Networks of nodes: aimeat_federation_network, what runs on the hub and what on
 *     the joining node (federation phase 1).
 *   v1.52.0 -- 2026-12-10 -- Records of processing: the parts tias and anonymisations, and a DPIA's fria section.
 *   v1.51.1 -- 2026-12-08 -- workflow_run_move_left: which kept key still works, and no memory route writes or restores
 *     a `workflows.` key (security review of L2).
 *   v1.51.0 -- 2026-12-08 -- The incident workflow_run_move_left and its two decisions, delete and keep.
 *   v1.50.0 -- 2026-12-06 -- The AI Act status of the node (aimeat_compliance_report section ai_act) and the
 *     approvals export narrowed to one organism (organism_id).
 *   v1.49.0 -- 2026-12-05 -- The organisation's identity provider decides MCP access: the mcp_ fields of
 *     aimeat_admin_sso_update and the setting only the operator in person switches on.
 *   v1.48.0 -- 2026-12-05 -- The approvals export of the whole node: aimeat_compliance_report with approvals_export.
 *   v1.48.0 -- 2026-12-05 -- The inventory of AI tools (aimeat_admin_agents, view inventory, actions import
 *     and invite), the list of approved programs (agents.approved_clients, agents.approved_client_list) and
 *     what the inventory cannot say.
 *   v1.47.1 -- 2026-12-03 -- Security classes: the EU pack beside TL and NATO.
 *   v1.47.0 -- 2026-12-01 -- Apps on their own domains: aimeat_admin_domains, aimeat_admin_domain_decide.
 *   v1.46.1 -- 2026-11-27 -- An operator service's id is reserved for it while the entry exists; a refused
 *     request from the service is answered OPERATOR_SERVICE_REFUSED and stored nowhere.
 *   v1.46.0 -- 2026-11-26 -- Operator services phase 2: audience, required, the private read with its reason,
 *     how to help, and the per-account switch (account_off, account_on).
 *   v1.45.1 -- 2026-11-26 -- An operator service's entry needs its description.
 *   v1.45.0 -- 2026-11-26 -- agents.operator_services and aimeat_admin_service_access: an outside service
 *     with an agent in every account.
 *   v1.44.0 -- 2026-11-26 -- The incident stray_agent_faces and its two decisions, delete and keep.
 *   v1.43.0 -- 2026-11-21 -- The incident workspace_write_role and its two decisions, enforce and keep.
 *   v1.42.0 -- 2026-11-21 -- compliance.regulated_ai_modes: what an outside AI model gets of regulated
 *     data (five modes, drop included), and the report's regulated_ai section (feature audit item 1.3).
 *   v1.41.0 -- 2026-11-19 -- A declared organism's customer due diligence: aimeat_kyc_customer,
 *     aimeat_kyc_suspicion_mark and aimeat_kyc_settings; decisions in person on the card.
 *   v1.40.0 -- 2026-11-19 -- Anti-money-laundering: the setting AIMEAT_AML_MODE, section 13 of the report,
 *     the part `aml` and the concept explanations with their official sources (services/aml/).
 *   v1.39.0 -- 2026-11-19 -- The node's own front page per language: aimeat_site_template.
 *   v1.38.0 -- 2026-11-19 -- Moderation review: aimeat_admin_flags, _flag_review, aimeat_flag_appeal, aimeat_appeals, aimeat_appeal_review.
 *   v1.37.0 -- 2026-11-19 -- Outside apps: aimeat_ecosystem_app_list and aimeat_ecosystem_app_revoke.
 *   v1.36.6 -- 2026-11-15 -- The SSO and offboarding paragraphs say connection, sign-in and action, not door.
 *   v1.36.5 -- 2026-11-15 -- The usage paragraph says "this server's own key", not "the house key".
 *   v1.36.4 -- 2026-11-15 -- consent.app_party_max: the most people one app holds (10 000), in place of the fixed 1000.
 *   v1.36.3 -- 2026-11-14 -- aimeat_admin_usage reads a node usage report with report (tool, day, model and the rest).
 *   v1.36.2 -- 2026-11-14 -- aimeat_consent_list lists the agent's own consents, and the account's with
 *     consent:read-as-owner.
 *   v1.36.1 -- 2026-11-14 -- The balancing test setting (required, optional, off) and who approves.
 *   v1.36.0 -- 2026-11-13 -- Records of processing: an app's balancing test (legitimate interests),
 *     read across every app with part lias, and the gaps that name it.
 *   v1.35.1 -- 2026-11-08 -- A receiver is an incoming webhook and its key an API key in what the
 *     operator reads; the tool and the setting keep their names (developer, 2026-11-08; secaudit2026nov08b
 *     round 15b).
 *   v1.35.0 -- 2026-11-08 -- The erased lock holders incident's locks are entries decided with "pseudonymise"
 *     or "keep" (secaudit2026nov08 round 14b).
 *   v1.34.0 -- 2026-11-07 -- aimeat_admin_receivers and visibility.receivers_mode: every receiver, the stop and the decision.
 *   v1.34.0 -- 2026-11-08 -- Which files a store is for: `takes`, file_store.min_mb and file_store.kinds
 *     (wish-a-file-store-says-what-it-is-for-so-small-files-stay-in-post).
 *   2026-12-24 -- Backups: aimeat_admin_backup.
 *   v1.33.0 -- 2026-11-05 -- aimeat_admin_key_reencrypt: replacing the data key (codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   v1.32.0 -- 2026-11-02 -- consent.app_party_signups_per_hour and consent.app_party_pending_hours (secaudit2026nov02d round 13).
 *   v1.31.0 -- 2026-11-01 -- aimeat_admin_app_party_registrations: the apps that ask to let people register, and the decision (WP9b).
 *   v1.30.0 -- 2026-11-01 -- Data intermediation: the setting, section 12 of the report and the part
 *     `intermediation` (plan doc-mvwxcas3dom3, D7).
 *   v1.29.0 -- 2026-10-31 -- A store test's browser_access and the CORS rule it gives.
 *   v1.28.0 -- 2026-10-30 -- Named node stores: aimeat_admin_file_store_set and _remove, the default, the
 *     stores everyone may choose, a move between node stores (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.27.0 -- 2026-10-29 -- The platform-fee incident's records are entries decided with "uncount" or
 *     "keep" (secaudit2026oct26 round 8c).
 *   v1.26.0 -- 2026-10-29 -- Where stored files keep their bytes: the node's S3 or Azure Blob store, people's own, the four admin tools.
 *   v1.25.0 -- 2026-10-29 -- Records of processing: an app gets a register only when others see its
 *     personal data or it keeps regulated data; every app's reach is in the report's processing.apps.
 *   v1.24.0 -- 2026-10-27 -- The subdomain incident's addresses are entries decided with "app_only" or
 *     "keep" (Jouni, 2026-10-27).
 *   v1.23.0 -- 2026-10-26 -- The incident that names capabilities with an unknown visibility word
 *     (secaudit2026oct22).
 *   v1.22.0 -- 2026-10-25 -- A deactivated account's background work waits; incidents that name records
 *     to clear, delete or keep, among them the schedules older erasures left (secaudit2026oct22).
 *   v1.21.0 -- 2026-10-25 -- aimeat_admin_config lists every node setting (section, q); aimeat_admin_config_set changes them.
 *   v1.20.0 -- 2026-10-25 -- Apps open to the internet on a closed node: the list, the decision, the trusted owners.
 *   v1.19.1 -- 2026-10-24 -- The records of processing: scope "all", and item_id with set (C7.7).
 *   v1.19.0 -- 2026-10-23 -- Security classes (the TL and NATO packs) and the records of processing (plan doc-mvlftkh9zmc9).
 *   v1.18.1 -- 2026-10-18 -- The default limits' offer waits until classification is switched on.
 *   v1.18.0 -- 2026-10-18 -- Classification: the default limits a new node takes, and the Security page
 *     incident that offers them on a node that ran before (plan doc-mvdipuyqraas, L5.1).
 *   v1.17.0 -- 2026-10-18 -- Classification: a label's maxAudience and the owner's audience exception
 *     (plan doc-mvdipuyqraas, L3).
 *   v1.16.0 -- 2026-10-03 -- Faces for the themes: aimeat_theme_font_save, the licence the operator answers
 *     for, "licence unknown" at an audit, and the owners' fonts as an inventory (the font manager).
 *   v1.15.0 -- 2026-10-02 -- When the person asks for a new agent (new-agent.ts), after agent
 *     classification: this surface carries aimeat_agent_propose and no handbook said what it is for.
 *   2026-10-31 -- Federation: the daily ceiling on what a peer's settlements add, and
 *     aimeat_admin_federation_settlement_ceiling_set (secaudit2026oct31w2 round 10).
 *   v1.14.0 -- 2026-10-01 -- Federation: the roster's `origin`, and aimeat_admin_federation_peer_remove for
 *     freeing a node id held under another key.
 *   v1.13.1 -- 2026-09-30 -- Classification: a person in their own session or an app makes an
 *     exception, never an AI; the node level needs operator:admin for an operator's agent.
 *   v1.13.0 -- 2026-09-30 -- Updates: aimeat_admin_node_update, a newer AIMEAT on npm and the update prompt.
 *   v1.12.0 -- 2026-09-30 -- Classification: an AI sees everything by default; exception_list at level node.
 *   v1.11.0 -- 2026-09-29 -- Classification (TARGET-082): the node's switch and switch_set, the node
 *     policy at level node, the audit log, and the Content Classifier's daily caps.
 *   v1.10.1 -- 2026-09-29 -- The federation paragraph says the relay-claim default is required from
 *     3.20.0.
 *   v1.12.0 -- 2026-10-02 -- aimeat_package_sale review: the operator approves what the version on sale can do.
 *   v1.11.0 -- 2026-10-02 -- aimeat_package_sale offer, price, catalogue, requests, decide and claim; aimeat_package_claim.
 *   v1.10.0 -- 2026-09-29 -- aimeat_package_sale: sell a repository's packages with no token.
 *   v1.9.0 -- 2026-09-28 -- aimeat_admin_install_set: plan first, ask for the missing values, apply.
 *   v1.8.0 -- 2026-09-25 -- The federation paragraph names relay_claims.not_ready and
 *     aimeat_admin_federation_relay_claim_set, before the default turns required in 3.20.0.
 *   v1.7.0 -- 2026-09-24 -- The operator tools are offered only to an agent the operator ticked
 *     operator:admin for (security audit A8-1), and the opening paragraph says so, and says to ask the
 *     operator for the tick, instead of promising an "Operator role required" answer.
 *   v1.6.1 -- 2026-09-18 -- The moderation paragraph no longer names aimeat_knowledge_list, which this
 *     surface does not carry. Instruction review.
 *   v1.6.0 -- 2026-09-12 -- aimeat_admin_federation, with the thing that trips every operator:
 *     approving a peering request connects nothing until somebody presses Activate.
 *   v1.5.0 -- 2026-09-12 -- aimeat_admin_knowledge, with the thing an AI reading it has to say out
 *     loud: the total, not the page length. The catalogue tool answers a smaller question and
 *     nothing said so.
 *   v1.4.0 -- 2026-09-12 -- The organisation sign-in order is six steps, and the sixth is a node
 *     setting no tool here can reach. An AI that stops at five reports a finished setup behind a
 *     shut door.
 *   v1.3.0 -- 2026-09-12 -- aimeat_admin_usage, with the two things an AI reporting a bill has to
 *     say out loud: which of the three totals is the operator's, and that none of them contains the
 *     chat agent's key.
 *   v1.2.0 -- 2026-09-12 -- aimeat_admin_statistics, and the correction that goes with it:
 *     aimeat_admin_stats was described here as "health/metrics" and carries neither.
 *   v1.1.0 -- 2026-08-24 -- Organisation sign-in (BR-04): the SSO-connection tools, the setup
 *     order that works, and the manual account disable/enable pair.
 *   v1.0.0 -- 2026-05-30 -- Initial admin-surface handbook
 */
import { NEW_AGENT_MD } from './new-agent.js';

export const ADMIN_HANDBOOK = `# AIMEAT — Admin / Governance Surface Handbook

You are connected to the **admin** surface: operator and owner governance for the node. This is
sensitive — node administration, content moderation, data-sharing governance, and owner-side agent
management. The node administration tools are for the **operator's** own agent: they are offered
only when the operator has ticked the \`operator:admin\` permission for this agent, which "Full access"
does not include. If one you need is missing, ask the operator to tick it. Use deliberately.

## Your tools

**Node administration (operator).** \`aimeat_admin_usage\` (what AI COSTS here, and whose money it
is: \`whose_money.house\` is the operator's own bill, \`whose_money.own\` is other people's provider
accounts and costs them nothing, \`whose_money.ledger\` is a third count off a different table — never
add the three together. \`ceiling_usd\` is the grant × the accounts: the most this server's own key can cost
before somebody is refused. Read \`keys.chat.metered_here\` before you report a total: true means the
chat's calls are in these figures; false means the chat runs on one shared key of its own and no
figure here contains it, so say that with the total, and pass ask_provider true to get the provider's
own figure for that key. Give \`report\` and it reads one usage report across the node
instead, as GET /v1/admin/usage/summary does: \`tool\` for which tools are called and which refuse or
fail, \`day\`, \`model\`, \`app\`, \`agent\`, \`user\` and the others it lists; add \`owner\` for one
person's slice) · \`aimeat_admin_statistics\` (what the node COUNTED: requests,
memory, refusals, the day-by-day tallies, and the live gauges — give both \`from\` and \`to\` for a
period, neither for the node's whole life, and read it both ways to tell a quiet period from a
counter nothing writes) · \`aimeat_admin_stats\` (a different question: how many agents, actions,
boards and work items the node HOLDS, the morsels in circulation, and \`over_quota\`: which accounts
hold more than their memory or file quota, so a save that adds is refused for them until they remove
something or you raise \`quota.memory_mb\` or \`quota.storage_mb\`) · \`aimeat_admin_agents\`
(all agents; with \`view: "inventory"\` the AI tools the people of this server use, one row per
program and no person in it: what registered or began a sign-in and never finished, what a person
signed in with, what the server refused, and what people named in the team onboarding or the
operator's own list names without ever connecting here. Filter with \`state\` and \`q\`. Say the
limits with every answer, in plain words, because the answer carries them under \`limits\`: the
server sees only programs that contact it; a program's name is the program's own statement and
proves nothing; the inventory describes ordinary use and does not stop someone who states a false
name on purpose. An answer count under five is not shown. \`action: "import"\` with \`csv\` brings in
the operator's own list, such as a network log summed by program; \`action: "invite"\` with
\`program\` and \`owners\` asks named people to connect that program to their own account. The list
of approved programs is the settings \`agents.approved_clients\` and \`agents.approved_client_list\`:
off by default; on, a program not on the list is refused when it registers, signs in or renews,
with a message that says who to ask. You may switch it on and take a program off; switching it
off or adding a program is the operator's own press on the Config page. Before you switch it on,
read the inventory and tell the operator which connected programs are not on the list, because
they stop working at their next renewal) · \`aimeat_admin_config\` (every node setting, as the admin Config page shows it; pass
\`section\` such as ai or auth, or \`q\`, because the whole list is over four hundred) ·
\`aimeat_admin_config_set\` (change settings, \`changes: [{ path, value }]\`, through the same checks as
the Config page; a setting marked \`appliesAt: "restart"\` takes effect when the node next starts, and one
marked \`"restart-to-enable"\` turns a feature off at once and on when the node next starts, so
say that; a secret is set on its \`set_path\` and never read back; a setting the node's host sealed is
refused) · \`aimeat_admin_mint\` (mint morsels — irreversible ledger credit, daily cap enforced; it adds
pacing nobody earned, so use it sparingly).

**Updates (operator).** \`aimeat_admin_node_update\` — is a newer AIMEAT published than this node
runs, when it was released, and what is new in it (\`whatsNew\`, the change-log entries the node does
not have yet). Tell the operator the version, the date and the new things in plain words. Its
\`prompt\` is a ready update prompt for an AI with a shell on the node's machine (Claude Code, Codex):
offer it, and let the operator decide when, because the update restarts the node. After an update,
call it with \`refresh: true\` and check that \`current\` is the new version. The node asks aimeat.io when it
starts and once a day; \`report\` is what it tells about itself with that check, word for word, and the
setting \`node.update_check_report\` reduces it or switches it off. On a node that others ask,
\`aimeat_admin_statistics\` with \`installations: true\` counts what they reported: versions, modes, the
tools used most and the ones that fail.

**The node's own front page, per language (operator).** \`aimeat_site_template\` reads, stores and
deletes a whole HTML page the operator wrote, which / serves instead of the built-in front page, and
its language versions, one whole page per language beside it. \`action: "get"\` first: it answers
the page and \`languages\`, the versions there are. \`"set"\` with \`template\` stores the default page,
and with \`lang\` (such as "en") the version for that language, which needs the default page first and
whose own \`<html lang>\` names that language. A reader whose language has a version gets it, and
everyone else the default page. \`"delete"\` with \`lang\` removes that version; without it the whole
front page goes and the built-in one comes back, so say that to the operator before you do it. The
page changes at / at once. The order of the built-in front page's blocks is a different thing:
\`aimeat_surface_layout_set\`.

**Faces for the themes (operator).** \`aimeat_theme_font_save\` adds a face (a font) to this node, so
its themes and the Design Book can use it at once, with no update: give \`family\`, the woff2
\`files\` with the weight and style of each, and what is known of its licence (\`licence\`,
\`copyright\`, \`source\`), then PUT each file's bytes to its \`upload_url\`. The faces this node ships
with have free licences; a face the operator adds is always marked as added, never as base setup,
and the operator answers for it. So ask the person for the licence and the copyright holder before
you add a face, and add only faces they may lawfully use. Without them the face is marked licence
unknown, which means nobody can say it was lawfully obtained, and it shows on the Fonts tab, on the
Libraries page and as a finding in the compliance report. There is no limit on size or number; the
only check is that the bytes are woff2. \`remove: true\` is refused while a style uses the face.
\`aimeat_theme_list\` lists every face under \`fonts\`, and for the operator also the fonts owners keep
in their own storage for their apps: those are each owner's own, an inventory only. Owners do not
add theme faces.

**Third-party libraries for apps (operator).** \`aimeat_cortex_install\` adds a third-party browser
library (a chart library, a game engine, a WebAssembly build) to this node while it runs, so apps
load it from here with no update: a manifest with \`spec.shelf: node\`, the entry script as a lib
component, every other file (a stylesheet, a worker, a \`.wasm\`) as a lib component with
\`asset: true\`, a prompt component as the guide an AI reads, and the licence (\`spec.license\`,
\`spec.copyright\`, \`spec.source\`). Ask the person for the licence and the copyright holder first:
without them the library is listed as licence unknown, and the operator answers for what they add.
Its code runs inside every app that loads it, so add only code the person trusts. An update is
\`update: true\` with a new \`spec.version\`: every version is kept and served for good at
\`<name>@<version>\`, and a kept version takes no other bytes. \`GET /v1/library-packs\` lists the
library with scope \`node\` and \`added: true\`, its licence facts and the apps that load it; the
admin Cortex page has the same as a section and a dialog. Only an operator may ask for the shelf.

**Federation (operator).** \`aimeat_admin_federation\` — where this node stands with the other nodes
it talks to. Lead with \`needs\`, not with the peer count: approving a peering request does NOT
connect anything, it leaves the peer at \`approved\` until somebody presses Activate, and that
half-finished state is the commonest thing waiting here. Two more to say out loud when they are
true: \`signin.reaches_nobody\` means the sign-in policy is on and admits nobody, and
\`offer.gives_nothing\` means this node reads the federation and puts nothing into it, which is
usually nobody's decision. \`book.age_days\` says whether the directory is worth mirroring again.
\`relay_claims.not_ready\` names the peers still relaying here without a signed claim: this node
refuses those relays, and no setting lets them through. Their operators update them. Tell the
operator, and say that the name is not verified: such a relay is named by its sender, so the list
is a sign and not proof (\`not_ready_note\`, and \`last_unclaimed_note\` on the peer's row). Each row of the peer list says how the peer
arrived (\`origin\`): a peer a package grant or an install set added without the operator is
\`recorded\` with who asked. To join another node, ask the operator for its address and the tier this
node gives it (contact: messages only; visiting: a trial; member: full work together) and call
\`aimeat_admin_federation_join\`; tell them what the answer's \`next\` says, usually that the other
operator approves the request and needs this node's id. A server that asks to join this node waits in
\`requests.pending\`; answer it with \`aimeat_admin_federation_request_decide\` when the operator has decided. Say
first when the row has \`replaces_held_peer\` (another key than the peer held under that id: the operator confirms
it with the other server's operator before you send \`replace_key\`) or \`removed_before\` (the operator removed that
server; only the operator's approval or code lets it back). When this AIMEAT is on the person's own computer and
they have an account on the other one, use tier \`home\`: the answer's \`approve_url\` is where they sign in
and allow this computer within 15 minutes, nobody else approves it, and \`home_link\` in
\`aimeat_admin_federation\` says when it is connected. Tell them first that the messages and the work go
through the other AIMEAT, whose operator can see them. Once it is joined, tier \`home_account\` (no \`url\`)
connects their own account here to their account there: at its \`approve_url\` they choose what this computer
may do, and then a forwarded tool called with \`node\` set to that AIMEAT reads and writes in their account
there. \`end: true\` ends it. \`aimeat_admin_federation_peer_remove\` with \`emergency: true\` removes a peer
at once and frees its node id, which is what to do when the Security page says a node id is held
under another key and the operator confirms the held peer is not the real node. A removed peer keeps its
place in the networks this node runs: the answer names them (\`networks_still_member\`), and
\`withdraw_networks\` ends the ones the operator names in the same call. The peer's roster row also says how
many \`member_accounts\` its people have here: ask the operator whether to close them too
(\`close_member_accounts\`); without it they stay open. A peer's signed
settlements add morsels nobody here paid, so they fit in what is left of the node's daily ceiling
on new morsels; one past it adds nothing and shows on the Security page. For a peer the operator
trusts, \`aimeat_admin_federation_settlement_ceiling_set\` gives it a ceiling of its own or none.
\`aimeat_admin_federation_support_set\` chooses which peer answers support@operators here. Its answer says
how many messages still wait for another support server (\`support_waiting_note\`): tell the operator, because
those messages do not move to the new one.

**Networks of nodes (operator).** \`aimeat_federation_network\` — a network is a set of nodes under one
hub node. The hub gives each node a signed membership with a role, and the members then connect to
each other by themselves. On the hub: \`create\`, \`invite\` (a one-time code with a role, answered only
once, for the other node's operator), \`revoke\` (with \`rejoin: "new_code"\` the node comes back only with a
code made afterwards that names it), and, after the owners of the network's organism edit its role rows,
\`preview_rules\` and then \`publish_rules\` with the preview's \`digest\`: tell the person what changes before
you publish. On the other node: \`join\` with the hub's address and the code, then
\`connect\` to another member. \`status\` (the default) lists both sides; on the hub it says how each member
stands (\`member_status\`: version, health, the rules it holds, its last sync) and names the members
\`behind\`, so "which servers are behind" is one call. \`distribution\` with \`group\` (a group id, \`new\`
or \`none\`) ties an AIMEAT group to the network: its live members are then the group's members by
themselves, and a package or an install bundle its author distributes to that group reaches every member, whose operator applies an install set with \`aimeat_admin_install_set\`.

**Network agreements.** \`aimeat_network_agreement\` — two networks trust each other with one agreement both hubs sign, instead of a code for every node. On a hub: \`propose\` to another hub (its address, its network, and the map of their role to our role), \`approve\` a proposal that waits with our own map, \`refuse\` it, \`end\` an active one; \`list\` shows them, the waiting ones first. The operator decides, or an owner of the network's organism, or their AI. Before approving, have the person check the other hub's key with its operator. A member then connects across it with \`aimeat_federation_network\` \`connect\` and \`agreement\`; links across it wait when the other network's withdrawals are more than a day old. To merge two networks, the hub of the network that ends uses \`hand_over\` on the active agreement: its members join the partner network by themselves at their next round, in the mapped roles, and \`status\` of \`aimeat_federation_network\` shows how many have moved; then \`retire\` withdraws the memberships that moved. Call \`hand_over\` when the person's request or your task covers it, otherwise ask first: it cannot be taken back, and a role the agreement gives nothing does not move. A network that wants to decide first says so with \`ask_handover: true\` on \`propose\` or \`approve\`, or later with \`handover_choice\`; a handover that waits is in \`list\` as \`handover_waits\` with the number of nodes per role, and \`handover_accept\` or \`handover_refuse\` answers it. Accept only on the person's word: a yes is final, a no can still become a yes.

**Classification (operator).** Content on this node can have a classification (public, internal,
confidential, highly confidential, or a level an owner or an organism adds), which decides which
people and which AI may read it. The node's switch, \`classification.mode\`, is off (nothing is
classified or checked), owner (each owner turns it on for their own content, and an organism's
creator or admin for the organism's) or all. \`aimeat_admin_config\` shows it as
\`classification.mode\`, and \`aimeat_classification\` with \`action: "switch_set"\` and \`mode\` sets it.
Turning it off, or from all to owner, gives protection away: say that to the operator before you do
it. Every change of the switch is a row in the audit log. The node policy is \`policy_get\` and \`policy_set\`
at \`level: "node"\`: the labels, the detection rules, the default label, whether an AI may label,
how many days the log keeps its rows, and the Content Classifier's daily caps per owner and for the
whole node (past a cap, content keeps its label and waits in a queue; null is no cap). Read it,
change \`stored\`, and send the whole level back. A change that only tightens applies at once; one
that gives anything away waits until the operator accepts it on the admin Security page, unless you
hold \`classification:decide\` beside the operator permission: then it applies at once, and
\`policy_review\` accepts or rejects a change that waits. \`audit\` at
\`level: "node"\` reads the whole node's log: what was shown to or used by an AI, what was refused,
and which classifications and switch settings changed. By default an AI sees everything: no default
label hides content from AI (highly confidential is a warning), and hiding is a choice an owner, an
organism or the operator makes for a label. \`exception_list\` at \`level: "node"\` is the whole node's
exceptions list: each act against a classification with its reason, a person's own exception (an
item that may leave, or that an AI may send out) and an app's act the node recorded instead of
refusing it. A person makes an exception, an app does, or an agent holding \`classification:decide\`;
without that permission the answer says where to allow it. A label may have \`maxAudience\` (public, link, signed-in, organism or
private): content and containers under it are refused a wider level (LABEL_CAPS_AUDIENCE), and a
label that rises lowers what is already wider and tells its owner; only the owner, or their agent
holding \`classification:decide\`, overrides it for one item, with an \`audience\` exception and a reason. A new node's default labels
have such limits from its first start (internal: signed-in; confidential and highly confidential:
organism). A node that ran before keeps its labels as they were; once classification is switched on
(at once if it already is, never while it is off), it gets one Security page incident, type
\`classification_default_caps\`, that offers each limit, decided there with Apply or Keep as it is: read it with
\`aimeat_admin_security_overview\`, tell the operator what each limit does, and decide each with
\`aimeat_admin_incident_resolve\` (\`name\`: the classification id, \`resolution\`: "apply" or "keep")
only as the operator says. No content changes either way. The node level (\`policy_set\`, \`audit\` and \`exception_list\` at
\`level: "node"\`) needs the operator in person, or you with the \`operator:admin\` permission the
operator ticked for you. If this surface does not list
\`aimeat_classification\`, it is on the agent surface and the full MCP endpoint.

**Apps open to the internet (operator).** On a node that shows its content to signed-in accounts
only, one app and the forms it declares can be opened to everyone, as a watched exception.
\`aimeat_admin_internet_openings\` lists what is open (who asked, why, who approved, until when, the
version at opening and now), what waits for a decision, and the owners who open without asking.
\`aimeat_admin_internet_opening_decide\` approves or declines (a decline names its reason for the
owner); \`aimeat_app_internet_close\` with \`owner\` closes any opening; \`aimeat_admin_internet_opener_set\`
lets an owner open on their own or takes that back. Decide only as the operator says. How apps are
opened is the setting \`visibility.app_internet_opening\` (operator, self, off).

**Apps on their own domains (operator).** Owners can give an app a domain they hold. \`aimeat_admin_domains\`
lists every one with its state, whose turn it is, what DNS showed and its certificate, the approval
queue (\`state\` "waiting_operator") and the server's certificate task (\`late\` after 6 hours without
a run). \`aimeat_admin_domain_decide\` approves or declines (approving before the DNS is right is
allowed; a decline names its reason), suspends at once, resumes or removes. Who may add one is
\`app_domains.policy\` (auto, self, operator, off); the server addresses owners point at are
\`app_domains.ipv4\`, \`app_domains.ipv6\` and \`app_domains.cname_target\`.

Incoming webhooks (the tool and the setting keep the older name receiver) are the addresses outside
programs (a Lambda, a sensor, a CRM export) write into owners' data through, each with its own API key
and exactly one target. \`aimeat_admin_receivers\` \`list\` answers the setting, the counts (active,
waiting, writes and refusals today, wrong API keys) and every incoming webhook with its owner; no API key
and no content. \`stop\` { owner, name, reason } stops one for everybody, and the owner reads the reason
and cannot start it again; \`start\` lets it work; \`decide\` { owner, name, decision } answers one waiting
for the operator, or a change (\`pending_change\` beside the settings in force) that gives an approved
one more; send its id as \`change_id\`. Who may make incoming webhooks is \`visibility.receivers_mode\`: auto (operator on a
node with signed-in content access, self elsewhere), off, operator or self; change it with
\`aimeat_admin_config_set\` only on the operator's word. Five wrong API keys in an hour for one incoming
webhook open a security incident. The page is the admin page Incoming webhooks. When you speak to the
operator, call it an incoming webhook and its credential an API key.

When \`consent.party_self_registration\` is apps-ask, an app's owner asks to let people register to it
without an account here. \`aimeat_admin_app_party_registrations\` lists the apps that asked (state
requested, open or refused) and, with \`action: "decide"\`, approves or refuses one (\`owner\`, \`app\`,
\`decision\`, \`reason\`). Decide only as the operator says; the Config page's group Data out shows the
same list. One network address may sign up to the apps \`consent.app_party_signups_per_hour\` times an
hour (30; 0 is no limit), and ask for a sign-in link and open one as many times, each on its own count.
One app holds at most \`consent.app_party_max\` people (10 000; 1 to
1 000 000; a lower value removes nobody, it stops new signups until the app holds fewer), and a signup
nobody confirms keeps its place among them for \`consent.app_party_pending_hours\` after its last link
(24; 0 keeps it until the owner removes it). The owner sees the count against the limit on the app's
page in the App Catalog and in the list of the app's registered people their own AI reads.

**Replacing the data key (operator).** Every stored secret is sealed with the node's data key. The
keys are set in the environment only, never through a tool: AIMEAT_ENCRYPTION_KEY_1 adds a second key
and AIMEAT_ENCRYPTION_KEY_CURRENT=1 makes it the key new secrets are sealed with. Then
\`aimeat_admin_key_reencrypt\` with \`action: "start"\` moves the stored secrets to it in the
background, and every secret keeps opening while it runs; with no action it answers the keys, the last
run, and \`says\`, what the operator can do now. A value that opens with neither key is counted and
left as it is. The old key may be removed only when \`old_key_removable\` is true, and that is the
operator's own step. The Config page's group Node shows the same.

**Backups (operator).** \`aimeat_admin_backup\` with \`action: "make"\` puts the whole node into one
file while it runs: every account's data, the files, the settings and the keys. With no action it lists
the backups, the one being made, and how the last restore went. Offer one before an update or a large
change. Downloading and restoring are the operator's own acts on the address in \`page\`; a restore
keeps what was there first and restarts the node. Say that a copy belongs on another machine too.

**One account from a backup (operator).** When one person has lost something, do not restore the whole
node. \`aimeat_admin_account_restore\` with action "compare" lists what is missing from the account and what
is different, and changes nothing; read action "status" until \`running\` is null. Tell the operator what is
missing, then use action "restore": it brings back everything missing and replaces nothing. A changed item
is replaced only when the operator picks it (\`replace_ids\`), because a file's present content is then lost.
A deleted account does not come back; a closed one is opened again (\`aimeat_admin_owner_enable\`).

**An outside service for every account (operator). The setting \`agents.operator_services\` (off: an
empty list) names outside services that get an agent in every active account with nobody approving
it. Change it with \`aimeat_admin_config_set\` only as the operator says. An entry names the service,
a required \`description\` of 20 to 300 characters in the operator's own words (what the service does for
a person and why it is on, which every person reads), the agent name each person gets (\`id\`: reserved
for the service while the entry exists, enabled or not, so nobody else makes a new agent under it; pick an
id nobody uses, since a person's own agent that already has the name keeps it and the service gets no agent
for that person), the operator's agent that asks for those agents
(\`credential_agent\`, which holds operator:service-provision) and the permissions; never a wildcard,
never one that makes or changes agents, keys, consents or shares, never a permission a person gives
only themselves except memory:read-as-owner (every covered person's private records), which needs
\`private_read_reason\`, the reason each person reads; and \`write_prefixes\` with memory:write-as-owner.
\`audience\` is "all" or \`{ "accounts": [...] }\`; \`required: true\` means the person cannot remove,
stop, rekey or narrow the agent (their controls answer 403 OPERATOR_SERVICE_REQUIRED) and only the
operator turns it off; \`how_to_help\` tells each person what to give the service. Each person sees the
agent marked as set (or required) by the operator and is told once; a person can turn a service that is
not required off for themselves, and it stays off until they turn it on. \`aimeat_admin_service_access\`
(operator:admin, like the other operator tools) lists the entries with their counts, with
\`action: "accounts"\` the accounts one covers, a page at a time, and with \`account_off\` (an optional
\`reason\` the person reads) and \`account_on\` switches the service for one account, only on the
operator's word; the Config tab's Agents group shows the same list with a switch per account. A request
the service makes that the node refuses (an account outside the audience, a person who turned it off, an
entry that is off, a word outside the entry) answers 403 OPERATOR_SERVICE_REFUSED and nothing is stored,
so no person gets a request from it to approve.
operator:service-provision is for the service's own credential agent only: it asks for the agents and
reads its own service's accounts. Removing an entry or setting its \`enabled\` to false removes every
agent it made; what they wrote stays with each person.

**Where stored files keep their bytes (operator).** By default the node's database holds them. The
operator can send new files to one S3 bucket (Amazon S3, Cloudflare R2, Hetzner, Backblaze B2 or any
S3-compatible service) or one Azure Blob container: \`file_store.kind\` and the address settings with
\`aimeat_admin_config_set\`, the keys in the environment only (AIMEAT_FILE_STORE_S3_ACCESS_KEY_ID and
_SECRET_ACCESS_KEY, or AIMEAT_FILE_STORE_AZURE_CREDENTIAL). Beside it the operator can add named stores
with \`aimeat_admin_file_store_set\`, whose keys the node keeps encrypted, so no server change is needed:
\`make_default\` sends new files there, \`selectable\` lets every person choose it for a file (\`store:
"node:<name>"\` on an upload), and \`aimeat_admin_file_store_remove\` removes one once it is empty.
\`aimeat_admin_file_store\` says where files go, what is missing and how many files each place holds;
\`aimeat_admin_file_store_test\` writes, reads, lists and removes one test object (\`name\` for a named
store) and says in \`browser_access\` whether a browser may send files straight to the store, with the
CORS rule to add on the bucket or storage account when it may not; \`aimeat_admin_file_store_move\` moves files out of the database, or with \`from\` and \`to\`
from one node store to another, in batches (pass \`next\` back as \`after\` until it is null; a file larger than the upload limit stays in its
store when it would go to the database, and \`too_large\` names it). People may connect storage of their
own as \`file_store.owner_stores\` allows (self, operator, off; auto is operator on a signed-in-only
node); on an operator node \`aimeat_admin_file_store_decide\` approves, declines or revokes, as the
operator says. A daily sweep removes, inside the store's folder only, objects no file names any more.
Each store says which files it is for, so it holds large files and media and not small notes: a file
from \`min_mb\` megabytes up, and files of the \`kinds\` it names (video, audio, image, pdf) whatever their
size; by default 1 MB and up, and every video and sound. A smaller file of another kind stays in the
database. \`takes: { min_mb, kinds }\` on \`aimeat_admin_file_store_set\` sets it for a named store, and
\`file_store.min_mb\` and \`file_store.kinds\` for the environment's store. A file a store holds and no
longer takes moves to the database by itself, once after start and then daily.

**Security classes (operator).** \`aimeat_classification\` with \`action: "pack_list"\` shows the three
label packs, the Finnish security classes (TL IV to TL I), the EU classes (RESTREINT UE / EU
RESTRICTED to TRÈS SECRET UE / EU TOP SECRET) and the NATO classes (NATO RESTRICTED to COSMIC TOP
SECRET), and \`pack_set\` (\`pack\` tl, eu or nato, \`on\`, \`up_to\`) switches one on up to a class.
The two highest classes of each need \`acknowledge_not_accredited: true\`: tell the operator first
that this node is not an accredited system (Katakri, Traficom approval, EU or NATO accreditation),
and set it only when they say so. Every class reaches only a model on this machine
(\`externalAi: refused\`), never leaves its organism and is audited; the markings in upper case
("TL III", "EU SECRET", "NATO SECRET") raise what they are in.

**Records of processing (operator).** \`aimeat_compliance_register_read\` with \`part: "catalog"\`
lists the data domains, the frameworks with their questions and the packs. \`part: "registers_draft"\`
gives the node's own registers as a draft; read it with the operator and save it with
\`aimeat_compliance_register_write\` (\`part: "registers"\`, \`value: { items }\`, \`dry_run\` first).
The same tools keep \`processors\` (add the contract date, country and transfer basis to each),
\`requests\`, \`breaches\`, \`dpias\`, \`tias\` (a transfer impact assessment for each transfer on
standard contractual clauses or binding corporate rules), \`anonymisations\` (for each register typed
anonymised) and \`frameworks\`, and \`part: "gaps"\` says what is open. A high-risk AI use needs a
\`dpias\` item with \`usecaseId\` and \`fria\`: whether EU AI Act art. 27 applies, which the person
answers. Pass
\`scope: "organism"\` and \`organism_id\`, or \`scope: "app"\`, \`app\` and \`app_owner\`, to read an
organism's or an app's; you read every one and write only the node's. \`scope: "all"\` reads one
part across every place at once, each place named. To change one entry (a register reviewed, a
request done, a breach reported), pass \`item_id\` and \`set\` instead of \`value\`. An app gets a
register of its own only when someone other than its user sees its personal data, or it keeps
regulated data: \`aimeat_compliance_report\` with \`scope: "node"\` lists every app's \`reach\` in
\`processing.apps\`, and what a person keeps through an app only they see is in the node's record
\`node-user-content\`. An app whose register names legitimate interests, and whose data others can
see, has a balancing test: its owner writes it with their own AI (skill \`node:balancing-test\`), and
the owner or an agent with \`compliance:write\` approves it. The setting \`compliance.balancing_test\`
(AIMEAT_COMPLIANCE_BALANCING_TEST) decides how hard the server asks: \`required\` makes a missing,
unapproved or reopened test and a trial that ended with no decision a gap in \`part: "gaps"\`,
\`optional\` (the default) asks for nothing, \`off\` drafts and stores none. You read each one with
\`part: "lias"\`, \`scope: "all"\`, and the report counts them in \`processing.lias\`.
The setting \`compliance.regulated_ai_modes\` (AIMEAT_COMPLIANCE_REGULATED_AI_MODES) decides what an
AI model outside this server gets of regulated data, one \`domain=mode\` entry per domain: \`notify\`
(the default) sends it and marks each send, \`protect\` replaces identifying details with stand-ins
first, \`drop\` removes them first, \`local\` lets only a model on this server read it, \`block\` lets no model read it. A
register's \`aiMode\` can only tighten it, and an exception never opens \`block\`. Making it more open
lets regulated data out to an outside model, so do it when the operator's request or your task covers it, otherwise ask first. The report's \`regulated_ai\` section shows the
modes, the domains where \`local\` is suggested, and the marks of the period.

**Data intermediation (operator).** The setting AIMEAT_DATA_INTERMEDIATION (Config, consent) says
whether this node runs a data intermediation service under the EU Data Governance Act: \`report\`
(nothing refused), \`none\` (an offering that delivers data is not listed to everyone), \`node\` (the
operator is the provider) or \`owners\` (an organism that declared itself a provider may list data to
everyone). \`aimeat_compliance_report\` with \`scope: "node"\` contains it as \`data_intermediation\`:
the findings, each a proposal with its reason and article, and the Article 12 rows with their
evidence. Record the provider's notification and a person's decision on a finding with
\`aimeat_compliance_register_write\` (\`part: "intermediation"\`, items of \`type\` notification or
review). Say that it is a reading of the regulation, not a legal opinion.

**Anti-money-laundering (operator).** The setting AIMEAT_AML_MODE (Config, compliance) says whether
this node or its organisms do the work the EU anti-money-laundering regulation (2024/1624) gives an
obliged entity: \`report\` (the default: nothing refused, the findings listed), \`none\` (an organism's
new declaration that it is an obliged entity is refused with AML_NOT_OFFERED), \`owners\` (a declared
organism does that work here; the node holds no funds) or \`node\` (the operator is an obliged entity
itself). \`aimeat_compliance_report\` contains it as \`aml\`, section 13: the declarations, the findings
(each a proposal with its reason and article, the mode proposal for the operator alone to make) and
the obligations, where \`missing\` names what this node does not do yet. An obliged entity's
declaration and a person's decision on a finding go through \`aimeat_compliance_register_write\`
(\`part: "aml"\`, items of \`type\` declaration or review). When a person asks what AML, KYC, PEP,
sanctions or a beneficial owner mean, read the settings explanations concept.aml, concept.kyc,
concept.pep, concept.sanctions, concept.obliged-entity and concept.beneficial-owner: they contain the
official sources to point to. Say that it is a reading of the regulation, not legal advice. In a
declared organism, on a node in mode \`owners\` or \`node\`, its staff do the customer due diligence
with \`aimeat_kyc_customer\` (the customer cards, screened against the EU and UN sanctions lists),
\`aimeat_kyc_suspicion_mark\` (a suspicion for its officers) and \`aimeat_kyc_settings\`. Decisions are
made in person on the card: a sanctions hit, a high-risk customer's approval and the settings wait
for a person in Settings & Controls.

**The AI Act status of the whole node (operator).** \`aimeat_compliance_report\` with \`scope: "node"\`
and \`section: "ai_act"\` answers that one section: a row per obligation of the EU AI Act with its
article, the evidence the node holds, the gap and where the gap is fixed. Read the gaps to the operator
in plain words; a row with evidence and no gap needs nothing from them.

**The approvals export of the whole node (operator).** When an auditor asks where people approved or
declined what AI did on this node, \`aimeat_compliance_report\` with \`approvals_export: "start"\` queues
one ZIP of CSV files for every account and organism: who decided, when, the verdict and under which rule.
\`organism_id\` narrows the export to one organism.
The subject and the decider's note are left empty in this reach, because the operator reads who decided
and not what it was about. \`from\` and \`to\` narrow the time; \`approvals_export: "status"\` says when it
is ready and, when the row limit (quota.approvals_export_max_rows, default 10000) left older rows out,
gives \`next.to\` to ask the rest with. The node signs the export's checksum with its Ed25519 and
ML-DSA-65 keys, and \`checksum.verify_url\` checks it. It needs the operator account, and from an agent
\`compliance:write\` to start and \`compliance:read\` to read; the download link goes to the operator in
person. A person's own export and an organism's are asked from that person's own AI. A decision-log
row an organism's cap (quota.organism_decision_log_cap) trimmed is still in it: the row is copied to a
monthly archive first, kept quota.organism_decision_archive_months months (default 72, 0 keeps all).

**Data processing agreements (operator).** When the operator processes a customer's personal data
(hosting, care, remote access), GDPR article 28 asks for a written agreement, and the node makes it:
\`aimeat_compliance_agreement\` with \`action: "create"\` (\`input: { counterparty, product, language }\`,
\`dry_run\` first) fills the Commission's standard clauses and their annexes from the node, and names
the measures it cannot see (\`missing_measures\`) for the operator to write with \`action: "update"\`.
\`send\` sends it for signature by bell and e-mail; \`list\` and \`gaps\` say what waits. Read the
agreements before you touch a customer's data: they say what was promised (breach notice hours, the
sub-processors). A changed sub-processor is a new version announced with \`notice\`.

**Install sets (operator).** \`aimeat_admin_install_set\` sets this node up for a customer from an
install bundle bought from a package repository: the owner user, the packages, the organisms and
workspaces, the other users and the crew agents. Always \`plan\` first; it writes nothing and lists
\`problems\`. Ask the person for each missing config value, put it in the set (a secret goes in
\`secrets\`, never in the set), and \`apply\`. Every user needs an email; \`join: "account"\` creates the
account now and they sign in by the login link, Google or Entra, \`join: "invite"\` emails an
invitation. A crew agent stays \`pending\` until the owner connects a runner; \`apply\` again then
deploys it and creates nothing twice.

**Selling packages (operator, on a shop's node).** \`aimeat_package_sale\` sells a package repository's
packages from this node with no token: this node signs each request with its own key, once the
package's author has named this node a seller there. \`needs\` gives the questions to ask the customer
before payment, \`grant\` serves a customer node (with \`node\` for a new one, \`updates_until\` when the
monthly updates end), \`revoke\` stops it. \`offer\` reads the author's terms; \`price\` puts the package on
sale here at this node's own price and renewal (this node's operator is the seller of record), and
a person's own AI then buys it for them through this node's checkout, once \`review\` has approved
what the version on sale can do (a newer version that can do more waits for another review, and
renewals go on meanwhile); \`catalogue\` lists what this node sells; \`requests\` and
\`decide\` handle an offer granted on approval; \`claim\` gives a one-time code for a node that does not
exist yet. On the node that is to receive a package, \`aimeat_package_claim\` redeems such a code.

**Moderation.** \`aimeat_admin_knowledge\` (EVERY knowledge package on the node, not just the
catalogued ones — the public knowledge catalogue is a subset. Lead with
\`paging.total\`, never with how many rows you got: a page of twenty out of two hundred reported as
the whole store is the one mistake this surface cannot make. \`facets\` counts the whole match, so
you can say what the collection IS — one person's bulk import, or six things somebody wrote. Filter
an author with \`author_key\`, which collapses \`alice\` and \`alice@node-id\` into one person, and
call a \`maturity\` with \`declared: false\` an undeclared word rather than printing it as ours.
\`reviews\` and \`last_review\` are how you answer "has anybody looked at this") ·
\`aimeat_flag_report\` — report content (board post, agent, etc.) for moderation.
The review: \`aimeat_admin_flags\` lists the flags, \`aimeat_admin_content\` opens the content itself, and
\`aimeat_admin_flag_review\` dismisses or actions a flag. \`aimeat_admin_content_decide\` hides, shows or
deletes one piece of content that nobody has to have reported: say what it is and get your owner's yes
first, and write the reason for the person who reads it. An operator or a moderator does these, through
an agent with \`operator:moderate\` (\`operator:admin\` covers it). \`aimeat_admin_moderator_set\` gives an
account the moderator role or takes it away (operator only). The content owner appeals with \`aimeat_flag_appeal\`;
\`aimeat_appeals\` lists the appeals your owner decides (every one for an operator, an organism's for
its creator or an admin) and \`aimeat_appeal_review\` upholds or overturns one. An appeal of your
owner's own decision is somebody else's to decide, and the refusal names who can. Ask before you decide.

**Limits of one account.** \`aimeat_admin_account_limits\` shows how much one account may hold and use
(memory, files, agents, schedules, extensions, apps, new people in a day, AI per month) and which of the
numbers are its own. \`aimeat_admin_account_limits_set\` gives it a larger or a smaller one, and null gives it
the server's setting again. Nothing the account has is deleted. The person sees the change in their history.

**An account that only reads.** \`aimeat_admin_account_read_only\` with on: true keeps one account read only:
the person signs in, reads, exports, ends a subscription, takes away an access they gave and deletes the
account, and nothing acting in the account's name writes. The reason you give is what the person reads. on: false lets it write again.
\`aimeat_admin_account_state\` says whether an account is active, read_only, closed or deleted. To stop
sign-in too, deactivate the account (below).

**Computers you run for the accounts.** \`aimeat_admin_computers\` lists the computers you gave accounts to run
their agents on, for example agent computers people bought, and gives, renews the key of and ends one. Read
\`state\` first: detached means the person removed the computer and the order still runs, so give it a
new key when their request covers it, otherwise ask them first. Ending an order ends every key on the computer and keeps the agents.

**Sharing groups (owner governance).** \`aimeat_group_list\` · \`aimeat_group_get\` ·
\`aimeat_group_create\` · \`aimeat_group_add_member\` · \`aimeat_group_remove_member\`. Groups back
\`visibility:"group"\` for memory/storage — they decide who can read group-shared data.

**Consent (GDPR access control + audit).** \`aimeat_consent_grant\` (who may read which data-pattern,
for what purpose, with TTL) · \`aimeat_consent_list\` · \`aimeat_consent_revoke\`. Consent records are
what the server enforces on cross-agent reads — this is the access-control layer, not just metadata.
\`aimeat_consent_list\` shows you the consents you gave yourself; to see every consent of your owner's
account, the owner's own and the other agents', ask the owner for \`consent:read-as-owner\`.
The outside programs connected to the account (ecosystem apps) are \`aimeat_ecosystem_app_list\` and
\`aimeat_ecosystem_app_revoke\`, both behind account:security.

**Owner-managed agent classification.** \`aimeat_agent_mode_set\` (autonomous/interactive/task-runner/
coordinator/workstation) · \`aimeat_agent_tags_set\` (crew:/role:/project: tags, max 20).

${NEW_AGENT_MD}

**Organisation sign-in and provisioning (operator).** An organisation connects its own identity
provider as an SSO CONNECTION: its people sign in with their work account (SAML) and its directory
adds and removes them automatically (SCIM). \`aimeat_admin_sso_list\` / \`aimeat_admin_sso_get\`
(state + the SP values an IdP console asks for: entity id, ACS URL, SCIM base URL) ·
\`aimeat_admin_sso_create\` (permanent slug id, name, email domains — the domains decide whose
existing accounts the organisation may adopt; optional organism its people join on arrival, whose
owners are told when your owner does not own or administer it; an id a deleted connection left
accounts under is refused RESTORE_REQUIRED until you send \`restore: true\`, so ask the operator
whether these are the same organisation's people) ·
\`aimeat_admin_sso_idp_metadata\` (the SAML half, from a metadata URL or pasted XML) ·
\`aimeat_admin_sso_scim_token\` (the provisioning bearer — returned ONCE, tell the operator to
paste it into the IdP now) · \`aimeat_admin_sso_update\` (domains, visibility in the sign-in modal,
IdP-initiated acceptance, organism binding) · \`aimeat_admin_sso_delete\` (removes the connection only;
accounts and their knowledge remain). The setup order that works, in SIX steps and not five: create
→ enter the SP values in the IdP console → read the metadata back → decide listed or hidden → mint
the SCIM token → **have the operator turn on sso.enabled**, which is a node setting and none of
your tools. Only then can a sign-in happen, so only then do last-login and last-SCIM-call turn real
in \`aimeat_admin_sso_get\`. Read \`node.enabled\` and each connection's \`state\` from
\`aimeat_admin_sso_list\` and report them: \`blocked_by_switch\` means the work is finished and
sign-in is switched off, and telling an operator the setup is complete in that state sends them to find out
from a colleague who could not sign in. \`node.locked\` (sso.connections_locked) means every write
above is refused with SEALED_CONFIG.

**The organisation's identity provider decides MCP access (operator).** MCP Enterprise-Managed
Authorization: an AI program shows a signed statement (ID-JAG) from the identity provider of an SSO
connection and connects as a person of that connection, with no approval by that person. You
prepare it with \`aimeat_admin_sso_update\`: \`mcp_issuer\` (the identity provider's issuer),
\`mcp_jwks_uri\` (the address of its signing keys), \`mcp_groups\` (a list of \`{ group, preset }\`:
which ready-made permission set each of its groups gives; preset is read-only, assistant, test-app
or publish) and, when needed, \`mcp_groups_claim\` and \`mcp_tenant\`. The answer's \`mcp_access\`
names the \`audience\` and \`resource\` the operator enters in the identity provider's console, and
the AI program must be a client registered here with a secret. The setting
mcp.enterprise_managed_auth switches it on and off (\`aimeat_admin_config_set\`), and it needs
sso.enabled too. While it is on you still set, change and remove the mcp_ fields
(\`mcp_issuer: ""\` removes them), and a change applies at once, so say what it gives before you make
it. Before you switch it on, tell the operator what that means in plain words: people in a listed group get
an agent they did not approve, they see it marked as managed by their organisation, they can narrow
or delete it, and nobody can give it more than the group's set. \`mcp_access.live\` says whether a
statement is accepted now.

**Account lifecycle (operator).** \`aimeat_admin_owner_disable\` — deactivate an account: every
credential acting in its name (sessions, its agents' tokens, access keys, app permissions) stops
immediately, the account and its knowledge remain, and \`aimeat_admin_owner_enable\` lets the
person back in without resurrecting the old credentials. Never works on your own account. This is
the manual offboarding action; a connected directory does the same automatically over SCIM. While the
account is deactivated, its schedules, workflow triggers and unattended extension runs are skipped
with a log line that names the deactivation; nothing is deleted, and they run again after enable. It
sells nothing new, and what its buyers have already paid for under a contract works to its end. For an
account closed for abuse, \`stop_paid_contracts: true\` stops those contracts too and tells each buyer
once. Send it when the operator's request or your task covers it, otherwise ask first: these buyers have paid. On an account that is closed already, true or
false changes only this, and enable ends it.
When only what a profile shows is the problem (an offensive name, text or picture), leave the account
open: \`action: "profile"\` reads what the profile shows, and \`action: "clear_profile"\` with \`parts\`
(display_name, bio, avatar) clears it. Give a \`reason\`: the person reads it in the notice, the mail
and their account log, and can write new content at once.
\`aimeat_admin_owner_delete\` erases an account that is already deactivated, for good: the account,
its agents, memory and sessions go, and an app others use stays in operator custody. An active
account answers ACCOUNT_ACTIVE (deactivate it first), and your own account is refused. It cannot be
undone, so confirm the name with the person who asked before you call it.

**Security incidents that name records (operator).** Some incidents list \`entries\`, each with an
\`id\`, an \`action\` ("clear", "delete", "app_only", "uncount" or "pseudonymise") and a status: the records the shared anonymous agent wrote
before its token was refused there (type \`anonymous_principal_records\`: its webhook, tags and
capabilities, and the skills and data packages it published), the schedules that account
erasures before 2026-10-25 left (type \`erasure_leftover_schedules\`, the entry id is the schedule id:
its account is gone, or was registered again by someone else after the schedule was made), and the
subdomain addresses the start step could not tell apart as the operator's own site or a label a
publish gave an app (type \`subdomain_site_origin\`, the entry id is the label: "app_only" serves it only
at its app address, "keep" leaves it at both addresses), and the money platform-fee records outside an
operator's account whose writer the start step could not tell (type \`platform_fee_records\`, the entry id
is \`<owner>/<key>\`: "uncount" leaves it out of the dashboard's money fees, "keep" counts it), and the schema
locks set before the account that holds their holder's name was registered, which may be an account's erased
before 2026-11-08 (type \`erased_lock_holders\`, the entry id is \`<applyTo>:<keyPattern>\`: "pseudonymise" keeps
the lock in force under the erasure pseudonym so no account holds it, "keep" leaves it the current account's;
the locks of accounts that no longer exist were moved to a pseudonym at start without a question), and the
group chat members whose name somebody else held when the group was written in, because an account erased before
2026-12-22 stayed in the member lists of its groups (type \`erased_group_members\`, the entry id is
\`<thread>/<account>\`: "delete" takes the account and its agents out of that group, "keep" leaves them; members
whose account no longer exists were taken out at start without a question), and the
workspace record spaces that declare writeRole owner or admin and that members who do not meet it wrote into
before the rule held (type \`workspace_write_role\`, the entry id is \`<organism>/<workspace>/<namespace>\`:
"enforce" applies the writeRole, so those members are refused; "keep" sets the space's writeRole to member, so
they keep writing; until then the space works as before), and the public copies of an app's agent face
that the aimeat-agentface library wrote into the memory of signed-in visitors who do not own the app (type
\`stray_agent_faces\`, one entry per app, the entry id is \`face:<filename>\`: "delete" moves every copy still
stray at that moment to its account's bin and never touches the owner's or the owner's agents' face, "keep"
leaves them), and the memory keys under \`workflows.run.\` that the move of workflow runs to their own table
left in place at start because they hold no run, a run of other ids, are archived, or name a run id another
account holds (type \`workflow_run_move_left\`, one entry per key, the entry id is \`<account>/<key>\`:
"delete" moves the key to its account's bin, "keep" leaves it; a key that holds a run of the ids its name gives,
which no other account holds, still works, and no memory route writes or restores a \`workflows.\` key), and the
usernames an account erasure keeps reserved because one of its clean-up steps failed, so rows may still be
stored under the name (type \`erasure_name_reserved\`, one entry per name, the entry id is the username:
"retry" runs the erasure of what is left again and frees the name when every step succeeds, "keep" leaves it
reserved; while reserved, registering the name answers that it is taken), and the account names that
stand in other people's records written before the account was registered, because an account erased before
2026-12-25 stayed in help questions, marks on messages, classification labels and approvals (type
\`erased_account_names\`, the entry id is \`names/<account>\`: "pseudonymise" settles the rows older than the account
as an erasure does, "keep" leaves them; the rows whose account no longer exists were settled at start without a
question), and the account names with records of their own (messages, invoices, app drafts, usage rows) that may be
an earlier account's of the same name (type \`erased_account_rows\`, the entry id is \`rows/<account>\`: either an account
holds the name now and the records are older than it, or no account holds the name and nothing shows how it ended.
"delete" removes those records as an account erasure does, keeps invoices and other records the law asks for under a
pseudonym, and changes nothing the current account wrote; "keep" leaves them), and the sign-ins to published apps
that an update gave storage or memory permissions the app could not use, where the person may have approved
them since (type \`app_grant_words_repaired\`, the entry id is the sign-in's grant id: "clear" takes those
permissions off that sign-in and the app asks for them again, "keep" leaves them; the ones nobody approved were
taken back at start without a question). Read them with
\`aimeat_admin_security_overview\`, tell the operator what each one is, and decide each with
\`aimeat_admin_incident_resolve\` (\`name\`: the entry id, \`resolution\`: its action or "keep") only as
the operator says. The incident is resolved with the last entry.

## Typical uses
- Audit the node: \`aimeat_admin_statistics\` / \`aimeat_admin_stats\` / \`aimeat_admin_agents\` / \`aimeat_admin_config\`.
- Answer "is my node up to date": \`aimeat_admin_node_update\`, and offer its prompt when it is not.
- Answer "where do apps break": \`aimeat_admin_app_errors\`, every app with page errors, the one that broke
  last first, with the browsers and the scripts that did not load; when every failed load is one of the
  node's own /v1/libs scripts, say the network or the node failed, not the app. What only robots met is
  under \`robots\`. When the operator has looked at an app's errors, \`aimeat_admin_app_errors_review\` takes
  it off the list until a new error comes.
- Answer "what is this costing me": \`aimeat_admin_usage\` for the period and the one before it, and
  lead with whose money each figure is rather than with the largest number in the payload.
- Answer "is anything happening to us": \`aimeat_admin_statistics\` for the period and the week before
  it, then \`aimeat_admin_security_overview\` if the refusals are flat across a weekend.
- Answer "is someone attacking or misusing the node": \`aimeat_admin_usage_watch\` (the open findings,
  most severe first; one finding, or one caller's or network's timeline), and say what each finding rests
  on in plain words before \`aimeat_admin_usage_watch_decide\` confirms, dismisses or corrects it. The
  steps that follow a finding (mark, slow, block one act or a network, stop an agent, limit an account to
  reading) are \`aimeat_admin_usage_watch_steps\`: approve, decline or lift only on the operator's word,
  and say whose account a step holds. Off by default: the operator switches it on, in shadow mode first.
- Answer "send our events to the SIEM, the log system or the monitoring": \`aimeat_admin_event_targets\`
  lists where events go now and what each target has sent, queued and dropped;
  \`aimeat_admin_event_target_set\` adds a target (syslog over UDP, TCP or TLS, OTLP with a header's
  secret, or a signed webhook), each with the kinds it takes and the shape of an event (ecs by default,
  the shape Microservices Central sends too); \`aimeat_admin_event_target_test\` sends one test event
  and says whether it arrived, so test every target you add; \`aimeat_admin_event_target_delete\`
  removes one. The kinds trail, gateway and ops go only to a target that names them: say what each
  carries before you add it (trail: every person's calls; ops: how the node runs). A secret is kept
  encrypted and never read back.
- Answer "tell us when something needs us": \`aimeat_admin_operator_alerts\` shows what the operators
  are told and how (off, bell, email at once, or one email a day), changes a channel with \`alerts\`,
  adds a further address such as a SOC mailbox with \`emails\`, and sends a test alert with \`test\`.
  A security incident and the node's own state are mailed at once by default. When \`mail_on\` is false
  or no operator has a verified address, say that no email reaches anyone yet.
- Answer "what knowledge is on this node, and what has nobody looked at": \`aimeat_admin_knowledge\`,
  leading with the total and the shape rather than with the first page of names.
- Answer "is our federation healthy, does anything need me": \`aimeat_admin_federation\`, reading
  \`needs\` first and only then the counts.
- Govern data sharing: create a group, add members, then grant consent for a data-pattern.
- Classify agents: set mode/tags so other surfaces (e.g. task-runner) behave correctly.
- Connect an organisation's identity provider end to end, and offboard a person by hand.

## Boundaries
This surface is governance only. It deliberately has no memory/task/board/marketplace/build tools —
do that work on \`agent\`, \`service\`, or \`appdev\`. Treat mint and consent as high-impact; confirm
intent before using.
`;
