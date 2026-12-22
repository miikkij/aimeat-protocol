/**
 * @file test/unit/reserved-keys.test.ts
 * @description The reserved-key write gate, asserted from both ends: the prefixes that must be on
 *   the list, and the principals the list must and must not refuse.
 *
 *   The list is easy to grow and easy to break, and both mistakes are invisible in a screenshot. Two
 *   keys became server-trusted after the list was written and stayed off it for weeks:
 *   `finance.accountants` decides whether one owner may read another owner's invoices, vouchers, VAT
 *   report, P&L and exports, and `commerce.psp` holds the payout address and Stripe secret that
 *   settlement believes. An app the owner granted `memory:write` writes into the owner's own
 *   namespace by design, so appending itself to either record was the whole attack.
 *
 *   The other end matters as much. Every prefix here costs a granted app a capability, and the gate
 *   has already been broken once in the opposite direction by treating an owner session as a
 *   delegated write, which locked the account holder out of their own record. So the owner, the
 *   agent writing in its own namespace, and the one agent the owner handed
 *   `memory:write-reserved` are asserted to still get through.
 * @structure
 *   - the list itself: the seven prefixes, and no accidental removal
 *   - isReservedServerKey: prefix matching, including the near-misses that must NOT match
 *   - appMayWriteKey: owner passes, app refused, delegated agent refused, reserved grant passes
 * @usage cd aimeat && pnpm exec vitest run test/unit/reserved-keys.test.ts
 * @version-history
 *   v1.x — 2026-12-17 — `apptool.iface.` makes thirty-one: the frozen versions of a sold app tool (security review portion 25).
 *   v1.x — 2026-12-17 — `ext.trial.` makes thirty: the free-trial counts of a money-priced extension action.
 *   v1.x — 2026-12-15 — `federation.work.` makes twenty-nine: a person's daily limit on work from other servers.
 *   v1.x — 2026-11-01 — `dataproducts.` makes twenty-eight: a data product definition, written only by services/dataproduct.
 *   v1.x — 2026-10-25 — `agent-goals.` makes twenty-seven: an owner's agent goals, written only by services/goals.
 *   v1.x — 2026-10-21 — `contentclass.` makes twenty-six: the content class settings, ontology and facts.
 *   v1.x — 2026-10-18 — `publish.requests.` makes twenty-five: a request to make something public.
 *   v1.x — 2026-10-11 — `agent-workplace.` makes twenty-four: where one agent's finished work is shared.
 *   v1.x — 2026-10-10 — `agents.connectors.` makes twenty-three: the owner's connectors and the
 *     orders that wait for one.
 *   v1.x — 2026-09-29 — `classification.policy.` is refused to the owner session too (TARGET-082
 *     review finding 2): the classification service is its one writer.
 *   v1.x — 2026-09-29 — `classification.policy.` makes twenty-two: the owner's classification switch.
 *   v1.x — 2026-09-28 — `ai.roles.` makes twenty-one: the owner's AI roles and app role bindings.
 *   v1.x — 2026-09-28 — `ai.providers.`, `ai.apikey.` and `ai.routing.` make twenty: the owner's AI
 *     providers, their keys and the routing (System 2, V3).
 *   v1.x — 2026-09-28 — `ai.policy.` is the seventeenth: the owner's model policy, by its own name, so an
 *     app's own `ai.summary` stays user data.
 *   v1.x — 2026-12-08 — `workflows.` is service-owned: the workflow case asserts the owner in person and an
 *     agent with memory:write-reserved are refused too (it asserted the owner's write allowed before;
 *     security review of workflow pipelines L2).
 *   v1.x — 2026-09-25 — `workflows.` is the sixteenth: a trigger runs a saved definition on the
 *     authority of the saver it names, and the engine advances a run from its record.
 *   v1.x — 2026-09-25 — `packages.install-requests.` is the fifteenth: an install request the
 *     decision door performs as the owner.
 *   v1.x — 2026-09-25 — `notif.`, the first PREFIX only the node writes: a notification's buttons run
 *     with the owner's session, so no principal writes one, and its neighbours are untouched.
 *   v1.x — 2026-09-24 — `__redirect__`, the first key only the node writes: exact, and reserved.
 *   v1.x — 2026-09-19 — `decide.` is the fourteenth: the owner's TypeSafe key and scrubber policy.
 *   v1.x — 2026-09-13 — `messages.organize.` is the thirteenth: the owner's archive and rules for the
 *     Messages list, which decide what the server shows them.
 *   v1.x — 2026-08-30 — `notifications.` is the ninth: the owner's notification settings, which
 *     notify() acts on before it writes.
 *   v1.x — 2026-08-24 — `signals.` is the seventh: an unauthenticated public door reads
 *     `signals.stream.*` before it agrees to write into the owner's namespace.
 *   v1.x — 2026-08-16 — `chat.` is the sixth. A conversation is what the person said and what the
 *     agent did for them; an app-grant token able to append to one could put words in either
 *     mouth, including instructions the next turn would read as the person's own.
 *   v1.x — 2026-12-22 — The EXCHANGE market keys join the inventory, with a case of their own (security
 *     review portion 36, F-7e38adabc2).
 *   v1.3.0 — 2026-08-31 — `ai.jobs.` joins the inventory. The list assertion went RED on the day the
 *     prefix was added, which is the assertion doing its job: this test exists so the set can only
 *     change on purpose.
 *   v1.0.0 — 2026-08-11 — Initial, with the August 2026 audit fix (H-6 finance., H-23 commerce.).
 */
