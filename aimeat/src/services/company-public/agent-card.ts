/**
 * @file src/services/company-public/agent-card.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's public agent as an A2A Agent Card and the JSON-RPC interface the card
 *   names. The card says what the company's public facts say, and the interface answers any message
 *   with those facts: one text part (the same text llms.txt serves) and one data part (the facts as
 *   JSON). No model is called, nothing is stored, and the caller's message is not read beyond being
 *   well formed. It offers no task, no stream and no tool: booking is the REST route the card links
 *   to, which has its own limits and its own confirmation by email.
 *
 *   Modelled on the node's directory card (services/a2a/directory.ts), which answers a message with
 *   its list for the same reason: A2A 1.0 requires an interface, and one that answers is a card a
 *   validator and a caller can both use.
 * @structure companyLinks · companyAgentCard · CompanyFactsA2AHandler
 * @usage res.json(companyAgentCard(deps, facts, bookingOffered));
 * @version-history
 *   2026-12-27 — An address loses its trailing slashes in one pass (CodeQL js/polynomial-redos).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import {
  Role, type AgentCard, type Message, type Task, type SendMessageRequest, type ListTasksResponse, type StreamResponse,
  type TaskPushNotificationConfig, type ListTaskPushNotificationConfigsResponse, A2A_PROTOCOL_VERSION,
} from '@a2a-js/sdk';
import type { A2ARequestHandler } from '@a2a-js/sdk/server';
import { JsonRpcTaskNotFoundError, JsonRpcRequestMalformedError, JsonRpcUnsupportedOperationError } from '@a2a-js/sdk/errors';
import { randomUUID } from 'node:crypto';
import { stripTrailingSlashes } from '../../utils/url-validator.js';
import { factsAsText, type CompanyFacts, type CompanyPublicDeps } from './facts.js';

/** The A2A version nearly every client speaks today; the SDK's compat layer answers it. */
const A2A_LEGACY_VERSION = '0.3';

export interface CompanyLinks { facts: string; slots: string; book: string; a2a: string; card: string; llms: string }

/** The addresses of one company's public agent on this node. */
export function companyLinks(deps: CompanyPublicDeps, slug: string): CompanyLinks {
  const root = `${stripTrailingSlashes(deps.config.baseUrl)}/v1/public/companies/${encodeURIComponent(slug)}`;
  return { facts: root, slots: `${root}/slots`, book: `${root}/bookings`, a2a: `${root}/a2a`, card: `${root}/agent-card.json`, llms: `${root}/llms.txt` };
}

export type CompanyCard = AgentCard & { protocol: 'a2a'; node: string; company: { slug: string; facts: string; llms: string; booking: string | null } };

/** The company's facts as an A2A 1.0 Agent Card: one interface, JSON in and out, nothing streamed. */
export function companyAgentCard(deps: CompanyPublicDeps, facts: CompanyFacts, bookingOffered: boolean): CompanyCard {
  const links = companyLinks(deps, facts.slug);
  const io = { inputModes: ['text/plain', 'application/json'], outputModes: ['text/plain', 'application/json'], securityRequirements: [] };
  return {
    name: facts.name,
    description: facts.description ?? `Public facts of ${facts.name}: opening hours, services and prices. Send any message and the answer is the facts.`,
    protocol: 'a2a',
    node: deps.config.nodeId,
    version: '1.0.0',
    supportedInterfaces: [
      { url: links.a2a, protocolBinding: 'JSONRPC', tenant: '', protocolVersion: A2A_PROTOCOL_VERSION },
      { url: links.a2a, protocolBinding: 'JSONRPC', tenant: '', protocolVersion: A2A_LEGACY_VERSION },
    ],
    provider: { url: facts.contact?.website ?? links.facts, organization: facts.name },
    capabilities: { streaming: false, pushNotifications: false, extensions: [], extendedAgentCard: false },
    securitySchemes: {},
    securityRequirements: [],
    defaultInputModes: io.inputModes,
    defaultOutputModes: io.outputModes,
    skills: [
      {
        id: 'public-facts', name: 'Opening hours, services and prices',
        description: `Answers with what ${facts.name} tells anyone: opening hours in ${facts.time_zone}, services, prices and contact details. The answer is the owner's own record, not a model's text. The same facts as JSON: GET ${links.facts}.`,
        tags: ['company', 'opening-hours', 'prices'], examples: ['When are you open on Saturday?', 'What does it cost?'], ...io,
      },
      ...(bookingOffered ? [{
        id: 'booking', name: 'Book a time',
        description: `Free times: GET ${links.slots}?service=<service id>&from=<YYYY-MM-DD>&to=<YYYY-MM-DD>. Book: POST ${links.book} with service_id, start, name and email. The person confirms through a link sent to that email. This interface does not book; the two addresses do.`,
        tags: ['booking', 'appointment'], examples: ['Book a haircut for Tuesday morning.'], ...io,
      }] : []),
    ],
    signatures: [],
    company: { slug: facts.slug, facts: links.facts, llms: links.llms, booking: bookingOffered ? links.book : null },
  };
}

