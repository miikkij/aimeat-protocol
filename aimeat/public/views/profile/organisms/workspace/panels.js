/**
 * @file public/views/profile/organisms/workspace/panels.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fixed panels of the organism workspace view: the add-document-space form, the
 *   Settings panel (manifest form, spaces, process/restructure, danger zone), the public Share
 *   panel, the Review (publish-gate + approvals) panel, and the Activity panel. Pure render
 *   functions driven by a ctx bag assembled by the parent Workspace; cover.js frames each one as
 *   a page. Extracted from workspace.js to satisfy max-file-lines with no behaviour change.
 * @structure renderSpacesAdd, renderSettingsPanel, renderShareTab, renderReviewTab, renderApprovalList, renderActivityTab
 * @usage import { renderSettingsPanel } from '/views/profile/organisms/workspace/panels.js';
 * @version-history
 *   v2.33.0 -- 2026-12-29 -- The share tab names the imported pages a change opened whose material has fewer readers.
 *   v2.32.0 -- 2026-12-24 -- The share tab says when a page it just opened is held from AIs for its risk marks.
 *   v2.31.1 -- 2026-12-13 -- The editing box's fallback name is "Editing".
 *   v2.31.0 -- 2026-12-12 -- The rows waiting for a decision are their own function, renderApprovalList, which the cover draws too, in the red decision box (Box tone 'decide') so they are not missed.
 *   v2.30.1 -- 2026-12-12 -- A review row gives the time beside the date (approval-detail.js v1.3.0).
 *   v2.30.0 -- 2026-12-07 -- A review row names the publish by the item's title, with its place, what
 *     changes, the requester's note and who asked when, and opens an item of this workspace (../approval-detail.js;
 *     wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   v2.29.0 -- 2026-12-05 -- The settings explain themselves: Spaces and Add a document space carry the
 *     question mark of concept.space, each space is named as the cover names it (a workflow space by
 *     the node's name) and tagged by what it is (document, record, row or task space), the three
 *     workflow spaces show no Remove and one quiet line says whose they are, the dashed aside gives the
 *     sentence that makes an AI add a record space or a row space, and Process carries
 *     workspace.process. The share panel: workspace.share_whole on the whole-workspace switch,
 *     workspace.share_access on who can open the pages (its grey note moved into it) and
 *     workspace.share_until on a page's end date.
 *   v2.28.1 -- 2026-12-05 -- A document in the share list and a decision in the recent decisions are named through recordName: a localized title or summary in the page's language, never "[object Object]".
 *   v2.28.0 -- 2026-12-03 -- The autonomy level offers "not set: the organism's level holds".
 *   v2.27.0 -- 2026-12-03 -- The workspace's written rules for its agents under the autonomy level
 *     (workspace.agent_rules), one per line.
 *   v2.26.1 -- 2026-11-27 -- No emoji: How editing works here and Restructure say their words alone;
 *     a shared document's open link draws the external Glyph after its word (organisms.openLink
 *     dropped its ↗).
 *   v2.26.0 -- 2026-10-18 -- The settings show the workspace's classification, and the organism's creator
 *     or an admin changes it there, while classification is on (ContainerLabel; plan doc-mvdipuyqraas, L4.4).
 *   v2.25.1 -- 2026-10-18 -- The share panel: a space's page count is words at the hint's size in the language's plural form ("2 documents"), whether a password is set is a sentence at the hint's size (both were under 11px), and its strings lose their emoji and em-dashes ("🔗", "🔒", "📣", "🔑").
 *   v2.25.0 -- 2026-10-18 -- A shared page says who can open it, in words (AudienceBadge from the share's access: anyone with the link, with the password, signed-in, or the organism's members) (plan doc-mvcn6c7e4e5q, V6.4).
 *   v2.24.0 -- 2026-10-16 -- A shared page with an end date says when its link ends, with "Extend 90 days" beside it.
 *   v2.23.0 -- 2026-10-02 -- The question marks that explain the workspace settings: workspace.autonomy, workspace.member_changes, workspace.publish_gate (components/HelpTip.js).
 *   2026-09-25 -- Settings: "Members' changes", the workspace's rule for a change from a member who is
 *     neither its creator nor an admin (made at once, or waits for approval).
 *   v2.22.0 -- 2026-09-26 -- Every part is a library component that takes data: the boxes are the Object
 *     box, the groups of a panel the section Card, a group heading the Sub-heading or the row Label,
 *     the fields the Text field, Text area and Select with their label and hint (the Field family),
 *     the check boxes and radio dots the Check, the lists of spaces, shared documents and publishes
 *     the List, a chart the Object box with its name and its Hide/Show door, the parts of the settings
 *     Splits (the hairline between them), the danger zone the settings box (SettingBox, irreversible),
 *     the public viewer's link and copy the action link (`href` + `newTab`, `copy`). The page writes
 *     no class (page migration G2b).
 *   v2.21.0 -- 2026-09-26 -- What to share, who can open it and the review gate are the Check line (css/components/check-line.css), a unification: Jouni's decision "Check line".
 *   v2.20.0 -- 2026-09-26 -- The workspace's recent decisions are the home's Timeline (components/Timeline.js): when each was made, the made dot, the decision as its line (a unification: Jouni's decision "Activity log").
 *   v2.19.0 -- 2026-09-26 -- A small heading over a group of fields, a card or a note is the Sub-heading (.sub-heading: small ink headline letters); the coral small capitals, the bold ink words and the coral headline letters go (a unification: Jouni's decision "Sub-heading").
 *   v2.18.0 -- 2026-09-26 -- A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v2.17.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v2.16.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v2.15.0 -- 2026-09-25 -- Whether a share password is set is the Status (.poster-status: fine when set, off when not), a unification: Jouni's decision "Status".
 *   v2.14.0 -- 2026-09-25 -- A shared document's "open ↗" is the action link (.poster-action) (a unification: Jouni's decision "Action link").
 *   v2.13.0 -- 2026-09-25 -- The settings' list of spaces and the publishes waiting for review are the Listing (css/components/listing.css), a unification: the look most tabs use.
 *   v2.12.0 -- 2026-09-25 -- Every drop-down is the Select field (.select-field, css/components/select-field.css); a place keeps only its width and margin (a unification: the look most tabs use).
 *   v2.12.0 -- 2026-09-25 -- Every many-line field is the Text area (.og-textarea); a place keeps only its size and margin (a unification: the look most tabs use).
 *   v2.12.0 -- 2026-09-25 -- Every one-line field is the Text field (.og-input); a place keeps only its layout (a unification: the look most tabs use).
 *   v2.11.0 -- 2026-09-25 -- Every many-line field is the Text area (.og-textarea); a place keeps only its size and margin (a unification: the look most tabs use).
 *   v2.11.0 -- 2026-09-25 -- Every one-line field is the Text field (.og-input); a place keeps only its layout (a unification: the look most tabs use).
 *   v2.10.0 -- 2026-09-25 -- Every one-line field is the Text field (.og-input); a place keeps only its layout (a unification: the look most tabs use).
 *   v2.9.0 -- 2026-09-25 -- A note that asks you to look or act is the Attention note (.poster-aside, its small cut; solid for an act that cannot be undone, the waiting tone while an agent onboards) (Jouni's decision "Attention note", a unification).
 *   v2.8.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v2.7.0 -- 2026-09-25 -- A grey help note is the Hint (poster-hint, components/Hint.js), as every other Settings hint (UI consolidation phase 5, a unification).
 *   v2.6.0 -- 2026-09-25 -- Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v2.5.0 -- 2026-09-25 -- The headings over lists wear .poster-day-title, grey (--quiet) over a record (Jouni's decision "Group heading", a unification).
 *   v2.4.0 -- 2026-09-25 -- The row labels (field and key labels, column heads, box labels) wear .poster-label (Jouni's decision "Row label", a unification).
 *   v2.3.0 — 2026-09-25 — A delete, revoke or reset link keeps its coral as the action link's danger
 *     tone, .poster-action--danger (Jouni's decision "Action link").
 *   v2.2.0 — 2026-09-25 — Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v2.1.0 — 2026-09-25 — The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   2026-09-13 -- V2t: compose card and section top rules from poster.css.
 *   v2.0.0 — 2026-08-29 — renderTabsNav removed: the cover (cover.js) replaced the 21-tab block with
 *     tables and a rail, and a panel is a page of its own.
 *   v1.0.0 — 2026-07-13 — Extracted from workspace.js (max-file-lines)
 *   v1.1.0 — 2026-08-08 — The public-viewer share link is a shared <CopyButton> (common.copyLink + onCopied toast)
 *       instead of the ctx.copyShareLink handler.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { Mermaid } from '/components/Mermaid.js';
import { Box, SettingBox } from '/components/Box.js';
import { Card } from '/components/Card.js';
import { Action, Loud, Actions, Glyph } from '/components/Action.js';
import { Mark, Label } from '/components/Mark.js';
import { AudienceBadge } from '/components/AudienceBadge.js';
import { shareAudienceOf } from '/js/audience.js';
import { ContainerLabel } from '/views/profile/classification/container-label.js';
import { Note } from '/components/Note.js';
import { SubHeading, HeadDesc } from '/components/SubHeading.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Check } from '/components/Check.js';
import { Fields, FormActions } from '/components/Field.js';
import { Row as Line, Stack, Split, Space } from '/components/Layout.js';
import { List, Row, Name, Cell, Doors, Group } from '/components/List.js';
import * as orgService from '/js/services/organisms.js';
import { fmtDate } from '/views/profile/organisms/helpers.js';
import { ActivityPanel } from '/views/profile/organisms/activity-panel.js';
import { TimelineList, TimelineRow } from '/components/Timeline.js';
import { WorkspaceGenerator } from './generator.js';
import { recordName, systemSpaceName, isWorkflowSystemSpace } from './helpers.js';
import { HelpLabel, HelpTip } from '/components/HelpTip.js';
import { approvalDetail, openApprovalItem, requesterLine } from '../approval-detail.js';

/** A space's name as the cover names it: the workspace's own translation, the node's name for a
 *  workflow space, then the stored name (cover.js spaceLabel). */