import { describe, it, expect } from 'vitest';
import {
    RESERVED_OWNER_KEY_PREFIXES, isReservedServerKey, appMayWriteKey,
    SERVER_WRITTEN_KEYS, SERVER_WRITTEN_KEY_PREFIXES, isServerWrittenKey, serverWrittenKeyRefusal, isServiceOwnedKey, writtenKeyRefusal,
} from '../../src/utils/reserved-keys.js';

/** The two records the August 2026 audit found unprotected, by their real production key names. */
const ACCOUNTANTS_KEY = 'finance.accountants';
const PSP_KEY = 'commerce.psp';

describe('the list holds every prefix the server reads and acts on', () => {
    it('carries all thirty-four, and a removal is a test failure rather than a silent regression', () => {
        // `messages.organize.` (2026-09-13): the owner's archive and rules for their Messages list.
        // The server composes the list with it, so an app that could write it could archive the
        // message warning the owner about that very app.
        // `audit.` (2026-08-29): the per-app audit log, which a granted app must not rewrite.
        // `notifications.` (2026-08-30): the owner's notification settings, which notify() acts on
        // to drop a muted sender before the write; an app that could write it could silence the
        // budget and security notifications about itself.
        // `agents.proposals.` (2026-09-02): a proposed AGENT waiting for the owner. The approve
        // route reads the scopes out of that record and creates a principal carrying them, and the
        // proposer's ceiling is checked when the proposal is written — so an app that could write
        // the key would skip the ceiling and have the owner mint whatever it asked for.
        // `ai.jobs.` (2026-08-31): a background AI job record is an INSTRUCTION the server reads
        // back — which model, whose key, what prompt, which key to write the answer to — so writing
        // one is asking this node to spend the owner's money. Same class as `ai-usage.`, one step
        // earlier in the same path.
        // `crews.llm.` (2026-09-09): which model an agent thinks with. A `model` choice carries the
        // provider block whole — `base_url`, the endpoint that agent's own runtime will call, and
        // `api_key_env`, the variable it reads a key from — so an app that could write one could
        // point every agent this owner has at an endpoint of its choosing. `crews.llm.catalog` lives in
        // the agent's own namespace since 2026-09-16; the prefix still keeps a forged one out of the
        // owner's.
        // `packages.install-requests.` (2026-09-25): an install an agent or an app could not do alone,
        // waiting for the owner. The decision door installs what the record names, as the owner.
        // `workflows.` (2026-09-25): a trigger runs the saved definition on the authority of the
        // principal it names as its saver, and the engine advances a run from its record. Written
        // past the workflow doors, either could name its own saver and its own steps.
        // `ai.providers.`, `ai.apikey.` and `ai.routing.` (2026-09-28, System 2 V3): where the owner's
        // AI calls go and with which key, and which provider answers first. An app that could write a
        // provider record could send the owner's prompts and key to an address of its own.
        // `ai.roles.` (2026-09-28, AI roles): which providers a role runs on and which app role is
        // bound to it. An app that could write it could bind its own role, the owner's approval.
        // `classification.policy.` (2026-09-29, TARGET-082): whether classification is on for the
        // owner's content. An app that could write it could switch the owner's classification off.
        // `agents.connectors.` (2026-10-10): the owner's connectors and the orders that wait for one.
        // A proposal's connector is resolved by the names in it, and a waiting agent is offered only
        // to the connector it names, so an app that could write it could have an agent's key made on
        // a machine the owner did not choose.
        // `agent-workplace.` (2026-10-11): which workspace one agent's finished work is shared with.
        // The node acts on it when a task completes, so an app that could write it could have the
        // owner's private results shared with a workspace the owner did not choose.
        // `publish.requests.` (2026-10-18): a request to make something public, waiting for the owner.
        // The decision route makes public what the record names, as the owner.
        // `contentclass.` (2026-10-21, content classes): the settings decide which steps spend the
        // owner's AI key, and the ontology what every extraction prompt asks for.
        // `dataproducts.` (2026-11-01, data products): a schedule fires as its maker and reads every
        // source the definition names, an extension action among them.
        // `exchange.offering.`, `exchange.need.` and `exchange.bid.` (2026-12-22): accepting a listing or a
        // bid makes a contract from the record, so an app or an agent that could write one could sell
        // the owner's product at a price of its own (security review portion 36, F-7e38adabc2).
        expect([...RESERVED_OWNER_KEY_PREFIXES].sort()).toEqual(
            ['agent-goals.', 'agent-workplace.', 'agents.connectors.', 'agents.proposals.', 'ai-usage.', 'ai.apikey.', 'ai.jobs.', 'ai.policy.', 'ai.providers.', 'ai.roles.', 'ai.routing.', 'apptool.iface.', 'audit.', 'chat.', 'classification.policy.', 'commerce.', 'contentclass.', 'crews.llm.', 'dataproducts.', 'decide.', 'exchange.bid.', 'exchange.need.', 'exchange.offering.', 'ext.trial.', 'federation.work.', 'finance.', 'messages.organize.', 'notifications.', 'openrouter.', 'packages.install-requests.', 'profile.', 'publish.requests.', 'signals.', 'workflows.'],
        );
    });

    it('refuses a granted app and a delegated agent the classification policy, and leaves the rest of `classification.` alone', () => {
        expect(isReservedServerKey('classification.policy.owner')).toBe(true);
        expect(appMayWriteKey(['app'], 'classification.policy.owner')).toBe(false);
        expect(appMayWriteKey(['agent'], 'classification.policy.owner', true)).toBe(false);
        // TARGET-082 review finding 2: the owner session is refused as well. The line said `true`,
        // which asserted the hole: an owner PAT wrote the policy past the classification service.
        expect(appMayWriteKey(['owner'], 'classification.policy.owner')).toBe(false);
        expect(isReservedServerKey('classification.results.2026-09')).toBe(false);
    });

    it('refuses an app and an agent an EXCHANGE listing, need or bid, in the agent\'s own namespace too; the owner in person and memory:write-reserved keep it', () => {
        for (const key of ['exchange.offering.off-1', 'exchange.need.need-1', 'exchange.bid.need-1.bid-1']) {
            expect(isReservedServerKey(key)).toBe(true);
            expect(appMayWriteKey(['app'], key)).toBe(false);
            expect(appMayWriteKey(['agent'], key, true)).toBe(false);
            expect(appMayWriteKey(['agent'], key)).toBe(false);
            expect(appMayWriteKey(['agent'], key, true, true)).toBe(true);
            expect(appMayWriteKey(['owner'], key)).toBe(true);
            expect(writtenKeyRefusal(key, { roles: ['agent'], scopes: ['*'] })?.code).toBe('RESERVED_KEY');
            expect(writtenKeyRefusal(key, { roles: ['agent'], scopes: ['memory:write-reserved'] })).toBeNull();
            expect(writtenKeyRefusal(key, { roles: ['owner'], scopes: [] })).toBeNull();
        }
        expect(appMayWriteKey(['agent'], 'exchange.timing.x')).toBe(true);
        expect(writtenKeyRefusal('notes.exchange.offering.x', { roles: ['agent'], scopes: [] })).toBeNull();
    });

    it('refuses a granted app and a delegated agent the install requests, and leaves the rest of `packages.` alone', () => {
        const key = 'packages.install-requests.6c1f2a90-0000-4000-8000-000000000001';
        expect(isReservedServerKey(key)).toBe(true);
        expect(appMayWriteKey(['app'], key)).toBe(false);
        expect(appMayWriteKey(['agent'], key, true)).toBe(false);
        expect(appMayWriteKey(['owner'], key)).toBe(true);
        expect(isReservedServerKey('packages.favourites')).toBe(false);
        expect(isReservedServerKey('packages.install-requestsx.1')).toBe(false);
    });

    // 2026-12-08 (security review of workflow pipelines L2): the owner's write of a workflow record is
    // refused too. Until then this case asserted `appMayWriteKey(['owner'], key)` true; a definition or run
    // the owner wrote past the workflow routes named its own workspace scope and steps, and the engine
    // acted on it. `workflows.` is service-owned now; the workflow service writes it straight to storage.
    it('refuses every principal the workflow records: a granted app, a delegated agent, an agent with memory:write-reserved and the owner in person', () => {
        for (const key of ['workflows.def.nightly', 'workflows.run.nightly.r1', 'workflows.consent.o.w.f', 'workflows.runsummary.nightly']) {
            expect(isReservedServerKey(key)).toBe(true);
            expect(isServiceOwnedKey(key)).toBe(true);
            expect(isServerWrittenKey(key)).toBe(true);
            expect(appMayWriteKey(['app'], key)).toBe(false);
            expect(appMayWriteKey(['agent'], key, true)).toBe(false);
            expect(appMayWriteKey(['agent'], key, true, true)).toBe(false);
            expect(appMayWriteKey(['owner'], key)).toBe(false);
            expect(serverWrittenKeyRefusal(key)).toMatchObject({ code: 'RESERVED_KEY' });
            expect(serverWrittenKeyRefusal(key).message).toMatch(/workflow service/);
        }
        // The dot matters: a key that only starts with the word is somebody's own data.
        expect(isReservedServerKey('workflowsnotes.today')).toBe(false);
    });

    it('refuses a granted app the decision key and the scrubber policy, and lets the owner write them', () => {
        for (const key of ['decide.apikey', 'decide.policy', 'decide.runs.1b2c']) {
            expect(appMayWriteKey(['app'], key)).toBe(false);
            expect(appMayWriteKey(['agent'], key, true)).toBe(false);
            expect(appMayWriteKey(['owner'], key)).toBe(true);
        }
        // A key that merely starts with the word is not the prefix.
        expect(appMayWriteKey(['app'], 'decider.notes')).toBe(true);
    });

    it('refuses a granted app the Messages list organisation, and leaves the rest of `messages.` alone', () => {
        expect(isReservedServerKey('messages.organize.settings')).toBe(true);
        expect(appMayWriteKey(['app'], 'messages.organize.settings')).toBe(false);
        expect(appMayWriteKey(['agent'], 'messages.organize.settings', true)).toBe(false);
        expect(appMayWriteKey(['owner'], 'messages.organize.settings')).toBe(true);
        expect(isReservedServerKey('messages.drafts')).toBe(false);
    });

    it('refuses a granted app the model choice, and leaves the DEFINITION keys alone', () => {
        expect(isReservedServerKey('crews.llm.default')).toBe(true);
        expect(isReservedServerKey('crews.llm.news-watcher')).toBe(true);
        expect(isReservedServerKey('crews.llm.catalog')).toBe(true);
        // A definition is checked by the runtime that will run it, and misdirectedCrewKey already
        // refuses one written into the wrong namespace, so these stay ordinary owner data.
        expect(isReservedServerKey('crews.registry.news-watcher')).toBe(false);
        expect(isReservedServerKey('crews.runtime.news-watcher')).toBe(false);
        expect(appMayWriteKey(['app'], 'crews.llm.news-watcher')).toBe(false);
        expect(appMayWriteKey(['app'], 'crews.registry.news-watcher')).toBe(true);
    });

    it('refuses a granted app the AI-job records, and leaves ordinary ai-shaped keys alone', () => {
        expect(isReservedServerKey('ai.jobs.7f3c')).toBe(true);
        expect(isReservedServerKey('ai.jobs.log.2026-08-31')).toBe(true);
        // The dot matters here as much as anywhere: an app's own `ai.summary` is user data.
        expect(isReservedServerKey('ai.summary')).toBe(false);
        // 2026-09-28: the owner's model policy is the server's, by its own name; ai.summary stays the app's.
        expect(isReservedServerKey('ai.policy.models')).toBe(true);
        expect(appMayWriteKey(['app'], 'ai.policy.models')).toBe(false);
        expect(appMayWriteKey(['app'], 'ai.jobs.7f3c')).toBe(false);
        expect(appMayWriteKey(['owner'], 'ai.jobs.7f3c')).toBe(true);
    });

    it('every entry ends in a dot, so a prefix can never swallow a neighbouring namespace', () => {
        // Without the dot, 'profile' would also reserve 'profiles.*' and 'profile-notes.*', which
        // are ordinary user data and would start refusing an app that had always written them.
        for (const prefix of RESERVED_OWNER_KEY_PREFIXES) expect(prefix.endsWith('.')).toBe(true);
    });
});

