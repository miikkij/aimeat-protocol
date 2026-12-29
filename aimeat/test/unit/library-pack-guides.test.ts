/**
 * @file test/unit/library-pack-guides.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A chat reads a library's guide (the pack's aiDoc, GET /v1/library-packs/{id}) and writes
 *   app code from it, so the guide has to name every call the library exports, with its arguments.
 *   (1) Each served SDK library and cortex library is loaded in a VM with stand-in browser globals,
 *   and every function it attaches to window.AIMEAT is looked for in its pack's aiDoc as `name(`.
 *   (2) The main calls of each pack, the ones that take arguments, appear as `name(` followed by
 *   something other than `)`. A Corp setup chat failed on a guide that named calls with no arguments.
 * @usage pnpm exec vitest run test/unit/library-pack-guides.test.ts
 * @version-history
 *   2026-12-22 - aimeat-exchange's buyers() and endContract().
 *   2026-12-29 - aimeat-tour's calls.
 *   2026-12-20 - aimeat-picture's calls and aimeat-markdown's wikiLinks.
 *   2026-12-20 - aimeat-datafile's calls.
 *   v1.3.0 - 2026-12-19 - Every library a builder is offered has an example, and a call is resolved
 *     along its whole path (AIMEAT.ui.viewers.DataTable), which the cortex libraries need.
 *   v1.2.0 - 2026-12-19 - Every example calls only what its library exports.
 *   v1.1.2 - 2026-12-19 - aimeat-rows's main calls (append, read, stats).
 *   v1.1.1 - 2026-12-15 - aimeat-embed's main calls (mount, revoke).
 *   v1.1.0 - 2026-12-14 - aimeat-phaser and aimeat-game are checked too; only atelier stays out.
 *   v1.0.0 - 2026-12-14 - Initial: every SDK and cortex pack's exports and main calls.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { getLibraryPacks, type LibraryPack } from '../../src/data/library-packs.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** UI kits whose guide points to a fuller reference; their exports are not all named in the aiDoc. */
const KIT_PACKS: Record<string, string> = {
  'aimeat-atelier': 'about 200 components; the aiDoc teaches the model and AIMEAT.atelier.describe() answers per component',
  'aimeat-atelier-2': 'the kit above with modelApp(); the aiDoc has the calls this generation adds',
  'aimeat-header': 'mounts itself and attaches nothing to window.AIMEAT',
};

/** Exported names that are not calls in a real browser, or are shared by every library. */
const NOT_CALLS: Record<string, string[]> = {
  '*': ['escapeHtml', 'copyText'], // attached by every library; aimeat-auth's aiDoc documents both
  'aimeat-auth': ['nodeUrl'], // a string, the node address read from the page
};

