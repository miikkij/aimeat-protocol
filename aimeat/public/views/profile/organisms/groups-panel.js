/**
 * @file public/views/profile/organisms/groups-panel.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The groups of a shared place: named sets of its members ("Finance supervisors").
 *   A group can be the doer of a step in a workspace workflow: the question goes to every member
 *   of the group who is in the workspace, and the first answer decides. A role and an organisation
 *   unit are both names of groups. Every member reads the groups; a creator or an admin adds a
 *   group, puts members in it, takes them out and deletes it. A group may follow a group of the
 *   identity provider's directory: it says so, its members come from the directory, and it has no
 *   control to add or take out a member. The creator and admins also see how the place follows the
 *   directory (groups-directory-panel.js). One list, read from GET /v1/organisms/:id/groups and
 *   re-read on a live update.
 * @structure OrgGroupsPanel({ org, canManage, showToast, confirm })
 * @usage html`<${OrgGroupsPanel} org=${org} canManage=${canEdit} showToast=${showToast} confirm=${confirm} />`
 * @version-history
 *   v1.1.0 -- 2026-12-05 -- Groups that follow the identity provider's directory: the three ways, the
 *     suggestions, a link when a group is added, "Keep by hand" on a linked group, and a linked group whose
 *     directory group is gone says so.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import * as orgService from '/js/services/organisms.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Action, Actions } from '/components/Action.js';
import { Mark, Marks } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { Select } from '/components/Select.js';
import { TextField } from '/components/TextField.js';
import { Row as Line } from '/components/Layout.js';
import { HelpTip } from '/components/HelpTip.js';
import { GroupsDirectoryPart } from './groups-directory-panel.js';

const html = htm.bind(h);
const G = (key, vars) => t('organisms.groups.' + key, vars);
const slugOf = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
const short = (ghii) => String(ghii || '').split('@')[0];

/** A group id for a new group: the slug of its name, made unique against the ids the place has. */
function freeId(name, groups) {
  const base = slugOf(name) || 'group';
  const taken = new Set((groups || []).map(g => g.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** The line under a group's name: its members' count, or where its members come from. */
function groupLine(g, manager) {
  if (g.directory_gone) return manager ? G('directoryGone') : G('directoryGoneMember');
  if (g.from_directory) return manager && g.directory?.name ? G('fromDirectory', { name: g.directory.name }) : G('fromDirectoryMember');
  return (g.members || []).length ? tn('organisms.groups.count', g.members.length) : G('empty');
}

export function OrgGroupsPanel({ org, canManage, showToast, confirm }) {
  const [groups, setGroups] = useState(null);
  const [directory, setDirectory] = useState(null);
  const [members, setMembers] = useState([]);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const fail = (e) => showToast?.(refusalMessage(e, t('profile.error')), true);

  const load = useCallback(async () => {
    try {
      const [g, m] = await Promise.all([orgService.listGroups(org.id), orgService.listMembers(org.id, 'active')]);
      setGroups(g?.data?.groups || []);
      setDirectory(g?.data?.directory || null);
      setMembers((m?.data?.members || []).map(x => short(x.ghii || x.name)).filter(Boolean));
    } catch (err) { swallowed('groups-panel: load', err); setGroups(prev => prev || []); }
  }, [org.id]);
  useEffect(() => { load(); return onLiveUpdate(['organisms'], load); }, [load]);

  const run = async (call) => {
    setBusy(true);
    try {
      const r = await call();
      if (r?.ok === false) throw r;
      await load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  // A group that follows the directory is saved without members: they come from the directory.
  const save = (group, patch) => run(() => orgService.saveGroup(org.id, group.id, group.from_directory && !('directory_group' in patch)
    ? { name: group.name, description: group.description || undefined, ...patch }
    : { name: group.name, description: group.description || undefined, members: group.members || [], ...patch }));
  const add = async () => {
    const id = slugOf(name);
    if (!id) return;
    if ((groups || []).some(g => g.id === id)) { showToast?.(G('exists', { name: name.trim() }), true); return; }
    await save({ id, name: name.trim(), members: [] }, {});
    setName('');
  };
  const link = async (dirId) => {
    const dir = (directory?.groups || []).find(d => d.id === dirId);
    if (!dir) return;
    const groupName = name.trim() || dir.name;
    await run(() => orgService.saveGroup(org.id, freeId(groupName, groups), { name: groupName, directory_group: dir.id }));
    setName('');
  };
  const take = (s) => run(() => orgService.saveGroup(org.id, freeId(s.name, groups), { name: s.name, directory_group: s.id }));
  const settings = (body) => run(() => orgService.setGroupsSettings(org.id, body));
  const remove = (group) => confirm(G('deleteConfirm', { name: group.name }), () => run(() => orgService.deleteGroup(org.id, group.id)));
  const unlink = (group) => confirm(G('unlinkConfirm', { name: group.name }), () => run(() =>
    orgService.saveGroup(org.id, group.id, { name: group.name, description: group.description || undefined, directory_group: null })));

  if (groups === null) return html`<${Note} kind="loading">${t('common.loading')}<//>`;
  const unlinked = (directory?.groups || []).filter(d => !d.linked_to);
  return html`
    <${Line} align="end">
      <${Note}>${G('lead')}<//>
      <${HelpTip} term="concept.group" label=${G('title')} />
    <//>
    <${List} cols="name-desc-doors" empty=${canManage ? G('noneManage') : G('none')}>
      ${groups.map(g => {
        const out = g.from_directory ? [] : members.filter(m => !(g.members || []).includes(m));
        const handKept = canManage && !busy && !g.from_directory;
        return html`<${Row} key=${g.id} faded=${!!g.directory_gone}>
          <${Name}>${g.name}<//>
          <${Desc} sub=${groupLine(g, canManage)}>
            <${Marks}>${(g.members || []).map(m => html`<${Mark} key=${m}
              onRemove=${handKept ? () => save(g, { members: g.members.filter(x => x !== m) }) : undefined}
              removeLabel=${G('takeOut', { who: m, group: g.name })}>${m}<//>`)}<//>
          <//>
          <${Doors}>
            ${canManage && out.length ? html`<${Select} ariaLabel=${G('addMember', { group: g.name })} value="" placeholder=${G('addMemberShort')} disabled=${busy}
              options=${out.map(m => [m, m])} onChange=${v => v && save(g, { members: [...(g.members || []), v] })} />` : null}
            ${canManage && g.from_directory && directory?.mode !== 'auto' ? html`<${Action} small row disabled=${busy} onClick=${() => unlink(g)}>${G('unlink')}<//>` : null}
            ${canManage ? html`<${Action} small row tone="danger" disabled=${busy} onClick=${() => remove(g)}>${G('delete')}<//>` : null}
          <//>
        <//>`;
      })}
    <//>
    ${canManage ? html`
      <${Line} wrap gap="medium" align="end" above="medium">
        <${TextField} id="og-group-name" label=${G('newName')} value=${name} onInput=${setName} placeholder=${G('newNamePlaceholder')} />
        <${Actions}><${Action} small disabled=${busy || !slugOf(name)} onClick=${add}>${G('add')}<//><//>
        ${directory?.connected && unlinked.length ? html`<${Select} label=${G('linkNew')} value="" placeholder=${G('linkNewPlaceholder')} disabled=${busy}
          options=${unlinked.map(d => [d.id, d.name])} onChange=${v => v && link(v)} />` : null}
      <//>` : null}
    <${Hint}>${G('hint')}<//>
    ${canManage ? html`<${GroupsDirectoryPart} directory=${directory} busy=${busy}
      onMode=${m => settings({ directory_mode: m })} onDismiss=${s => settings({ dismiss_suggestion: s.id })}
      onRestore=${s => settings({ restore_suggestion: s.id })} onTake=${take} />` : null}`;
}
