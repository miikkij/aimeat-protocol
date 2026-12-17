/**
 * @file test/unit/siem-formats.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes a security event leaves the node in (services/node-admin/siem-formats.ts):
 *   a finding of the usage watch is an OCSF 1.9.0 Detection Finding with its ATT&CK technique and
 *   sub-technique, an ECS 9.4.0 alert with rule and threat fields, and a CEF line with the ids in cs2;
 *   a shortened network never lands in a field that takes one address; CEF escapes its separators;
 *   a refusal is an OCSF API Activity that failed and an ECS authentication event that was denied.
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 4).
 */
import { describe, it, expect } from 'vitest';
import { cefLine, ecsEvent, formatEvent, ocsfEvent, siemFormatOf } from '../../src/services/node-admin/siem-formats.js';

const finding = {
  kind: 'finding', at: '2026-12-17T12:00:00.000Z', node: 'test-node',
  fields: {
    act: 'new', id: 'uwf-20261217-abc', rule: 'uw-password-guessing', finding_kind: 1, title: 'Password guessing',
    class: 'attack', severity: 'high', mode: 'shadow', status: 'open', actor: '', account: '', source: '198.51.100.0/24',
    reason: '9 wrong passwords in 10 minutes from one network | a=b', count: 9, window_s: 600, threshold: 8,
    first_at: '2026-12-17T11:55:00.000Z', last_at: '2026-12-17T12:00:00.000Z', attack: 'T1110.001,T1078',
  },
};
const refusal = {
  kind: 'refusal', at: '2026-12-17T12:00:00.000Z', node: 'test-node',
  fields: { status: 401, code: 'AUTH_REQUIRED', method: 'GET', path: '/v1/memory', ip: '198.51.100.7', ua: 'curl/8' },
};

describe('siem formats', () => {
  it('a finding is an OCSF Detection Finding with its ATT&CK ids', () => {
    const o = ocsfEvent(finding) as any;
    expect(o).toMatchObject({ class_uid: 2004, category_uid: 2, activity_id: 1, type_uid: 200401, severity_id: 4, status_id: 1 });
    expect(o.metadata.version).toBe('1.9.0');
    expect(o.finding_info).toMatchObject({ uid: 'uwf-20261217-abc', title: 'Password guessing', analytic: { uid: 'uw-password-guessing', type_id: 1 }, related_events_count: 9 });
    expect(o.finding_info.attacks).toEqual([
      { version: 'v20', technique: { uid: 'T1110' }, sub_technique: { uid: 'T1110.001' } },
      { version: 'v20', technique: { uid: 'T1078' } },
    ]);
    // A /24 network is not one address: no src_endpoint.ip, the network rides in unmapped.
    expect(o.src_endpoint).toBeUndefined();
    expect(o.unmapped.source).toBe('198.51.100.0/24');
  });

  it('a confirmed finding closes, a dismissed one is suppressed', () => {
    const c = ocsfEvent({ ...finding, fields: { ...finding.fields, act: 'confirmed', status: 'confirmed' } }) as any;
    expect([c.activity_id, c.type_uid, c.status_id]).toEqual([3, 200403, 2]);
    const d = ocsfEvent({ ...finding, fields: { ...finding.fields, act: 'dismissed', status: 'dismissed' } }) as any;
    expect(d.status_id).toBe(3);
  });

  it('a finding is an ECS alert with rule and threat fields', () => {
    const e = ecsEvent(finding) as any;
    expect(e.ecs.version).toBe('9.4.0');
    expect(e.event).toMatchObject({ kind: 'alert', category: ['intrusion_detection'], dataset: 'aimeat.finding', severity: 4, id: 'uwf-20261217-abc' });
    expect(e.rule).toMatchObject({ id: 'uw-password-guessing', name: 'Password guessing', category: 'attack' });
    expect(e.threat).toEqual({ framework: 'MITRE ATT&CK', technique: { id: ['T1110', 'T1078'], subtechnique: { id: ['T1110.001'] } } });
    expect(e.source).toEqual({ address: '198.51.100.0/24' });
  });

  it('a finding is one CEF line with its ids in cs2 and its separators escaped', () => {
    const line = cefLine(finding);
    expect(line.startsWith('CEF:0|AIMEAT|AIMEAT node|')).toBe(true);
    const header = line.split(/(?<!\\)\|/);
    expect(header.slice(4, 7)).toEqual(['uw-password-guessing', 'Password guessing', '8']);
    expect(line).toContain('cs2Label=attack cs2=T1110.001,T1078');
    expect(line).toContain('cs6Label=source_network cs6=198.51.100.0/24');
    expect(line).not.toMatch(/ src=/);
    // `=` in a value is escaped, a pipe in an extension value is not a separator.
    expect(line).toContain('a\\=b');
    expect(line.includes('\n')).toBe(false);
  });

  it('a whole address lands in the address fields', () => {
    const one = { ...finding, fields: { ...finding.fields, source: '198.51.100.7/32' } };
    expect((ocsfEvent(one) as any).src_endpoint).toEqual({ ip: '198.51.100.7' });
    expect((ecsEvent(one) as any).source).toEqual({ address: '198.51.100.7/32', ip: '198.51.100.7' });
    expect(cefLine(one)).toContain(' src=198.51.100.7');
  });

  it('a refusal is a failed API Activity, a denied authentication event, and a CEF failure', () => {
    const o = ocsfEvent(refusal) as any;
    expect(o).toMatchObject({ class_uid: 6003, status_id: 2, status_code: '401', src_endpoint: { ip: '198.51.100.7' } });
    expect(o.http_request).toEqual({ http_method: 'GET', url: { path: '/v1/memory' }, user_agent: 'curl/8' });
    const e = ecsEvent(refusal) as any;
    expect(e.event).toMatchObject({ kind: 'event', category: ['authentication'], type: ['denied'], outcome: 'failure' });
    expect(e.http.response.status_code).toBe(401);
    expect(cefLine(refusal)).toMatch(/\|refusal:AUTH_REQUIRED\|Refused 401 AUTH_REQUIRED GET \/v1\/memory\|5\|.*request=\/v1\/memory requestMethod=GET/);
  });

  it('the node\'s own shape is the event as before, and an unknown word is the node\'s own', () => {
    expect(formatEvent(refusal, 'aimeat')).toEqual({ kind: 'refusal', node: 'test-node', at: refusal.at, ...refusal.fields });
    expect(siemFormatOf('ocsf')).toBe('ocsf');
    expect(siemFormatOf('xml')).toBe('aimeat');
    expect(siemFormatOf(undefined)).toBe('aimeat');
  });
});