/** The calls of each pack that take arguments: each must appear as name( followed by an argument. */
const MAIN_CALLS: Record<string, string[]> = {
  'aimeat-auth': ['register', 'login', 'loginWithPassword', 'signIn', 'signInWithPasskey', 'adoptLoginAnswer', 'updateSessionMeta', 'requestParentAuth', 'mountLoginButton', 'on', 'off', 'setLang'],
  'aimeat-data': ['set', 'get', 'getEntry', 'update', 'patch', 'delete', 'list', 'search', 'discover', 'getPublic', 'getPublicEntry', 'appWorkspace', 'action'],
  'aimeat-storage': ['upload', 'uploadChunked', 'download', 'viewUrl', 'publicUrl', 'metadata', 'delete', 'abortUpload', 'enableDropZone'],
  'aimeat-organism': ['get', 'create', 'createWorkspace', 'workspaces', 'read', 'writeDraft', 'publish', 'publishRecords', 'deleteRecords', 'revertToDraft', 'deleteObject', 'saveReadme', 'search', 'nameExtensions', 'members', 'grant', 'revoke', 'inviteByEmail', 'findOrCreateWorkspace', 'join', 'leave', 'remember', 'recall'],
  'aimeat-events': ['record', 'list', 'archive'],
  'aimeat-push': ['enable', 'disable', 'state', 'urlBase64ToUint8Array'],
  'aimeat-onto': ['context', 'expand', 'describe', 'typeOf', 'isTyped', 'scheme', 'concept', 'vocab', 'saveVocab', 'suggest'],
  'aimeat-iam': ['init', 'check', 'can', 'gate', 'guard', 'request', 'adminFetch', 'dismissGuest', 'suggestRole', 'invite', 'cancelInvite', 'setPlan', 'party', 'setRegistration', 'MemberAdmin', 'JoinPanel'],
  'aimeat-wallet': ['transactions', 'history', 'request', 'mountBadge'],
  'aimeat-work': ['catalogue', 'getAction', 'agents', 'request', 'batch', 'status', 'accept', 'progress', 'reject', 'deliver', 'rate', 'waitFor'],
  'aimeat-agents': ['get', 'createTask', 'getTask', 'tasks', 'events', 'watch', 'deliverable', 'memory', 'pendingPrompts', 'answerPrompt', 'run', 'cancelTask', 'cancelRun', 'confirm', 'once'],
  'aimeat-capabilities': ['list', 'search', 'get', 'invoke', 'create', 'update', 'delete', 'test', 'vouch', 'unvouch'],
  'aimeat-commerce': ['fmtMoney', 'fmtPacing', 'parseAmount', 'getOffer', 'priceOf', 'pacingOf', 'buyPacingPack', 'openCheckout', 'getCheckout', 'updateCheckout', 'cancelCheckout', 'completeCheckout', 'payByCard', 'subscribe', 'cancelSubscription', 'buyOffer', 'invokeAppTool', 'products', 'buyProduct', 'purchase', 'usePurchase', 'isPaid', 'saleCheck'],
  'aimeat-exchange': ['list', 'search', 'get', 'odps', 'publish', 'update', 'delist', 'stats', 'consumers', 'buyers', 'endContract', 'grant', 'revokeGrant', 'accept', 'off', 'propose', 'acceptProposal', 'startWork', 'deliverWork', 'declareSplit', 'release', 'approve', 'payout', 'postNeed', 'closeNeed', 'bid', 'acceptBid', 'fmtUnit'],
  'aimeat-assets': ['manifest', 'library', 'upload', 'publicAddress', 'absolute', 'packAtlas', 'preview'],
  'aimeat-audio': ['play', 'stop', 'loadSamples', 'synth', 'bus', 'timeAt', 'record', 'connectRealtime'],
  'aimeat-voice': ['createSession', 'configure', 'sendText', 'sendAudio'],
  'aimeat-speech': ['say', 'listen', 'use', 'on', 'off'],
  'aimeat-markdown': ['render', 'renderToString', 'renderRich', 'citations', 'sanitizeHref', 'sanitizeImgSrc', 'wikiLinks'],
  'aimeat-editor': ['mount', 'toolbar', 'split'],
  'aimeat-live': ['subscribe', 'onUpdate'],
  'aimeat-agentface': ['publish', 'publishQuietly', 'compose', 'copyText'],
  'aimeat-webmcp': ['exposeAppTools', 'register'],
  'aimeat-tunnel': ['connect', 'create', 'sendRequest'],
  'aimeat-social': ['createBoard', 'post', 'posts', 'getPost', 'react', 'unreact', 'reply', 'updatePost', 'setRules', 'subscribe', 'unsubscribe'],
  'aimeat-ai': ['complete', 'completeJson', 'stream', 'image', 'speak', 'transcribe', 'embed', 'models', 'fn', 'disclose', 'chatNotice', 'declare', 'start', 'waitFor'],
  'aimeat-decide': ['yesNo', 'pickOne', 'scale', 'ask', 'gate', 'questionSet', 'rule', 'decisions', 'review'],
  'aimeat-refinery': ['rowIdOf', 'definition', 'saveDefinition', 'start', 'status', 'rows', 'move', 'update', 'teach', 'schedule', 'unschedule'],
  'aimeat-datapackage': ['create', 'parseTable', 'inferSchema', 'publish', 'versions', 'open', 'rows', 'urlFor', 'exportAs'],
  'aimeat-workflows': ['get', 'save', 'remove', 'blueprint', 'run', 'runs', 'getRun', 'cancel', 'answer', 'watchRun'],
  'aimeat-webhook': ['send', 'read', 'words', 'allowHost'],
  'aimeat-connect': ['capabilities', 'start', 'attach', 'revoke', 'publish', 'history', 'setClient', 'removeClient', 'panel'],
  'aimeat-intake': ['getForm', 'fields', 'submit', 'defineForm', 'deleteForm', 'submitPath'],
  'aimeat-labels': ['get', 'set', 'review', 'policy', 'audit', 'list', 'scan', 'except', 'withdrawException', 'warningOf', 'renderWarning', 'isClassified'],
  'aimeat-validate': ['compile', 'check', 'hint', 'addFormat', 'lang'],
  'aimeat-datafile': ['saveJson', 'saveCsv', 'toJson', 'toCsv', 'pick', 'read', 'parse', 'preview'],
  'aimeat-picture': ['pick', 'shrink', 'store', 'take', 'preview', 'revoke'],
  'aimeat-tour': ['tour', 'readTourBlock', 'start', 'point', 'setLang'],
  'aimeat-parties': ['signUp', 'signIn', 'fetch', 'get', 'set', 'remove'],
  'aimeat-app-space': ['get', 'set', 'remove', 'list', 'fileUrl', 'upload', 'files', 'removeFile', 'onChange', 'rows'],
  'aimeat-rows': ['append', 'read', 'stats'],
  'aimeat-offline': ['copy', 'queue'],
  'aimeat-embed': ['mount', 'revoke'],
  'aimeat-calendar': ['normalize', 'occurrences', 'overlaps', 'freeSlots', 'toInstant', 'fromInstant', 'week', 'toICS', 'fromICS'],
  'aimeat-print': ['preview', 'prepare', 'registerTemplate'],
  'aimeat-living': ['mount', 'validate', 'describe', 'chain', 'read'],
  'aimeat-prompt': ['card', 'extractJson'],
  'aimeat-phaser': ['game', 'theme', 'pack', 'preloadPack', 'fromLibrary', 'juice', 'mobile', 'levelEditor', 'parseMap', 'saves', 'controls', 'platformer', 'actor', 'brain', 'boss'],
  'aimeat-game': ['menu', 'screen', 'modal', 'toast', 'confirm', 'meter', 'scoreBreakdown', 'leaderboard', 'money', 'morsels', 'isMoneyCurrency', 'el', 'append', '$', '$$', 'clear', 'uid', 'busy', 'whileBusy', 'guardButtons'],
  'aimeat-ui-viewers': ['DataTable', 'Grid', 'List', 'Gallery', 'Carousel', 'Timeline'],
  'aimeat-ui-forms': ['FormGroup', 'Input', 'Select', 'Checkbox', 'Radio', 'Textarea'],
  'aimeat-ui-layout': ['MainDetail', 'Split', 'DashboardGrid', 'Stacked', 'HolyGrail', 'Header', 'Footer', 'Portrait', 'Landscape', 'Fibonacci'],
  'aimeat-ui-nav': ['Tabs', 'BottomNav', 'Sidebar', 'Breadcrumbs', 'BurgerMenu'],
  'aimeat-ui-dialogs': ['Confirm', 'Modal', 'toast', 'Alert', 'ContextMenu', 'Dropdown'],
  'aimeat-charts': ['ChartBuilder', 'ChartPanel'],
  'aimeat-canvas': ['DrawingCanvas', 'setTool', 'setColor', 'setLineWidth'],
  'aimeat-surface': ['create', 'registerSource', 'compose', 'resolve', 'renderBody', 'reshape', 'writeBrief', 'refine'],
  'aimeat-input': ['on', 'pad', 'claimFor', 'haptic'],
  'aimeat-viewport': ['create', 'setCamera', 'fit', 'centerOn', 'clientToWorld', 'worldToClient', 'setMode'],
  'aimeat-flow': ['create', 'addNode', 'connect', 'addChild', 'save', 'load'],
  'aimeat-dag': ['setNodeState', 'zoomTo', 'select', 'layout'],
  'aimeat-ui-motion': ['countUp', 'statTiles', 'skeleton', 'staggerIn', 'viewTransition', 'pulse', 'glow', 'highlightRow', 'confettiTick'],
  'aimeat-i18n': ['init', 't', 'setLocale', 'apply', 'LanguageSwitcher', 'use', 'number', 'date', 'money', 'morsels'],
  'aimeat-vocab': ['search', 'concept', 'scheme'],
};