describe('a key only the node writes', () => {
    it('is `__redirect__`, exactly, and it counts as reserved', () => {
        // The public agent profile forwards every visitor to the address this record names, and it
        // reads it in ANY namespace, an agent's and the owner's alike.
        expect([...SERVER_WRITTEN_KEYS]).toEqual(['__redirect__']);
        expect(isServerWrittenKey('__redirect__')).toBe(true);
        expect(isReservedServerKey('__redirect__')).toBe(true);
        // An address, not a prefix: the neighbours stay ordinary data.
        expect(isServerWrittenKey('__redirect__.old')).toBe(false);
        expect(isServerWrittenKey('redirect')).toBe(false);
        expect(isServerWrittenKey(undefined)).toBe(false);
    });

    it('is refused to an app as every reserved key is, and says which act writes it', () => {
        expect(appMayWriteKey(['app'], '__redirect__')).toBe(false);
        const refusal = serverWrittenKeyRefusal('__redirect__');
        expect(refusal.code).toBe('RESERVED_KEY');
        expect(refusal.message).toContain('__redirect__');
    });
});

describe('a notification is a record only the node writes', () => {
    // The owner's browser runs a notification's `api` button with the owner's own session, so the
    // writer of the record chooses the door the owner's next click calls. notify() is the one writer.
    it('`notif.` is a prefix of keys only the node writes, and every key under it is reserved', () => {
        expect([...SERVER_WRITTEN_KEY_PREFIXES]).toEqual(['notif.']);
        for (const key of ['notif.2026-09-25T10:00:00.000Z.1a2b3c4d', 'notif.x']) {
            expect(isServerWrittenKey(key), key).toBe(true);
            expect(isReservedServerKey(key), key).toBe(true);
            expect(appMayWriteKey(['app'], key), key).toBe(false);
            expect(appMayWriteKey(['agent'], key, true), key).toBe(false);
        }
    });

    it('its neighbours stay what they were', () => {
        // The owner's notification settings are reserved as the owner's to set, not the node's alone.
        expect(isServerWrittenKey('notifications.settings')).toBe(false);
        expect(isReservedServerKey('notifications.settings')).toBe(true);
        for (const key of ['notif', 'notify.me', 'my.notif.x', 'notifs.draft']) {
            expect(isServerWrittenKey(key), key).toBe(false);
        }
    });

    it('the refusal names the door that does send one', () => {
        const refusal = serverWrittenKeyRefusal('notif.x');
        expect(refusal.code).toBe('RESERVED_KEY');
        expect(refusal.message).toContain('notif.x');
        expect(refusal.message).toContain('POST /v1/notifications');
    });
});

