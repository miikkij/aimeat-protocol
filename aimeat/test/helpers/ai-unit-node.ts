/**
 * @file test/helpers/ai-unit-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node small enough for a unit test of a paid AI call: a real SQLite store with the
 *   account alice, the real routes on a local port, and a provider the test writes as a function.
 *   The provider is reached where the node's outbound transport is (`safeFetch`), so everything
 *   above it runs as it is: the plan, the holds, the adapters, the settlement and the usage row.
 *
 *   The test file replaces the transport itself, because vitest hoists a mock only in the file that
 *   declares it; `providerNet` is the object the mock and the test share.
 * @structure providerNet · jsonAnswer(body) · sseAnswer(chunks) · chatAnswer(text, usage) · gate() · onNodeKey(over) ·
 *   catalogAnswer(url) · aiUnitNode(opts)
 * @usage
 *   vi.mock('../../src/utils/url-validator.js', async (real) => ({ ...await real<object>(),
 *     safeFetch: (u: string, i?: RequestInit) => providerNet.fetch(u, i) }));
 *   providerNet.answer = () => jsonAnswer({ model: 'stub/model', choices: [...] });
 *   const node = await aiUnitNode();
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX1).
 */
import express, { type Router } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

export interface SentCall { url: string; body: Record<string, unknown>; signal?: AbortSignal | null }

/** What stands in for the network: the test's answer, and every call the node sent to a provider. */
export const providerNet = {
    sent: [] as SentCall[],
    /** The provider. Called for everything that is not a catalogue read. */
    answer: (() => { throw new Error('the test set no provider answer'); }) as (call: SentCall) => Response | Promise<Response>,
    /** Catalogue reads (models, the key's balance); a test overrides it when it prices a call. */
    catalog: ((url: string) => catalogAnswer(url)) as (url: string) => Response | Promise<Response>,
    async fetch(url: string, init?: RequestInit): Promise<Response> {
        if ((init?.method ?? 'GET').toUpperCase() === 'GET') return providerNet.catalog(url);
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
        const call: SentCall = { url, body, signal: init?.signal };
        providerNet.sent.push(call);
        return providerNet.answer(call);
    },
    reset(): void {
        providerNet.sent = [];
        providerNet.answer = () => { throw new Error('the test set no provider answer'); };
        providerNet.catalog = (url) => catalogAnswer(url);
    },
};

export function jsonAnswer(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** A whole chat answer in OpenAI's shape. No `usage` given: the provider counts nothing. */
export function chatAnswer(content: string, usage?: Record<string, unknown>, model = 'stub/model'): Response {
    return jsonAnswer({
        id: 'c1', object: 'chat.completion', created: 1, model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], ...(usage ? { usage } : {}),
    });
}

/** A provider that answers only when the test opens it, so calls started together are in flight together. */
export function gate(): { wait: Promise<void>; open: () => void } {
    let open = (): void => {};
    const wait = new Promise<void>(r => { open = r; });
    return { wait, open };
}

/** The settings of a node whose own OpenRouter key pays for alice, with this much allowance. */
export function onNodeKey(allowanceUsd: number, over: Partial<AimeatConfig> = {}): Partial<AimeatConfig> {
    return {
        openrouterInstanceKey: 'sk-node-stub', chatFreeAllowanceUsd: allowanceUsd, aiNodeKeyWhenSpent: 'refuse', aiFreeModelLastResort: false,
        aiNodeKeyMaxOutputTokens: 1000, modelDefaultChat: 'openai/gpt-4o', modelDefaultExecution: 'openai/gpt-4o',
        aiOpenrouterRegion: 'any', aiOpenrouterRegionFallback: 'any', aiRegionMode: '', ...over,
    };
}

/** A stream answer from the exact text chunks given, so a test says where a line ends. */
export function sseAnswer(chunks: string[]): Response {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
        start(c) { for (const chunk of chunks) c.enqueue(enc.encode(chunk)); c.close(); },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** A key with money on it and an empty model list. */
export function catalogAnswer(url: string): Response {
    if (/\/key$/.test(url)) return jsonAnswer({ data: { limit: null, limit_remaining: null, usage: 0 } });
    return jsonAnswer({ data: [] });
}

/** One row of the usage ledger, as far as a test reads it. */
export interface LedgerRow { source: string; costUsd: number; model: string; promptTokens: number; completionTokens: number; apiKeyScope: string }

export interface AiUnitNode {
    storage: Storage; config: AimeatConfig; base: string; owner: string;
    /** Every usage row written, in order. */
    ledger: LedgerRow[];
    record(key: string, value: unknown, owner?: string): Promise<void>;
    usage(): Promise<Record<string, unknown> | null>;
    close(): Promise<void>;
}

/** The node: alice signed in on every request, and her own provider `stub` unless `settings` is null. */
export async function aiUnitNode(opts: {
    nodeId?: string; config?: Partial<AimeatConfig>; settings?: Record<string, unknown> | null;
    routers?: (config: AimeatConfig, storage: Storage) => Router[];
} = {}): Promise<AiUnitNode> {
    const nodeId = opts.nodeId ?? 'aimeat-ai-unit-001';
    const owner = `alice@${nodeId}`;
    setThisNodeId(nodeId);
    const sqlite = new SqliteStorage(':memory:');
    const storage = sqlite as unknown as Storage;
    const ledger: LedgerRow[] = [];
    const append = storage.appendUsageEvent.bind(storage);
    storage.appendUsageEvent = async (event) => { ledger.push(event as unknown as LedgerRow); return append(event); };
    const config = {
        ...loadConfig().config, nodeId, baseUrl: 'https://node.test', aiProviderAllowlist: [], openrouterInstanceKey: '', ...opts.config,
    } as AimeatConfig;
    const now = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({
        username: 'alice', nodeId, ghii: owner, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now,
    } as never);
    const record = async (key: string, value: unknown, of = owner): Promise<void> => {
        await storage.setMemory({ key, ownerGaii: of, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
    };
    if (opts.settings !== null) {
        await record('openrouter.settings', {
            provider: 'custom', baseUrl: 'https://stub.test/v1', model: 'stub/model', daily_budget_usd: 50, ...opts.settings,
        });
    }
    const app = express();
    app.use(express.json({ limit: '40mb' }));
    app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
    for (const router of opts.routers?.(config, storage) ?? []) app.use(router);
    const server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    return {
        storage, config, owner, record, ledger,
        base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        usage: async () => {
            const day = new Date().toISOString().slice(0, 10);
            const row = await storage.getMemory(owner, `ai-usage.${owner}.${day}`);
            return (row?.value as Record<string, unknown> | undefined) ?? null;
        },
        close: async () => {
            server.closeAllConnections();
            await new Promise<void>(r => server.close(() => r()));
            sqlite.close();
        },
    };
}
