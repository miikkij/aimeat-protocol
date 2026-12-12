/**
 * @file public/views/agents-hub/hub-work.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one open agent has done, read once for the conversation and the panel beside it
 *   (hub-agent.js, hub-panel.js), so the two never ask the node twice or disagree:
 *
 *   - a worker: its newest tasks (GET /v1/agents/:name/tasks) and, when its definition wakes on a
 *     message, the messages between the person and it (GET /v1/agents/:name/messages);
 *   - your AI: the node's own record of what it changed for the person in the last 24 hours
 *     (GET /v1/build-with-you/trail?actor=), the read-only calls left out.
 *
 *   It reads again when the node's event stream says something changed; nothing polls.
 * @structure useAgentWork(item) → { tasks, messages, trail, reload }
 * @usage const work = useAgentWork(item);
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { listTasks } from '/js/services/agent-tasks.js';
import { listMessages } from '/js/services/agent-messages.js';

/** @param {any} item the open agent's row, or null */
export function useAgentWork(item) {
  const name = item?.name ?? '';
  const isAi = item?.kind === 'ai';
  const hears = item?.hears_messages !== false;
  const [tasks, setTasks] = useState(/** @type {any[]|null} */ (null));
  const [messages, setMessages] = useState(/** @type {any[]} */ ([]));
  const [trail, setTrail] = useState(/** @type {any[]|null} */ (null));

  const reload = useCallback(async () => {
    if (!name) return;
    if (isAi) {
      const out = await apiGet(`/v1/build-with-you/trail?actor=${encodeURIComponent(name)}&limit=40`)
        .catch((err) => { swallowed('agents hub: trail', err); return null; });
      setTrail((out?.data?.entries ?? []).filter((e) => !e.readOnly));
      setTasks([]);
      return;
    }
    const [work, talk] = await Promise.all([
      listTasks(name, { per_page: 20 }).catch((err) => { swallowed('agents hub: tasks', err); return null; }),
      hears ? listMessages(name, { perPage: 30 }).catch((err) => { swallowed('agents hub: messages', err); return null; }) : null,
    ]);
    setTasks(work?.data?.tasks ?? []);
    setMessages(talk?.data?.messages ?? []);
  }, [name, isAi, hears]);

  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => { setTasks(null); setMessages([]); setTrail(null); reloadRef.current(); }, [name]);
  useEffect(() => {
    const handler = () => reloadRef.current();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, []);

  return { tasks, messages, trail, reload };
}

export default useAgentWork;