describe('isReservedServerKey covers the keys the audit found and nothing beside them', () => {
    it.each([
        [ACCOUNTANTS_KEY, 'the cross-owner grant list for the whole finance area'],
        ['finance.clients', 'the accountant-side mirror of the same relationship'],
        [PSP_KEY, 'the payout address, the Stripe secret and the webhook secret'],
        ['commerce.order.abc123', 'a settled order the books read back as fact'],
        ['commerce.payable.xyz', 'what the provider owes a beneficiary'],
        ['openrouter.settings', 'the URL a decrypted AI key is posted to'],
        ['ai-usage.2026-08-11', 'the daily spend cap'],
        ['profile.alice.interests', 'the public directory entry'],
        ['chat.thread.abc123', 'a conversation an app could otherwise put words into'],
        ['chat.archive.2026-08', 'the same, after it was rolled into a month'],
    ])('%s is reserved (%s)', (key) => {
        expect(isReservedServerKey(key)).toBe(true);
    });

    it.each([
        'financenotes.q3',
        'commerceideas.draft',
        'my.finance.notes',
        'notes.about.commerce.psp',
        'apps.invoicer.tools',
    ])('%s is ordinary user data and stays writable', (key) => {
        expect(isReservedServerKey(key)).toBe(false);
    });
});