const spaceLabel = (ctx, ot) => ctx.wsT?.('type.' + ot.name) || systemSpaceName(ot) || ot.name;

/** What a space is, in the words the space's own page uses for it (cover.js renderWorkspaceView). */
function spaceKind(ctx, ot) {
  const memory = orgService.isMemorySpace(ot);
  if (memory) return ctx.isDocSpace(ot) ? t('organisms.ws.kindDoc') : t('organisms.ws.kindRecord');
  if (ot.backing === 'rows') return t('organisms.ws.kindRows');
  if (ot.backing === 'tasks') return t('organisms.ws.kindTasks');
  return String(ot.backing || '');
}

export function renderSpacesAdd(ctx) {
  const { newSpaceName, setNewSpaceName, addSpaceHandler, busy, setShowSpaces } = ctx;
  const nameWords = t('organisms.spaceName') || 'New space name';
  const title = t('organisms.addDocSpaceTitle') || 'Add a document space';
  return html`
    <${Box}>
      <${SubHeading} desc=${t('organisms.addDocSpaceDesc')}><${HelpLabel} term="concept.space" label=${title}>${title}<//><//>
      <${Space} above="small">
        <${TextField} size="medium" placeholder=${nameWords} ariaLabel=${nameWords} value=${newSpaceName} onInput=${setNewSpaceName} onEnter=${() => addSpaceHandler()}
          actions=${html`
            <${Loud} control onClick=${addSpaceHandler} disabled=${busy || !newSpaceName.trim()}>${t('organisms.addSpace') || '+ Add'}<//>
            <${Action} small onClick=${() => setShowSpaces(false)}>${t('organisms.cancel') || 'Cancel'}<//>`} />
      <//>
    <//>`;
}

