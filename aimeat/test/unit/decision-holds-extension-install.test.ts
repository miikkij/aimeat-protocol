/**
 * @file test/unit/decision-holds-extension-install.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A moderator's decision against an extension or a cortex holds on every path that switches
 *   one on together with an install (security review portion 85, H-1): the MCP install with
 *   `activate: true`, the ZIP upload with `activate: true`, and a package's extension and cortex parts.
 *   The new code is stored and stays switched off, and the answer names the decision.
 *
 *   USE KEPT, beside each: with no decision the same call switches the extension or the cortex on, an
 *   operator's own install switches it on and withdraws the decision, and with
 *   moderation.binding_decisions off nothing changes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decision-holds-extension-install.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, H-1).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZipArchive } from 'archiver';
import { registerExtensionsTools } from '../../src/mcp/extensions.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { activateCortex } from '../../src/services/cortex/lifecycle.js';
import { registerComponent, type ComponentRegistrationInput } from '../../src/services/component/registrar.js';
import { standingDecision } from '../../src/services/moderation/standing.js';
import { generateUploadToken } from '../../src/services/upload/token.js';
import { decide } from '../helpers/decided.js';
import { gaiiOf, ghiiOf, NODE_ID, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const SCOPES = ['ext:invoke', 'ext:write', 'ext:read', 'operator:admin'];
let node: ProvenanceUnitNode;

beforeEach(async () => {
    node = await provenanceUnitNode((config, storage) => [uploadRouter(config, storage)], { bindingDecisions: true });
    await node.owner('alice');
    await node.agent('claude', 'alice', SCOPES.slice(0, 3));
    await node.owner('carol');
    await node.storage.updateOwner('carol', { roles: ['owner', 'operator'] });
    await node.agent('claude', 'carol', SCOPES);
});
afterEach(async () => { await node.close(); });

const manifest = (name: string, version = '1.0.0'): string => `extension: "1.0"\nmetadata:\n  name: "${name}"\n  version: "${version}"\n  description: "tools"\n  author: "alice"\nrequired_apis:\n  - memory\nactions:\n  - id: hello\n    method: POST\n    path: "/v1/ext/${name}/hello"\n    script: "hello.js"\nlimits:\n  memory_mb: 16\n  timeout_ms: 2000\n  max_api_calls: 10\nfederation:\n  advertise: false\n`;
const SCRIPT = 'export default async function() { return { ok: true }; }';

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
/** aimeat_extension_install as `owner`'s agent holds it, called with activate: true. */
async function installOverMcp(owner: string, name: string, over: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const handlers = new Map<string, Handler>();
    const keep = (tool: string, ...rest: unknown[]) => { handlers.set(tool, rest.at(-1) as Handler); };
    const gaii = gaiiOf('claude', owner);
    const scopes = owner === 'carol' ? SCOPES : SCOPES.slice(0, 3);
    (registerExtensionsTools as (...a: unknown[]) => void)({ tool: keep, registerTool: keep, registerResource: () => undefined }, node.storage, node.config,
        () => gaii, () => undefined, () => undefined, scopes, () => agentSessionCaller(gaii, owner, scopes, NODE_ID, node.storage));
    const out = await handlers.get('aimeat_extension_install')!({ manifest: manifest(name), scripts: { 'hello.js': SCRIPT }, activate: true, ...over });
    expect(out.isError, out.content[0]!.text).toBeFalsy();
    return JSON.parse(out.content[0]!.text) as Record<string, any>;
}

function zipOf(entries: Record<string, string>): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const archive = new ZipArchive({ zlib: { level: 0 } });
        const chunks: Buffer[] = [];
        archive.on('data', (d: Buffer) => chunks.push(d));
        archive.on('end', () => resolve(Buffer.concat(chunks)));
        archive.on('error', reject);
        for (const [name, content] of Object.entries(entries)) archive.append(content, { name });
        void archive.finalize();
    });
}
async function installAsZip(sub: string, name: string, meta: Record<string, unknown> = {}) {
    const token = await generateUploadToken({ sub, utype: 'extension', meta: { activate: true, ...meta }, maxBytes: 1_000_000, contentType: 'application/zip' });
    const out = await node.put(`/v1/upload/${token}`, await zipOf({ 'manifest.yaml': manifest(name), 'scripts/hello.js': SCRIPT }), 'application/zip');
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    return out.body as Record<string, any>;
}

const standing = (type: 'extension' | 'cortex', id: string) => standingDecision(node.storage, node.config, type, id);
const expectHeld = async (answer: Record<string, any>, name: string, flagId: string) => {
    expect(answer.status).toBe('inactive');
    const warning = (answer.warnings as Array<{ code?: string; message?: string }>).find(w => w.code === 'DECIDED_BY_MODERATOR');
    expect(warning?.message).toContain(flagId);
    expect((await node.storage.getExtension(name))?.status).toBe('inactive');
    expect((await node.storage.getExtension(name))?.actions[0]?.scriptContent).toContain('ok: true');
    expect((await standing('extension', name))?.id).toBe(flagId);
};