const esc = (s: string) => s.replace(/[$]/g, '\\$');
const named = (doc: string, name: string) => new RegExp('(^|[^\\w$])' + esc(name) + '\\(').test(doc);
const namedWithArgs = (doc: string, name: string) => new RegExp('(^|[^\\w$])' + esc(name) + '\\((?!\\))').test(doc);

/** A callable stand-in for any browser object: every property, call and construction answers another. */
function standIn(): unknown {
  const fn = function () { return standIn(); };
  return new Proxy(fn, {
    get(_t, p) {
      if (p === Symbol.toPrimitive) return () => '';
      if (p === 'then') return undefined;
      if (p === Symbol.iterator) return function* () { /* empty */ };
      if (p === 'length') return 0;
      return standIn();
    },
    set() { return true; },
    has() { return true; },
    construct() { return standIn() as object; },
    apply() { return standIn(); },
  });
}

/** Runs one served library file and answers the object it attached at the pack's apiSurface path. */
function loadSurface(file: string, surface: string): Record<string, unknown> {
  const quiet = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
  const sandbox: Record<string, unknown> = {
    console: quiet, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    URL, URLSearchParams, TextEncoder, TextDecoder, structuredClone, queueMicrotask,
  };
  for (const g of ['navigator', 'localStorage', 'sessionStorage', 'customElements', 'HTMLElement', 'matchMedia',
    'addEventListener', 'removeEventListener', 'dispatchEvent', 'CustomEvent', 'Event', 'fetch', 'MutationObserver',
    'ResizeObserver', 'IntersectionObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle',
    'history', 'performance', 'crypto', 'indexedDB', 'AudioContext', 'Image', 'Blob', 'FileReader', 'WebSocket',
    'BroadcastChannel', 'screen', 'Phaser']) sandbox[g] = standIn();
  sandbox.location = new URL('https://node.example/app/');
  sandbox.document = new Proxy(standIn() as object, {
    get(t, p) {
      if (p === 'currentScript') return { src: 'https://node.example/v1/libs/x.js', dataset: {}, getAttribute: () => null };
      if (p === 'baseURI' || p === 'URL') return 'https://node.example/app/';
      return (t as Record<string | symbol, unknown>)[p];
    },
  });
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(file, 'utf8'), sandbox, { filename: file });
  let obj: unknown = sandbox;
  for (const part of surface.split('.')) obj = (obj as Record<string, unknown> | undefined)?.[part];
  if (!obj || typeof obj !== 'object') throw new Error(`${file} attached nothing at ${surface}`);
  return obj as Record<string, unknown>;
}

