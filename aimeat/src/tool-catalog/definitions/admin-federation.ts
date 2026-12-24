/**
 * @file src/tool-catalog/definitions/admin-federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's tools of the Federation page: its one read, a peer's relay-claim setting and
 *   daily settlement ceiling, the removal of a peer, and joining another AIMEAT.
 * @structure adminFederationTools
 * @usage import { adminFederationTools } from './definitions/admin-federation.js';
 * @version-history
 *   v1.3.0 — 2026-12-24 — aimeat_admin_federation names `erased_names` (Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-24 — Carries what the security review of 2026-12-23 changed in discovery-work-boards.ts
 *     (withdraw_networks, close_member_accounts, member_accounts, work_settlements).
 *   v1.1.0 — 2026-12-24 — aimeat_admin_federation_join: tier home and name, tier home_account and end.
 *   v1.0.0 — 2026-12-24 — Extracted from discovery-work-boards.ts, whose history holds what came before.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { flexibleBoolean } from '../input-schemas.js';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';

export const adminFederationTools = [
    {
        name: 'aimeat_admin_federation',
        description: 'Operator-only. The Federation page in one read: where this node stands with the other AIMEAT nodes it talks to, and what is waiting on a person. `standing` is one word — alone, waiting, degraded or linked — and `needs` is the list behind it, in the order to act: a stranger asking to join, a peer APPROVED AND NEVER SWITCHED ON, a peer with no verification key, a peer being removed. Lead with `needs`: approving a peering request does not connect anything, it creates the peer at status `approved` and nothing is exchanged until somebody presses Activate, and that half-finished state is what this read exists to show. `signin` is two decisions and both must say yes — the node-wide policy and a switch on each peer — so `signin.reaches` is how many peers a person could ACTUALLY sign in from, and `reaches_nobody` true means the policy is set to something other than off and admits nobody, which looks configured and is not. `offer` is what this node gives the federation: an action, agent, board or service counts only when somebody ticked Federate on it, so `gives_nothing` true means this node reads the federation and puts nothing back — say that plainly, it is a decision people make by accident. `book` is the signed directory of every node in the federation, not only the direct peers; `book.age_days` says whether it is worth mirroring again, and each row has `is_this_node` and `keeps_book`. `versions_behind` is measured against `newest_version`, which spans the peers, the book AND this node, so a row can be behind the operator\'s own build. `relay_claims` answers "which peers are not ready for signed relay claims": this node\'s setting, the two versions (the default becomes required in `default_becomes_required_in`, optional is removed in `optional_removed_in`), `not_ready` (relays naming the peer arrive without a claim and none ever came with one), `ready`, `unseen`, and the peers kept on their own setting; each roster row has the same as `relay_claim`, with when the peer last relayed with and without a claim. A relay without a claim is named by its sender, so `not_ready` is a sign, not proof: the answer marks it with `not_ready_note`, and each row\'s `last_unclaimed_note` says "name not verified" (`last_unclaimed_name_verified` false) while a relay with a signed claim shows `last_claimed_name_verified` true. Say "name not verified" when you name such a peer. Each roster row has `origin`, how the peer arrived: `recorded` (a package grant, a package seller, a sale or an install set added it without an operator, with who asked), `inferred` (an older packages-only peer, with the records that name it), or `operator_or_federation`, and `member_accounts`, how many open accounts here belong to people whose home is that peer. `pending_registrations` are package grants waiting for their node to answer. `work_settlements` is the daily settlement of work with other servers: `settlements` (each with the other server, the items, `net_morsels` from this node\'s view, positive when the other server owes this one, and at a period\'s end `money`, the statement to invoice on), the proposals `waiting` for an answer, and the `mismatches`, days the two servers\' books differed: `tracking_codes` names the work that differed (it waits, the rest of that day is settled) and, where this node refused the statement, its own paid uses the statement does not have (`unstated`: how many of them are in no statement now), and `money` true means the money statement did, so that period has no statement until the operators of both servers correct it. One with `reason` is money in no statement, shown once (`late_rows`: learned after settlement `id` stated the period; `not_stated`: no settlement has stated its period; the row goes when one does), for the two operators to agree on. `erased_names.unanswered` lists the servers that have not confirmed that the name of a person erased here is out of finished work there: `waiting` items this node still asks about until `ends_at`, `given_up` items after seven days, with the `tracking_codes` to give to that server\'s operator; an empty list needs nothing. To remove a peer, or free a node id taken under a wrong key, the operator uses DELETE /v1/federation/peers/{nodeId}?emergency=true (the Federation page). The same data as GET /v1/admin/federation/overview. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Federation', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: The Federation page in one read: the peers, what waits on a person, and the book's age.
        // And three writes beside it: a peer kept on its own relay-claim setting, a peer's daily
        // settlement ceiling, and a peer removed.
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_admin_federation_relay_claim_set',
        description: 'Operator-only. Keep one peer on its own answer to whether a relayed request naming it must carry a signed relay claim, or return it to this node\'s setting. "required" refuses an unclaimed relay naming that peer even while the node is on optional; "optional" lets one through even after the node\'s default becomes required in 3.20.0, which is a migration position for a peer that has not updated and goes away in 4.0.0; "node" follows the node again. Keeping a peer on optional admits any unclaimed relay that NAMES it, because the name is the sender\'s own word, so say that when you set it and switch it back once the peer is in `relay_claims.ready`. A peer that has ever sent a valid claim is refused without one whatever this says. Read aimeat_admin_federation first: its `relay_claims.not_ready` names the peers that need this. Returns NOT_FOUND for a node that is not a peer, INVALID_INPUT for any other word, and an operator-role error for non-operators. The same as PUT /v1/federation/peers/:nodeId/relay-claim.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Setting the same word twice leaves the same peer; the previous word was a setting, not data.
        annotations: { title: 'Admin: Keep a Peer on Its Own Relay-Claim Setting', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            node_id: { type: 'string', required: true, description: 'The peer, by its node id as aimeat_admin_federation lists it.' },
            relay_claim: { type: 'string', required: true, enum: ['optional', 'required', 'node'], description: '"optional" or "required" for this peer alone, or "node" to follow this node\'s setting again.' },
        },
    },
    {
        name: 'aimeat_admin_federation_settlement_ceiling_set',
        description: 'Operator-only. How many morsels one peer\'s signed settlements may add to this node in a UTC day. A settlement adds morsels no balance here paid, so by default ("node") a peer\'s settlement fits in what is left today of this node\'s daily ceiling on morsels added from nothing (AIMEAT_MAX_OPERATOR_MINT_PER_DAY, which mints and pacing-pack sales also count against). A whole number gives this peer a ceiling of its own, counted over its settlements alone; "none" takes the limit away for a peer the operator trusts. A settlement past the ceiling is refused with 429, nothing is credited, and the refusal is on the Security page with a notice to the operators; the sending node may send it again after the ceiling is raised. Say to the operator which peer and what number before you call this. To stop a peer settling at all, set allow_settlement off on PUT /v1/federation/peers/:nodeId instead. Returns the setting, the ceiling that applies and what the peer credited today; NOT_FOUND for a node that is not a peer, INVALID_INPUT for any other value, and an operator-role error for non-operators. The same as PUT /v1/federation/peers/:nodeId/settlement-ceiling.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Setting the same value twice leaves the same peer; the previous value was a setting, not data.
        annotations: { title: 'Admin: Set a Peer\'s Daily Settlement Ceiling', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            node_id: { type: 'string', required: true, description: 'The peer, by its node id as aimeat_admin_federation lists it.' },
            settlement_ceiling: { type: 'string', required: true, description: 'A whole number of morsels a day (at least 1), "none" for no limit, or "node" to follow this node\'s daily ceiling again.', zod: z.string().max(INPUT_LIMITS.id).regex(/^(\d{1,13}|none|node)$/) },
        },
    },
    {
        name: 'aimeat_admin_federation_peer_remove',
        description: 'Operator-only. Remove a federation peer, or free a node id somebody else holds. With emergency true the peer goes at once, with the record of how it arrived, its in-flight work is cancelled and its escrow returned, and the node id is free for the real node to peer again; without it the peer enters its de-peering grace: new requests between the two are refused from now on, open work is finished, delivered and settled as agreed, and the peer is purged when the grace ends. A node id that is only a package registration still waiting for its node is deleted as that (`pending_deleted`). Read aimeat_admin_federation first: each roster row says how the peer arrived (`origin`), and the Security page names a node id held under another key. Say to the operator which peer you are removing and why before you call this. A removal does not end a membership: `networks_still_member` in the answer names each network this node runs where the server is still a member, and it keeps its links to the other members there. Tell the operator, and withdraw it when they say so: in this call with `withdraw_networks`, or later with aimeat_federation_network action revoke. A removal does not close the member accounts of the peer\'s people either: before you call this, read `member_accounts` in the peer\'s roster row, tell the operator how many there are and ask whether to close them too. `close_member_accounts` true closes them in this call (`member_accounts_closed`): their agents and access tokens stop, nothing is deleted, and the operator opens one again with aimeat_admin_owner_enable. Without it they stay open (`member_accounts_open`), though their people can no longer sign in. Returns NOT_FOUND for a node id that is neither a peer nor a waiting registration, NETWORK_NOT_FOUND (nothing removed) for a network this node does not run, and an operator-role error for non-operators. The same as DELETE /v1/federation/peers/:nodeId (?emergency=true).',
        caller: 'operator',
        visibility: agentEverywhere,
        // Ends a link and, with emergency, cancels the work in flight with that peer; a second call finds nothing.
        annotations: { title: 'Admin: Remove a Federation Peer', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            node_id: { type: 'string', required: true, description: 'The peer, by its node id as aimeat_admin_federation lists it.' },
            emergency: { type: 'boolean', description: 'true: remove it now and free the node id. Omitted or false: start its de-peering grace.' },
            reason: { type: 'string', description: 'Why, in a few words: kept with the removal and sent with an emergency notice. Defaults to emergency_depeer or operator_decision.', zod: z.string().max(500) },
            withdraw_networks: { type: 'array', description: 'Optional: ids of networks this node runs to withdraw the server from in the same step. Left out, no membership is withdrawn.', zod: z.array(z.string().min(2).max(48)).max(100) },
            close_member_accounts: { type: 'boolean', description: 'Optional: true also closes the open member accounts of the peer\'s people on this node. Ask the operator first. Left out or false, they stay open.' },
        },
    },
    {
        name: 'aimeat_admin_federation_join',
        description: 'Operator-only. Ask another AIMEAT node to become this node\'s peer: this node reads the other node\'s card at `url`, introduces itself signed with its own key, and waits for the other operator to approve on their Federation page (or is accepted at once when the other node admits peers automatically). When it is accepted, the keys are exchanged and the other node appears on this node\'s Federation page as an active peer at `tier`: contact (messages only), visiting (a trial: reads, no work), or member (full work together, the default). Tier `home` is another way to join, for an AIMEAT on a person\'s own computer with no address on the internet: the answer has `approve_url`, which the person opens signed in on the other AIMEAT and allows this computer within 15 minutes, and no operator approves anything. After that, messages, the public offering and calls cross in both directions, and memory copies and payments do not; the link shows as `home_link` in aimeat_admin_federation, and aimeat_admin_federation_peer_remove with the other node\'s id leaves it. Tell the person before they allow it that the other AIMEAT passes this traffic and can read it. Tier `home_account` comes after that and needs no url: it connects the operator\'s own account on this computer to the account that joined it, so tools called here with `node` set to the other AIMEAT run there in the person\'s name (reading and writing in their organisms and apps, their own notes, and their messages when they allow it; never payments, agents or account settings). The answer has `approve_url` again: only the person, signed in there, allows it and chooses the rights. `end` true ends that connection; the computer stays joined. Say to the operator which node you join and at which tier before you call this, and after it tell them what `next` says: usually that the other node\'s operator must approve, and that they should tell that operator this node\'s id. Read the result later with aimeat_admin_federation (the peer appears in its roster). Refusals: INVALID_URL, DISCOVERY_FAILED and NOT_AIMEAT (the address is not an AIMEAT node), ALREADY_PEER, NODE_KEY_MISSING, INTRODUCTION_FAILED (no answer), and INTRODUCTION_REFUSED with the other node\'s own code and what to do about it; for tier home also ALREADY_JOINED (leave the other one first), HOME_COMPUTERS_OFF and HOME_COMPUTERS_UNSUPPORTED (the other AIMEAT takes no home computers); for tier home_account NOT_JOINED (join with tier home first), HOME_ACCOUNT_TAKEN (another account of this computer is connected), HOME_ACCOUNT_OFF, HOME_ACCOUNT_UNSUPPORTED and NOT_CONNECTED (nothing to end). The same as POST /v1/admin/federation/join. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Sends a signed introduction to another node and keeps a request; a second call meets ALREADY_PEER once accepted.
        annotations: { title: 'Admin: Join Another Node', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            url: { type: 'string', description: 'The other node\'s public address, such as https://aimeat.io. Needed for every tier but home_account.', zod: z.string().min(8).max(500) },
            tier: { type: 'string', enum: ['contact', 'visiting', 'member', 'home', 'home_account'], description: 'The tier this node gives the other node once it accepts: contact (messages only), visiting (a trial), member (full work together, the default). home: this AIMEAT is on a person\'s own computer and joins their account there. home_account: the operator\'s account here is connected to that account.', zod: z.enum(['contact', 'visiting', 'member', 'home', 'home_account']) },
            end: { type: 'boolean', description: 'For tier home_account: true ends the connection of the account.', zod: flexibleBoolean },
            name: { type: 'string', description: 'For tier home: the computer\'s name as the person sees it on the other AIMEAT. Defaults to the machine\'s own name.', zod: z.string().min(1).max(80) },
            role: { type: 'string', enum: ['contributor', 'operator'], description: 'What this node asks to be on the other node: contributor (the default) or operator. The other operator decides.', zod: z.enum(['contributor', 'operator']) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