/**
 * The company card's JSON-RPC handler. SendMessage answers with one message; everything about
 * tasks answers "no such task", and streaming and push are refused.
 */
export class CompanyFactsA2AHandler implements A2ARequestHandler {
  constructor(private readonly card: CompanyCard, private readonly facts: CompanyFacts, private readonly links: CompanyLinks) {}

  async getAgentCard(): Promise<AgentCard> { return this.card; }
  async getAuthenticatedExtendedAgentCard(): Promise<AgentCard> { return this.card; }

  async sendMessage(params: SendMessageRequest): Promise<Message | Task> {
    if (!params.message || params.message.parts.length === 0) {
      throw new JsonRpcRequestMalformedError({ message: 'A message with at least one part is required.' });
    }
    const text = factsAsText(this.facts, { facts: this.links.facts, slots: this.links.slots, book: this.links.book });
    return {
      messageId: randomUUID(),
      contextId: params.message.contextId || randomUUID(),
      taskId: '',
      role: Role.ROLE_AGENT,
      parts: [
        { content: { $case: 'text', value: text }, metadata: undefined, filename: '', mediaType: 'text/plain' },
        { content: { $case: 'data', value: { company: this.facts } }, metadata: undefined, filename: '', mediaType: 'application/json' },
      ],
      metadata: undefined,
      extensions: [],
      referenceTaskIds: [],
    };
  }

  private noTask(): never { throw new JsonRpcTaskNotFoundError({ message: 'This agent answers with a message and keeps no tasks.' }); }
  private unsupported(what: string): never { throw new JsonRpcUnsupportedOperationError({ message: `This agent ${what}. Use SendMessage.` }); }

  async getTask(): Promise<Task> { return this.noTask(); }
  async cancelTask(): Promise<Task> { return this.noTask(); }
  async listTasks(): Promise<ListTasksResponse> { return { tasks: [], nextPageToken: '', pageSize: 0, totalSize: 0 }; }
  // eslint-disable-next-line require-yield
  async *sendMessageStream(): AsyncGenerator<StreamResponse, void, undefined> { this.unsupported('does not stream'); }
  // eslint-disable-next-line require-yield
  async *resubscribe(): AsyncGenerator<StreamResponse, void, undefined> { this.unsupported('does not stream'); }
  async createTaskPushNotificationConfig(): Promise<TaskPushNotificationConfig> { return this.unsupported('keeps no tasks to notify about'); }
  async getTaskPushNotificationConfig(): Promise<TaskPushNotificationConfig> { return this.unsupported('keeps no tasks to notify about'); }
  async listTaskPushNotificationConfigs(): Promise<ListTaskPushNotificationConfigsResponse> { return this.unsupported('keeps no tasks to notify about'); }
  async deleteTaskPushNotificationConfig(): Promise<void> { this.unsupported('keeps no tasks to notify about'); }
}