/** The function names an object exposes, one level of plain nested objects included. Getters are values. */
function exportedCalls(obj: Record<string, unknown>): string[] {
  const out: string[] = [];
  const walk = (o: Record<string, unknown>, depth: number) => {
    for (const key of Object.keys(o)) {
      const d = Object.getOwnPropertyDescriptor(o, key);
      if (!d || d.get || key.startsWith('_')) continue;
      const v = d.value;
      if (typeof v === 'function') out.push(key);
      else if (depth === 0 && v && typeof v === 'object' && !Array.isArray(v)
        && Object.getPrototypeOf(v) === Object.prototype) walk(v as Record<string, unknown>, 1);
    }
  };
  walk(obj, 0);
  return [...new Set(out)];
}

function sourceOf(pack: LibraryPack): string | null {
  if (pack.kind === 'sdk') {
    const file = join(root, 'src/static/sdk-libs/dist', pack.url.split('/').pop()!);
    return existsSync(file) ? file : null;
  }
  if (pack.kind === 'cortex') {
    const file = join(root, 'public/cortex-bundled', pack.id + '.js');
    return existsSync(file) ? file : null;
  }
  return null;
}

const PACKS = getLibraryPacks().filter((p) => (p.kind === 'sdk' || p.kind === 'cortex') && !KIT_PACKS[p.id]);

