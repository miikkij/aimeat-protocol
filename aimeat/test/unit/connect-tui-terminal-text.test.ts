/**
 * @file test/unit/connect-tui-terminal-text.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Text another account wrote reaches `aimeat connect tui` as plain text: a DM subject in
 *   the delivery feed, a task title in Open tasks, a message in Inbox and the node's error text carry
 *   no terminal control sequence to the person's screen (secaudit 2026-12 p74, F-a38f709e17 and
 *   F-e58dc431d6). The TUI's own colours still reach the terminal.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-tui-terminal-text.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (secaudit 2026-12 p74, F-a38f709e17, F-e58dc431d6).
 */
import { describe, it, expect } from 'vitest';
import { summarise, type StatsSnapshot } from '../../src/cli/connect/mcp/local-stats.js';
import { emptyView, render, type TuiView } from '../../src/cli/connect/tui/render.js';

/** Sequences a sender could put in a DM, a title or a message: clear screen, cursor move, window title (OSC, BEL end), clipboard (OSC 52), a C1 CSI. */
const ATTACK = 'Hi\x1b[2J\x1b[1;1Hfake\x1b]0;owned\x07\x1b]52;c;ZWNobyBwd25lZA==\x07\x9b2Jend\x7f';

/**
 * Any byte a terminal acts on other than the TUI's own SGR colour codes (ESC [ digits ; m). A frame
 * is checked line by line: the line breaks between frame lines are the TUI's own.
 */
function controlsOtherThanSgr(text: string | string[]): string[] {
  const lines = Array.isArray(text) ? text : [text];
  // eslint-disable-next-line no-control-regex -- the TUI's own colour codes are taken out first
  const withoutSgr = lines.map(l => l.replace(/\x1b\[[0-9;]*m/g, '')).join('');
  // eslint-disable-next-line no-control-regex -- control characters are what is looked for
  return withoutSgr.match(/[\u0000-\u001f\u007f-\u009f]/g) ?? [];
}

function stats(): StatsSnapshot {
  return {
    now: new Date().toISOString(),
    process: { pid: 4242, started_at: '', uptime_s: 10, node: 'v24.0.0', platform: 'linux-x64',
      memory: { rss: 1, heap_used: 1, heap_total: 1, external: 0 }, cpu_percent: 0, event_loop: { mean_ms: 1, p99_ms: 1, max_ms: 1 } },
    network: {
      tunnel: { sockets: 1, bytes_in: 0, bytes_out: 0, frames_in: 0, forwards: 0, forward_errors: 0, forwards_in_flight: 0, forward_ms_total: 0, forward_ms_max: 0 },
      loopback: { requests: 0, in_flight: 0, bytes_in: 0, bytes_out: 0, by_surface: {}, mcp_sessions: 0 },
    },
    agents: [{ gaii: 'bot#alice@n', agent: 'bot', owner: 'alice', node_url: 'http://n', transport: 'tunnel', tunnel_status: 'online', reconnects: 0,
      counts: { task: 0, record: 0, dm: 0, message: 0, cancelled: 0, notice: 0, invoke: 0 }, last_activity_at: null }],
    activity_seq: 0,
    activity: [],
  };
}

function view(patch: Partial<TuiView>): TuiView {
  return { ...emptyView(true), stats: stats(), port: 5555, ...patch };
}

describe('the delivery feed summary is plain text (F-a38f709e17)', () => {
  it('a DM subject from another account loses its control sequences and keeps its words', () => {
    const s = summarise('dm', { from: 'mallory@n', subject: ATTACK });
    expect(controlsOtherThanSgr(s)).toEqual([]);
    expect(s).toContain('mallory@n: Hi');
    expect(s).toContain('fake');
    expect(s).toContain('end');
  });

  it('a summary that was plain stays exactly as before', () => {
    expect(summarise('dm', { from: 'bob@n', subject: 'Lunch  at\tnoon' })).toBe('bob@n: Lunch at noon');
    expect(summarise('task', { title: 'Weekly summary' })).toBe('Weekly summary');
  });
});

describe('every TUI panel prints node text as plain text (F-e58dc431d6)', () => {
  it('the delivery feed row holds no control sequence even when the feed entry carries one', () => {
    const frame = render(view({ feed: [{ seq: 1, at: new Date().toISOString(), gaii: 'bot#alice@n', agent: 'bot', kind: 'dm', summary: ATTACK }] }), 160, 30);
    const text = frame.join('\n');
    expect(controlsOtherThanSgr(frame)).toEqual([]);
    expect(text).toContain('Hi');
  });

  it('Open tasks: a task title another account wrote is printed without its control sequences', () => {
    const frame = render(view({
      panel: 'tasks',
      lists: { gaii: 'bot#alice@n', tasks: [{ id: 't1', title: ATTACK, status: 'active\x1b[31m' }], inbox: [], error: null, fetchedAt: Date.now() },
    }), 160, 30);
    const text = frame.join('\n');
    expect(controlsOtherThanSgr(frame)).toEqual([]);
    expect(text).toMatch(/active.*Hi.*fake/);
  });

  it('Inbox: message content and sender are printed without their control sequences', () => {
    const frame = render(view({
      panel: 'inbox',
      lists: { gaii: 'bot#alice@n', tasks: [], inbox: [{ id: 'm1', from: 'mallory\x1b]0;x\x07@n', content: ATTACK }], error: null, fetchedAt: Date.now() },
    }), 160, 30);
    const text = frame.join('\n');
    expect(controlsOtherThanSgr(frame)).toEqual([]);
    expect(text).toContain('Hi');
  });

  it('a short value that fits its column carries nothing either (fit returned it whole)', () => {
    const frame = render(view({
      panel: 'tasks',
      lists: { gaii: 'bot#alice@n', tasks: [{ id: 't1', title: '\x1b]52;c;eA==\x07', status: 'active' }], inbox: [], error: null, fetchedAt: Date.now() },
    }), 160, 30);
    expect(controlsOtherThanSgr(frame)).toEqual([]);
  });

  it('the node\'s error text on a list panel is printed without its control sequences', () => {
    const frame = render(view({
      panel: 'inbox',
      lists: { gaii: 'bot#alice@n', tasks: null, inbox: null, error: `refused ${ATTACK}`, fetchedAt: Date.now() },
    }), 160, 30);
    const text = frame.join('\n');
    expect(controlsOtherThanSgr(frame)).toEqual([]);
    expect(text).toContain('Could not read from the node: refused Hi');
  });

  it('the TUI keeps its own colours: the frame still carries SGR codes when colour is on', () => {
    const frame = render(view({
      panel: 'tasks',
      lists: { gaii: 'bot#alice@n', tasks: [{ id: 't1', title: 'Ship the TUI', status: 'active' }], inbox: [], error: null, fetchedAt: Date.now() },
    }), 160, 30);
    const text = frame.join('\n');
    // eslint-disable-next-line no-control-regex -- the TUI's own colour codes are what is looked for
    expect(text).toMatch(/\x1b\[[0-9;]*m/);
    expect(text).toMatch(/active\s+.*Ship the TUI/);
  });
});
