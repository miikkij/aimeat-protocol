/**
 * @file test/helpers/mcp-listen.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Open an MCP 2026-07-28 `subscriptions/listen` stream on a test node with a bearer, as a
 *   client does, and read whether and how the node ends it. Used by the suites that prove a credential
 *   cut closes an agent's open MCP streams (coherence C4).
 * @usage
 *   const s = await openListenStream(BASE, token);
 *   await s.ended(3000);   // true when the node ended the stream within 3 s
 *   await s.cancel();
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-15 — Initial (coherence C4).
 */

const MODERN = '2026-07-28';
const decoder = new TextDecoder();

export interface ListenStream {
  /** Everything the stream sent so far. */
  readonly text: string;
  /** Whether the node ended the stream within `ms`. */
  ended(ms: number): Promise<boolean>;
  cancel(): Promise<void>;
}

/** Open one listen stream and wait for its acknowledgement; throws with the answer when it is refused. */
export async function openListenStream(base: string, token: string): Promise<ListenStream> {
  const res = await fetch(`${base}/v1/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
      'MCP-Protocol-Version': MODERN, 'Mcp-Method': 'subscriptions/listen',
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'subscriptions/listen',
      params: {
        notifications: { toolsListChanged: true },
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN,
          'io.modelcontextprotocol/clientCapabilities': {},
          'io.modelcontextprotocol/clientInfo': { name: 'e2e-listen', version: '1.0.0' },
        },
      },
    }),
  });
  if (res.status !== 200) throw new Error(`listen answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const reader = res.body!.getReader();
  let text = '';
  let done = false;
  const deadline = Date.now() + 10_000;
  while (!text.includes('notifications/subscriptions/acknowledged')) {
    if (Date.now() > deadline) throw new Error(`no acknowledgement: ${text.slice(0, 300)}`);
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`the stream ended before its acknowledgement: ${text.slice(0, 300)}`);
    text += decoder.decode(chunk.value, { stream: true });
  }
  // One read in flight at a time, kept across waits, so no frame is dropped.
  let pending: ReturnType<typeof reader.read> | null = null;
  return {
    get text() { return text; },
    async ended(ms: number): Promise<boolean> {
      if (done) return true;
      const until = Date.now() + ms;
      while (Date.now() < until) {
        pending ??= reader.read();
        const chunk = await Promise.race([pending, new Promise<'wait'>(r => setTimeout(() => r('wait'), Math.max(1, until - Date.now())))]);
        if (chunk === 'wait') break;
        pending = null;
        if (chunk.done) { done = true; return true; }
        text += decoder.decode(chunk.value, { stream: true });
      }
      return false;
    },
    cancel: () => reader.cancel().catch(() => undefined),
  };
}