export function renderSettingsPanel(ctx) {
  const {
    ws, sName, setSName, sSummary, setSSummary, sAutonomy, setSAutonomy, sRules, setSRules, saveSettings, busy, wsDirty,
    resetSettingsForm, setShowSettings, removeSpaceHandler, newSpaceName, setNewSpaceName,
    addSpaceHandler, gateOn, showFlow, setShowFlow, showRegenerate, setShowRegenerate, delConfirm,
    setDelConfirm, delWorkspace, orgId, wsId, showToast, load, genBusy, setGenBusy, setMemberChanges, wsCanEdit,
  } = ctx;
  const spaceWords = t('organisms.docSpaceNamePlaceholder') || 'New document space name';
  const spacesWord = t('organisms.spaces') || 'Spaces';
  const spaces = ws.manifest?.objectTypes || [];
  // The three spaces the Workflows page declares get no Remove: the workflow service needs them
  // (helpers.js isWorkflowSystemSpace). One quiet line under the list says whose they are.
  const hasWorkflowSpaces = spaces.some(isWorkflowSystemSpace);
  return html`
    <${Box}>
      <${Note} kind="meta">${[
        `${t('organisms.template') || 'Template'} ${(ws.manifest?.kind || '-')}`,
        ws.manifest?.updatedAt ? `${t('organisms.lastSaved') || 'Last saved'} ${fmtDate(ws.manifest.updatedAt)}` : null,
      ].filter(Boolean).join(' · ')}<//>

      <${Box}>
        <${Label} block>${t('organisms.formIdentity') || 'Basic details'}<//>
        <${Fields}>
          <${TextField} label=${t('organisms.wsName') || 'Name'} value=${sName} onInput=${setSName} />
          <${TextArea} label=${t('organisms.wsSummary') || 'Summary'} rows=${2} value=${sSummary} onInput=${setSSummary} />
        <//>

        <${Space} above="large"><${Label} block>${t('organisms.formAgentPolicy') || 'AI rules'}<//><//>
        <${Select} label=${t('organisms.autonomy') || 'AI autonomy (L1 cautious → L5 free)'} value=${sAutonomy} onChange=${setSAutonomy}
          help="workspace.autonomy"
          options=${[['', t('organisms.wsAutonomyNotSet')], ...['L1', 'L2', 'L3', 'L4', 'L5'].map(l => [l, `${l}: ${t(`organisms.autonomyLevels.${l}`) || ''}`])]} />
        <${TextArea} label=${t('organisms.agentRules')} rows=${4} value=${sRules} onInput=${setSRules}
          help="workspace.agent_rules" placeholder=${t('organisms.agentRulesPlaceholder')} />

        <${FormActions}>
          <${Loud} control onClick=${saveSettings} disabled=${busy || !wsDirty}>${t('organisms.saveChanges') || 'Save changes'}<//>
          <${Action} small onClick=${() => { resetSettingsForm(); setShowSettings(false); }}>${t('organisms.cancel') || 'Cancel'}<//>
        <//>
      <//>

      <${Split}>
        <${Label} block><${HelpLabel} term="concept.space" label=${spacesWord}>${spacesWord}<//><//>
        <${Note}>${t('organisms.spacesRemoveHint')}<//>
        <${List} cols="name-state" keepCols>
          ${spaces.map(ot => html`
            <${Row} key=${'sp' + ot.name}>
              <${Name} tag=${spaceKind(ctx, ot)}>${spaceLabel(ctx, ot)}<//>
              <${Doors}>${isWorkflowSystemSpace(ot) ? null
                : html`<${Action} small row onClick=${() => removeSpaceHandler(ot.name, spaceLabel(ctx, ot))} disabled=${busy}>${t('organisms.remove') || 'Remove'}<//>`}<//>
            <//>
          `)}
        <//>
        ${hasWorkflowSpaces ? html`<${Note} kind="quiet">${t('organisms.ws.sys.spacesNote')}<//>` : null}
        <${Space} above="medium">
          <${TextField} size="medium" placeholder=${spaceWords} ariaLabel=${spaceWords} value=${newSpaceName} onInput=${setNewSpaceName}
            actions=${html`<${Action} small onClick=${addSpaceHandler} disabled=${busy || !newSpaceName.trim()}>${t('organisms.addSpace') || '+ Add'}<//>`} />
        <//>
        <${Note} kind="aside">${t('organisms.ws.addSpaceAside')}<//>
      <//>

      <${Split}>
        <${Label} block>${t('organisms.memberChanges.title') || "Members' changes"}<//>
        <${Note}>${t('organisms.memberChanges.hint') || 'When a member who is neither the creator nor an admin adds a space or changes sections:'}<//>
        <${Select} label=${t('organisms.memberChanges.label') || 'Takes effect'} value=${ws.rules?.member_changes || 'suggest'} disabled=${busy}
          help="workspace.member_changes" onChange=${setMemberChanges}
          options=${[
            ['suggest', t('organisms.memberChanges.suggest') || 'After the creator or an admin approves'],
            ['direct', t('organisms.memberChanges.direct') || 'At once, marked with the member\'s name'],
          ]} />
      <//>

      <${Split}>
        <${ContainerLabel} kind="workspace" organismId=${orgId} ws=${wsId} canSet=${!!wsCanEdit} showToast=${showToast} />
      <//>

      <${Split}>
        <${Label} block><${HelpLabel} term="workspace.process" label=${t('organisms.formProcess')}>${t('organisms.formProcess') || 'Process'}<//><//>
        ${ws.manifest ? html`
          <${Box} name=${t('organisms.editFlow') || 'Editing'}
            end=${html`<${Action} small expanded=${showFlow} onClick=${() => setShowFlow(s => !s)}>${showFlow ? (t('organisms.hide') || 'Hide') : (t('organisms.show') || 'Show')}<//>`}>
            ${showFlow ? html`<${Mermaid} chart=${orgService.buildEditFlowMermaid(ws.manifest, gateOn)} />` : null}
          <//>` : null}
        <${Action} small expanded=${showRegenerate} onClick=${() => setShowRegenerate(s => !s)}>
          ${showRegenerate ? (t('organisms.cancel') || 'Cancel') : (t('organisms.restructure') || 'Restructure / add types with AI')}
        <//>
        ${showRegenerate ? html`<${WorkspaceGenerator} orgId=${orgId} wsId=${wsId} showToast=${showToast}
          onApplied=${load} onOpenSettings=${() => setShowSettings(true)} showRegenerate=${showRegenerate}
          manifest=${ws?.manifest} genBusy=${genBusy} setGenBusy=${setGenBusy} />` : null}
      <//>

      <${Split}>
        <${SettingBox} label=${t('organisms.dangerZone') || 'Delete the workspace'} irreversible>
          <${HeadDesc}>${t('organisms.deleteWarn') || 'Deleting the workspace removes it and ALL its content: documents and records with their drafts, published versions and history, the rows of its row spaces, its schemas, sections, skills, sources and sharing. The shared place stays. Only a creator or an admin of the shared place can delete a workspace. This cannot be undone.'}<//>
          <${TextField} label=${(t('organisms.deleteConfirmLabel') || 'Type the workspace name to confirm') + ': ' + (ws.manifest?.name || '')}
            value=${delConfirm} onInput=${setDelConfirm} placeholder=${ws.manifest?.name || ''} />
          <${Action} small tone="danger" onClick=${delWorkspace}
            disabled=${busy || delConfirm.trim() !== (ws.manifest?.name || '').trim()}>${t('organisms.deleteWorkspace') || 'Delete workspace'}<//>
        <//>
      <//>
    <//>`;
}

/** How far "Extend" moves a page's end date: the 90 days an HTML page's open link lasts (src/services/page/html-page.ts). */
const SHARE_EXTEND_DAYS = 90;

/** The names of the pages an answer names (held or imported), as the list above names them; a page that is not loaded goes by its id, and one that opens only when it is published says so. */
const pageNames = (items, count, objectsFor) => items.map((h) => {
  const page = objectsFor(h.space).find((d) => d.id === h.id);
  return `${page ? recordName(page, undefined, ['title']) : h.id}${h.waiting ? ` (${t('organisms.sharePageWaiting')})` : ''}`;
}).join(', ') + (count > items.length ? ' …' : '');

export function renderShareTab(ctx) {
  const { share, docTypes, shareBusy, patchShare, objectsFor, wsT, isDocPublic, sharePw, setSharePw, showToast, anythingPublic, orgId, wsId } = ctx;
  const pwWords = t('organisms.sharePasswordPlaceholder') || 'Share password (4–128 chars)';
  const viewerUrl = orgService.publicViewerUrl(orgId, wsId);
  return html`
    <${Card} tone="section">
      <${HeadDesc}>${t('organisms.sharePublicDesc')}<//>
      ${share && docTypes.length > 0 ? html`
        <${Space} above="small" below="large">
          ${share.public
            ? html`<${Box} packed>
                <${Line} wrap gap="medium" justify="between">
                  <span><${HelpLabel} term="workspace.share_whole" label=${t('organisms.feedPublishedAll')}>${t('organisms.feedPublishedAll')}<//></span>
                  <${Action} small disabled=${shareBusy} onClick=${() => patchShare({ public: false })}>${t('organisms.feedUnpublish') || 'Unpublish'}<//>
                <//>
              <//>`
            : html`<${Line} gap="small">
                <${Loud} control disabled=${shareBusy}
                  onClick=${() => { if (window.confirm(t('organisms.feedPublishConfirm') || 'Publish every published document in this workspace to the public activity feed on the front page?')) patchShare({ public: true }); }}>
                  ${t('organisms.feedPublishBtn')}
                <//>
                <${HelpTip} term="workspace.share_whole" label=${t('organisms.feedPublishBtn')} />
              <//>`}
        <//>` : null}
      ${docTypes.length === 0 ? html`<${Note} kind="quiet">${t('organisms.noDocSpaces') || 'This workspace has no document spaces to share.'}<//>` : html`
        ${!share && shareBusy ? html`<${Note} kind="loading">${t('organisms.loading') || 'Loading…'}<//>` : null}
        ${share ? html`
          <${List} cols="name">
            ${docTypes.map(ot => {
              const docs = objectsFor(ot.name);
              const spaceOn = !!(share.spaces && share.spaces[ot.name]);
              return html`
                <${Row} key=${'sh' + ot.name}>
                  <${Cell}>
                    <${Check} checked=${spaceOn} disabled=${shareBusy} onChange=${(on) => patchShare({ spaces: { [ot.name]: on } })}>
                      ${spaceLabel({ wsT }, ot)} <${Note} inline>${tn('organisms.docsN', docs.length)}<//>
                    <//>
                    ${docs.length === 0
                      ? html`<${Note} kind="quiet">${t('organisms.noPublishedDocs') || 'No published documents yet — publish a page to share it.'}<//>`
                      : html`<${List} cols="name-doors" keepCols dense under>
                          ${docs.map(d => {
                            const on = isDocPublic(ot.name, d.id);
                            return html`
                              <${Row} key=${'shd' + d.id}>
                                <${Cell}><${Check} checked=${on} disabled=${shareBusy} onChange=${(v) => patchShare({ docs: { [`${ot.name}/${d.id}`]: v } })}>${recordName(d, undefined, ['title'])}<//><//>
                                <${Doors}>${on ? html`
                                  <${AudienceBadge} audience=${shareAudienceOf(share.access, orgId)} />
                                  ${share.until?.[`${ot.name}/${d.id}`] ? html`<${Mark}><${HelpLabel} term="workspace.share_until" label=${t('htmlPage.shareExtend')}>${(t('htmlPage.shareEnds') || 'ends {date}').replace('{date}', fmtDate(share.until[`${ot.name}/${d.id}`]))}<//><//>
                                    <${Action} small disabled=${shareBusy} onClick=${() => patchShare({ until: { [`${ot.name}/${d.id}`]: new Date(Date.now() + SHARE_EXTEND_DAYS * 86_400_000).toISOString() } })}>${t('htmlPage.shareExtend')}<//>` : null}
                                  <${Action} small href=${orgService.publicViewerUrl(orgId, wsId, { type: ot.name, id: d.id })} newTab>${t('organisms.openLink') || 'open'} <${Glyph} name="external" /><//>` : null}<//>
                              <//>`;
                          })}
                        <//>`}
                  <//>
                <//>`;
            })}
          <//>` : null}
        ${share?.held?.length ? html`<${Note} kind="aside" size="small" role="status">${t('organisms.shareHeld', { pages: pageNames(share.held, share.held_count, objectsFor) })} <${Action} small href="/v1/profile?tab=dataWallet&section=dw-risk">${t('organisms.shareHeldOpen')}<//><//>` : null}
        ${share?.imported?.length ? html`<${Note} kind="aside" size="small" role="status">${t('organisms.shareImported', { pages: pageNames(share.imported, share.imported_count, objectsFor) })}<//>` : null}
        ${share ? html`
          <${Box}>
            <${SubHeading}><${HelpLabel} term="workspace.share_access" label=${t('organisms.shareAccessTitle')}>${t('organisms.shareAccessTitle') || 'Who can open the shared pages'}<//><//>
            <${Stack}>
              <${Check} radio name="pj-share-access" checked=${share.access === 'open'} disabled=${shareBusy}
                onChange=${() => patchShare({ access: 'open' })}>${t('organisms.shareAccessOpen') || 'Anyone with the link (default)'}<//>
              <${Check} radio name="pj-share-access" checked=${share.access === 'password'} disabled=${shareBusy}
                onChange=${(on, e) => {
                  if (share.has_password) { patchShare({ access: 'password' }); return; }
                  if (sharePw.trim().length >= 4) { patchShare({ access: 'password', password: sharePw.trim() }); setSharePw(''); return; }
                  // No password yet: don't error out — keep the current mode, point at the field instead.
                  e.currentTarget.checked = share.access === 'password';
                  showToast(t('organisms.sharePasswordMissing'));
                  const inp = document.getElementById('pj-share-pw-input'); if (inp) inp.focus();
                }}>${t('organisms.shareAccessPassword') || 'Anyone with the link and the password'}<//>
              <${Space} above="none">
                <${Line} wrap>
                  <${Note} inline>${share.has_password ? t('organisms.sharePasswordSet') : t('organisms.sharePasswordUnset')}<//>
                  <${TextField} type="password" id="pj-share-pw-input" size="medium" autoComplete="new-password"
                    placeholder=${pwWords} ariaLabel=${pwWords} value=${sharePw} disabled=${shareBusy} onInput=${setSharePw} />
                  <${Action} small disabled=${shareBusy || sharePw.trim().length < 4}
                    onClick=${() => { patchShare({ access: 'password', password: sharePw.trim() }); setSharePw(''); }}>
                    ${share.has_password ? (t('organisms.sharePasswordChange') || 'Change password') : (t('organisms.sharePasswordSave') || 'Set password')}
                  <//>
                  ${share.has_password ? html`
                    <${Action} small disabled=${shareBusy}
                      onClick=${() => { if (window.confirm(t('organisms.sharePasswordClearConfirm') || 'Remove the share password? The shared pages become link-only.')) patchShare({ access: 'open', password: null }); }}>
                      ${t('organisms.sharePasswordClear') || 'Remove password'}
                    <//>` : null}
                <//>
              <//>
              <${Check} radio name="pj-share-access" checked=${share.access === 'account'} disabled=${shareBusy}
                onChange=${() => patchShare({ access: 'account' })}>${t('organisms.shareAccessAccount')}<//>
            <//>
          <//>` : null}
        ${anythingPublic() ? html`
          <${Actions}>
            <${Action} small href=${viewerUrl} newTab>${t('organisms.openPublicViewer')}<//>
            <${Action} small copy=${window.location.origin + viewerUrl} onCopied=${() => showToast(t('organisms.linkCopied') || 'Link copied')}>${t('common.copyLink') || 'Copy link'}<//>
          <//>` : null}
      `}
    <//>`;
}