describe('appMayWriteKey refuses the principals that write into the owner namespace', () => {
    it('an app grant may not append itself to the accountant list', () => {
        // H-6. An app-grant token resolves to the owner GHII, so this write would have landed in the
        // record resolveFinanceOwner() consults before handing over another owner's books.
        expect(appMayWriteKey(['app'], ACCOUNTANTS_KEY)).toBe(false);
    });

    it('an app grant may not repoint the seller payout address', () => {
        // H-23. commerce/x402.ts and commerce/sellable-resolvers.ts read this as trusted fact.
        expect(appMayWriteKey(['app'], PSP_KEY)).toBe(false);
    });

    it('an app grant keeps writing everything else it always could', () => {
        expect(appMayWriteKey(['app'], 'notes.groceries')).toBe(true);
        expect(appMayWriteKey(['app'], 'apps.invoicer.state')).toBe(true);
    });

    it('an agent asking to write AS THE OWNER meets the same refusal', () => {
        // memory:write-as-owner reaches the identical namespace, which is why the guard cannot key
        // off the role alone.
        expect(appMayWriteKey(['agent'], PSP_KEY, true)).toBe(false);
        expect(appMayWriteKey(['agent'], ACCOUNTANTS_KEY, true)).toBe(false);
    });
});

describe('and lets through the principals whose keys these are', () => {
    it('the account holder writes their own finance and commerce records', () => {
        // The guard broke this once already: passing delegatedOwnerWrite for an owner session locked
        // the owner out of their own record. /v1/commerce/payout/* and /v1/finance/accountants are
        // owner routes, and this is the branch they depend on.
        expect(appMayWriteKey(['owner'], PSP_KEY)).toBe(true);
        expect(appMayWriteKey(['owner'], ACCOUNTANTS_KEY)).toBe(true);
    });

    it('an agent writing in its OWN namespace is untouched', () => {
        // No 'app' role and no delegation: the record lands under the agent GAII, which is not a
        // namespace the server reads for any of this.
        expect(appMayWriteKey(['agent'], PSP_KEY)).toBe(true);
    });

    it('the one agent granted memory:write-reserved may still administer the account', () => {
        expect(appMayWriteKey(['agent'], PSP_KEY, true, true)).toBe(true);
        expect(appMayWriteKey(['agent'], ACCOUNTANTS_KEY, true, true)).toBe(true);
    });

    it('an ecosystem session is not an owner session, whatever else its roles say', () => {
        // resolveIdentity keeps a GEAI in its own eco: namespace, and the owner branch must not be
        // the way back out of it.
        expect(appMayWriteKey(['owner', 'ecosystem'], PSP_KEY, true)).toBe(false);
        expect(appMayWriteKey(['owner', 'agent'], ACCOUNTANTS_KEY, true)).toBe(false);
    });
});