describe('every exported call is named in its library guide', () => {
  for (const pack of PACKS) {
    const file = sourceOf(pack);
    if (!file) continue;
    // The agent face library is announced as AIMEATAgentFace but attaches AIMEAT.agentface.
    const surface = pack.id === 'aimeat-agentface' ? 'AIMEAT.agentface' : (pack.apiSurface || '').split(/[\s,]/)[0];
    it(`${pack.id}: each function at ${surface} appears as name( in the aiDoc`, () => {
      const skip = new Set([...(NOT_CALLS['*'] ?? []), ...(NOT_CALLS[pack.id] ?? [])]);
      const calls = exportedCalls(loadSurface(file, surface)).filter((n) => !skip.has(n));
      expect(calls.length, 'the library exported no calls').toBeGreaterThan(0);
      const missing = calls.filter((n) => !named(pack.aiDoc, n));
      expect(missing, `${pack.id}'s aiDoc does not name these calls with ( `).toEqual([]);
    });
  }
});

// A pack's `example` is what the need search hands an AI to start from (services/appdev/library-need.ts),
// so every call in it must be one the served bundle has. An example that names a call the library
// does not export is copied into an app and fails on its first run.
describe('every smallest working example calls only what its library exports', () => {
  const withExample = PACKS.filter((p) => p.example && sourceOf(p));
  it('every library that an app chooses has one', () => {
    // A library with no trigger words is never offered to a builder (the need search and the need
    // table both leave it out), so it may stand without an example. Every other one has it.
    const without = PACKS.filter((p) => p.status !== 'deprecated' && p.interviewTriggers.length > 0 && !p.example).map((p) => p.id);
    expect(without, 'these libraries are offered to a builder with no example to start from').toEqual([]);
  });
  for (const pack of withExample) {
    it(`${pack.id}: ${pack.example!.slice(0, 60)}`, () => {
      expect(pack.example, 'an example is one line with no backtick').not.toMatch(/[`\n]/);
      // A call is written with its whole path (AIMEAT.ui.viewers.DataTable(), and every step of the
      // path must be there: the last one a function, or a class a `new` in front of it builds.
      const calls = [...pack.example!.matchAll(/\bAIMEAT((?:\.[A-Za-z_$][\w$]*)+)\s*\(/g)].map((m) => m[1].slice(1).split('.'));
      expect(calls.length, 'the example calls nothing of AIMEAT').toBeGreaterThan(0);
      for (const path of calls) {
        let at: unknown = loadSurface(sourceOf(pack)!, `AIMEAT.${path[0]}`);
        for (const step of path.slice(1)) at = (at as Record<string, unknown> | undefined)?.[step];
        expect(typeof at, `AIMEAT.${path.join('.')} is not a function of ${pack.id}`).toBe('function');
      }
    });
  }
});

// Until 2026-12-19 the shared clipboard write was reached only through AIMEAT.agentface, and 70 of
// the 76 published apps that copied to the clipboard wrote their own.
describe('any one library puts the shared helpers on the page', () => {
  for (const id of ['aimeat-auth', 'aimeat-data', 'aimeat-print', 'aimeat-markdown']) {
    it(`${id} alone gives AIMEAT.copyText and AIMEAT.escapeHtml`, () => {
      const ns = loadSurface(sourceOf(getLibraryPacks().find((p) => p.id === id)!)!, 'AIMEAT');
      expect(typeof ns.copyText, 'AIMEAT.copyText').toBe('function');
      expect(typeof ns.escapeHtml, 'AIMEAT.escapeHtml').toBe('function');
    });
  }
  it('the sign-in library\'s guide names the copy call with its argument', () => {
    expect(getLibraryPacks().find((p) => p.id === 'aimeat-auth')!.aiDoc).toContain('AIMEAT.copyText(text)');
  });
});

describe('the main calls of each guide carry their arguments', () => {
  const byId = new Map(getLibraryPacks().map((p) => [p.id, p]));
  for (const [id, names] of Object.entries(MAIN_CALLS)) {
    it(`${id}: ${names.length} calls written as name(arguments)`, () => {
      const pack = byId.get(id);
      expect(pack, `no library pack ${id}`).toBeDefined();
      const bare = names.filter((n) => !namedWithArgs(pack!.aiDoc, n));
      expect(bare, `${id}'s aiDoc names these calls without arguments`).toEqual([]);
    });
  }

  it('every SDK and cortex pack outside the UI kits has a main-call list', () => {
    const without = PACKS.filter((p) => !MAIN_CALLS[p.id] && sourceOf(p)).map((p) => p.id);
    expect(without).toEqual([]);
  });
});
