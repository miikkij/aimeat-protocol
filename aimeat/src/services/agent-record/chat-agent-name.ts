/**
 * @file src/services/agent-record/chat-agent-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name of the person's built-in chat agent (`chat#<owner>@<node>`). It has a file of
 *   its own, with no imports, because the AI call path, the home page and the key coverage only compare
 *   an agent's name with it: taking it from chat/agent.ts, which creates the agent and mints its token,
 *   made a run-time import cycle.
 * @structure CHAT_AGENT_NAME
 * @usage import { CHAT_AGENT_NAME } from './chat-agent-name.js';
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: moved from chat/agent.ts.
 */

/** The agent's name component. One place, because it appears in a GAII, a UI and a log line. */
export const CHAT_AGENT_NAME = 'chat';