export function renderReviewTab(ctx) {
  const { gateOn, toggleGate, busy, approvals } = ctx;
  return html`
    <${Card} tone="section">
      <${Check} inline checked=${gateOn} onChange=${() => toggleGate()} disabled=${busy}
        help="workspace.publish_gate">
        ${t('organisms.publishGate')}
      <//>
      ${approvals.length === 0
        ? html`<${Note} kind="quiet">${t('organisms.reviewEmpty') || 'Nothing waiting for review.'}<//>`
        : renderApprovalList(ctx)}
    <//>`;
}

/**
 * What waits for this person's decision, each row with its Approve and Reject: the Review tab and
 * the workspace's cover both draw it, so a decision is made where the person first looks.
 */
export function renderApprovalList(ctx) {
  const { busy, approvals, resolve, orgId, wsId } = ctx;
  return html`
        <${Box} tone="decide" name=${`${t('organisms.needsDecision') || 'Needs your decision'} (${approvals.length})`}>
          <${List} cols="name-state">
            ${approvals.map(a => {
              // What is asked: the item's title, its place, what changes and the requester's note
              // (../approval-detail.js). An item of this workspace opens here, on the same page.
              const d = approvalDetail(a);
              return html`
              <${Row} key=${a.id}>
                <${Name} desc=${[...d.lines, requesterLine(a)]}>${d.name}<//>
                <${Doors}>
                  ${d.open && d.open.ws === wsId ? html`<${Action} small row soft onClick=${() => openApprovalItem(orgId, d.open, { here: true })}>${d.openLabel}<//>` : null}
                  <${Action} small row onClick=${() => resolve(a.id, 'approve')} disabled=${busy}>${t('organisms.approve') || 'Approve'}<//>
                  <${Action} small row tone="danger" onClick=${() => resolve(a.id, 'reject')} disabled=${busy}>${t('organisms.reject') || 'Reject'}<//>
                <//>
              <//>`;
            })}
          <//>
        <//>`;
}

export function renderActivityTab(ctx) {
  const { orgId, wsId, ws } = ctx;
  return html`
    <${ActivityPanel} orgId=${orgId} wsId=${wsId} />
    ${(ws.decisions || []).length > 0 ? html`
      <${Card} tone="section">
        <${Group} quiet title=${t('organisms.decisions') || 'Recent decisions'}>
          <${TimelineList}>${ws.decisions.slice(-8).reverse().map((d, i) => html`
            <${TimelineRow} key=${'dec' + i} category="made" when=${d._createdAt ? fmtDate(d._createdAt) : ''} text=${recordName(d, undefined, ['summary'])} />
          `)}<//>
        <//>
      <//>` : null}`;
}
