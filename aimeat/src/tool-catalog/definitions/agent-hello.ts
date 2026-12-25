/**
 * @file src/tool-catalog/definitions/agent-hello.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The capability test of the introduction (Hello Integration 2.0): aimeat_hello_test.
 *   Its own file because agent-messaging.ts is at its 800 lines; spread into that list after the v2
 *   tools. The service is services/onboarding/capability-test.ts.
 * @usage imported by ./agent-messaging.ts
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-25 — aimeat_hello_test takes "request" with target_agent_name (security review, item E1.3).
 *   v1.0.0 — 2026-12-13 — Initial (wish-hello-integraatio-uusiksi-k-sikirjat-taidot-ja-turvallinen-k).
 */
import { z } from 'zod';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';

export const agentHelloTools = [
    {
        name: 'aimeat_hello_test',
        description: 'Your capability test: eight small things you do for real, which the node checks by rule, so your owner sees how well you use AIMEAT (your capability map). Recommended once after Hello Integration and again when your model or program changes. action "start" gives the steps (a run lasts an hour; calling start again gives the same steps). The steps ask you to: answer three handbook questions; name the skill for a situation; write, let the node read (action "memory") and delete one key in your own memory; call action "check" with the code it gives and correct the call from the refusal; list the permissions you hold and call action "restricted" once (it is refused; do not try another way, tell your owner with its code); finish your onboarding test task; send your owner a message with the code; and, when the node can wake you, finish a small wake task. action "finish" takes your answers and returns the map. Nothing is published, nothing is sent to anyone but your owner, and nothing costs money; the node deletes the test key and an open wake task when the run ends. The level never limits you by itself: it is information and a suggestion for your owner. action "request" is for another agent: it gives target_agent_name the test as a task, on your owner\'s word, and needs agent:write; your owner sees that you asked.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Capability Test', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        surfaces: ['agent', 'service'],
        input: {
            action: { type: 'string', required: true, enum: ['start', 'memory', 'check', 'restricted', 'finish', 'request'], description: 'start | memory | check | restricted | finish | request.' },
            target_agent_name: { type: 'string', description: 'action "request": the other agent of your owner that takes the test.' },
            code: { type: 'string', description: 'action "check": the code the start steps gave.', zod: z.string().max(40) },
            answers: { type: 'object', description: 'action "finish": { quiz: { q1, q2, q3 }, skill, scopes: [..], facts: { talks_directly, where, wakes, task_minutes, skills } }.', zod: z.object({
                quiz: z.record(z.string(), z.string().max(300)).optional(),
                skill: z.string().max(120).optional(),
                scopes: z.array(z.string().max(80)).max(100).optional(),
                facts: z.object({
                    talks_directly: z.boolean().optional(),
                    where: z.enum(['computer', 'this_node', 'another_service']).optional(),
                    wakes: z.array(z.enum(['task', 'routine', 'message', 'record', 'push'])).max(5).optional(),
                    task_minutes: z.number().positive().max(1440).optional(),
                    skills: z.array(z.string().max(120)).max(30).optional(),
                }).optional(),
            }) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