describe('aimeat_extension_install with activate: true', () => {
    it('stores a decided extension and leaves it switched off, on a new install and on an update', async () => {
        const flagId = await decide(node.storage, 'extension', 'alice-tools');
        await expectHeld(await installOverMcp('alice', 'alice-tools'), 'alice-tools', flagId);
        await expectHeld(await installOverMcp('alice', 'alice-tools', { update: true, manifest: manifest('alice-tools', '1.0.1') }), 'alice-tools', flagId);
        expect((await node.storage.getExtension('alice-tools'))?.version).toBe('1.0.1');
    });

    it('switches on one that nobody decided against, and every one with binding decisions off', async () => {
        expect((await installOverMcp('alice', 'alice-free')).status).toBe('active');
        await decide(node.storage, 'extension', 'alice-tools');
        node.config.bindingDecisions = false;
        const out = await installOverMcp('alice', 'alice-tools');
        expect(out.status).toBe('active');
        expect(JSON.stringify(out)).not.toContain('DECIDED_BY_MODERATOR');
    });

    it("an operator's agent switches it on, and that withdraws the decision", async () => {
        await decide(node.storage, 'extension', 'carol-tools');
        expect((await installOverMcp('carol', 'carol-tools')).status).toBe('active');
        expect(await standing('extension', 'carol-tools')).toBeNull();
    });
});

describe('PUT /v1/upload/{token} of an extension with activate: true', () => {
    it('stores a decided extension and leaves it switched off, for an agent and for the person', async () => {
        for (const [sub, name] of [[gaiiOf('claude', 'alice'), 'alice-zip'], [ghiiOf('alice'), 'alice-zip-own']] as const) {
            const flagId = await decide(node.storage, 'extension', name);
            await expectHeld(await installAsZip(sub, name), name, flagId);
            expect((await node.storage.getExtension(name))?.installedBy).toBe('alice');
        }
    });

    it('switches on one that nobody decided against, and an operator switches on a decided one', async () => {
        expect((await installAsZip(gaiiOf('claude', 'alice'), 'alice-zip-free')).status).toBe('active');
        await decide(node.storage, 'extension', 'carol-zip');
        expect((await installAsZip(gaiiOf('claude', 'carol'), 'carol-zip')).status).toBe('active');
        expect(await standing('extension', 'carol-zip')).toBeNull();
        await decide(node.storage, 'extension', 'carol-zip-own');
        expect((await installAsZip(ghiiOf('carol'), 'carol-zip-own')).status).toBe('active');
        expect(await standing('extension', 'carol-zip-own')).toBeNull();
    });
});

describe("a package's parts", () => {
    const cortex = JSON.stringify({
        manifest: 'apiVersion: cortex.aimeat.org/v1\nkind: Extension\nmetadata:\n  name: helper\nspec:\n  version: "1.0.0"\n  components:\n'
            + '    - type: lib\n      name: v.js\n      filename: v.js\n      exports: [v]\n'
            + '    - type: prompt\n      name: greeting\n      content: "Say hello."\n',
        libs: { 'v.js': 'window.V = 1;' },
    });
    const input = (type: 'extension' | 'cortex', registeredAs: string): ComponentRegistrationInput => ({
        config: node.config, componentId: 'part', type, registeredAs, label: 'part', owner: 'alice', ownerGaii: ghiiOf('alice'), packageName: 'kit',
        content: type === 'cortex' ? cortex : JSON.stringify({ manifest: manifest('part'), scripts: { 'hello.js': SCRIPT } }),
    });

    it('an extension part under a decided name is stored switched off, and the result says so', async () => {
        const flagId = await decide(node.storage, 'extension', 'kit-part');
        const out = await registerComponent(node.storage, input('extension', 'kit-part'));
        expect(out.success, JSON.stringify(out)).toBe(true);
        expect(out.heldByDecision).toContain(flagId);
        const stored = await node.storage.getExtension('kit-part');
        expect(stored?.status).toBe('inactive');
        expect(stored?.activatedAt ?? null).toBeNull();
    });

    it('a cortex part under a decided name is stored switched off without its prompts, and a later activation makes them', async () => {
        const flagId = await decide(node.storage, 'cortex', 'kit-cortex');
        const out = await registerComponent(node.storage, input('cortex', 'kit-cortex'));
        expect(out.success, JSON.stringify(out)).toBe(true);
        expect(out.heldByDecision).toContain(flagId);
        const stored = await node.storage.getCortexExtension('kit-cortex');
        expect(stored?.status).toBe('inactive');
        expect(stored?.activationArtifacts.promptKeys).toEqual([]);
        expect(await node.storage.getCortexLibFile('kit-cortex', 'v.js')).toBeTruthy();
        // What the moderator's activation does once the decision is withdrawn.
        const on = await activateCortex({ storage: node.storage, config: node.config }, { ownerName: 'alice', gaii: ghiiOf('alice'), identity: ghiiOf('alice'), isOperator: false }, 'kit-cortex');
        expect(on.ok, JSON.stringify(on)).toBe(true);
        const now = await node.storage.getCortexExtension('kit-cortex');
        expect(now?.status).toBe('active');
        expect(now?.activationArtifacts.promptKeys.length).toBe(1);
    });

    it('parts nobody decided against are live at once', async () => {
        for (const type of ['extension', 'cortex'] as const) {
            const out = await registerComponent(node.storage, input(type, `free-${type}`));
            expect(out.success, JSON.stringify(out)).toBe(true);
            expect(out.heldByDecision).toBeUndefined();
        }
        expect((await node.storage.getExtension('free-extension'))?.status).toBe('active');
        expect((await node.storage.getCortexExtension('free-cortex'))?.status).toBe('active');
    });
});
