/**
 * @file views/profile/access-tab/waiting-posts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The posts that wait on the person's accounts at other services (GET /v1/connections/waiting):
 *   who asks and through which app, on which account, the whole text, the settings and the file, and the two
 *   answers, each with what it does. A post that only waits for the service's daily allowance is listed too:
 *   it is sent by itself, and it can still be stopped.
 *
 *   THE ANSWER IS TO THE POST ON THE SCREEN. It carries the `fingerprint` the list gave with it, so a post
 *   that changed after it was drawn is refused by the node (POST_CHANGED), and the list is read again.
 *
 *   The file is read only when the person opens it, with the session's own token, into a page-local address.
 * @structure WaitingPosts({ providerLabel, showToast }) · WaitingPost · PostFile
 * @usage html`<${WaitingPosts} providerLabel=${providerLabel} showToast=${showToast} />`
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tOr } from '/js/i18n.js';
import { dateTime, fmtBytes } from '/js/format.js';
import { apiGet, apiPost } from '/js/api.js';
import { authHeaders, getNodeUrl } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';
import { Box } from '/components/Box.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { More } from '/components/List.js';
import { SubHeading } from '/components/SubHeading.js';
import { FilePreview } from '/components/FilePreview.js';
import { Row as Line, Stack, Space } from '/components/Layout.js';
import { fileCategory } from '../memory-tab/file-helpers.js';
import { inertBlob } from '../memory-tab/inert-blob.js';

const w = (key, vars) => t('profile.access.cxWait.' + key, vars);

/** A text file is shown up to this many characters; the whole file is what is sent. */
const TEXT_SHOWN = 200_000;

/** A setting's value as a person reads it: a word or a number as it is, a list or an object as JSON. */
const valueWords = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Who made the post: an agent, an outside app or a person, by name. */
function makerWords(by) {
  if (by?.kind === 'agent') return w('byAgent', { name: by.name });
  if (by?.kind === 'person') return by.name;
  return w('byApp', { name: by?.name ?? '' });
}

/** The file of a waiting post, read when it is opened. */
function PostFile({ post, onClose }) {
  const kind = fileCategory(post.file.mime_type, post.file.name);
  const [state, setState] = useState({ loading: kind !== 'other', src: null, text: null, error: false });

  useEffect(() => {
    if (kind === 'other') return undefined;
    let gone = false;
    let url = null;
    (async () => {
      try {
        const res = await fetch(getNodeUrl() + post.file_url, { headers: { ...authHeaders() } });
        if (!res.ok) throw new Error(String(res.status));
        if (kind === 'text') {
          const text = await res.text();
          if (!gone) setState({ loading: false, src: null, error: false, text: text.length > TEXT_SHOWN ? text.slice(0, TEXT_SHOWN) + '\n…' : text });
          return;
        }
        const blob = await res.blob();
        if (gone) return;
        // An image element runs no script; every other kind is opened with a type that cannot.
        url = URL.createObjectURL(kind === 'image' ? blob : inertBlob(blob));
        setState({ loading: false, src: url, text: null, error: false });
      } catch (err) {
        swallowed('waiting-posts: file', err);
        if (!gone) setState({ loading: false, src: null, text: null, error: true });
      }
    })();
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [post.file_url, post.fingerprint, kind]);

  return html`
    <${FilePreview} title=${post.file.name} kind=${kind} src=${state.src} text=${state.text}
      loading=${state.loading} error=${state.error}
      loadingLabel=${t('profile.files.previewLoading')} errorLabel=${t('profile.files.previewError')}
      noneLabel=${w('noPreview')} onClose=${onClose} />`;
}

/** One waiting post, whole, with its answers. */
function WaitingPost({ post, providerLabel, busy, onAnswer, onOpenFile }) {
  const { file, problem } = post;
  const settings = Object.entries(post.params || {});
  const asked = post.waits_for === 'owner';
  const account = post.account;
  return html`
    <${Box} tone=${asked ? 'waiting' : undefined} name=${account} ariaLabel=${w('postLabel', { account })}
      end=${html`<${Note} kind="meta" inline>${providerLabel(post.provider)}<//>`}>
      <${Facts} rows=${[
        { k: w('askedBy'), v: makerWords(post.asked_by) },
        post.app && { k: w('app'), v: post.app },
        { k: w('askedAt'), v: dateTime(post.asked_at, { dateStyle: 'medium', timeStyle: 'short' }) },
        post.text === null
          ? { k: w('text'), v: w('textNotKept'), missing: true }
          : post.text === '' ? { k: w('text'), v: w('noText'), missing: true }
            : { k: w('text'), v: post.text, pre: true },
        settings.length > 0 && { k: w('settings'), v: settings.map(([k, v]) => html`<${FactLine} key=${k}>${k}: ${valueWords(v)}<//>`) },
        file && {
          k: w('file'), v: file.name, sub: `${file.mime_type} · ${fmtBytes(file.size)}`,
          action: html`<${Action} small onClick=${() => onOpenFile(post)}>${w('openFile')}<//>`,
        },
      ]} />
      ${asked ? null : html`<${Note}>${post.approved ? w('approvedWaits') : w('allowanceWaits')}<//>`}
      ${problem && html`<${Note} kind="aside" tone="waiting"><b>${w('cannotSend')}</b> ${tOr('profile.access.cxWait.why.' + problem.code, problem.reason)}<//>`}
      <${Stack} gap="small" above="small">
        ${asked && post.can_be_sent && html`
          <${Line} gap="small" wrap>
            <${Loud} control disabled=${!!busy} onClick=${() => onAnswer(post, 'approve')}>${busy === 'approve' ? w('sending') : w('send')}<//>
            <${Note} inline>${w('sendDoes', { account })}<//>
          <//>`}
        <${Line} gap="small" wrap>
          <${Action} control tone="danger" disabled=${!!busy} onClick=${() => onAnswer(post, 'refuse')}>${w('refuse')}<//>
          <${Note} inline>${w('refuseDoes', { name: post.asked_by?.name ?? '' })}<//>
        <//>
      <//>
    <//>`;
}

/**
 * The posts that wait, or nothing when none does.
 * @param {{ providerLabel: (id: string) => string, showToast: Function }} props
 */
export function WaitingPosts({ providerLabel, showToast }) {
  const [list, setList] = useState({ posts: [], total: 0, next: null });
  /** Which post is being answered, and how: { id, decision }. */
  const [busy, setBusy] = useState(null);
  const [opened, setOpened] = useState(null);
  /** How many posts the person has asked to see, so a live update reads the same length again. */
  const shown = useRef(0);

  const load = useCallback(async () => {
    try {
      const posts = [];
      let cursor = null;
      let data;
      do {
        data = (await apiGet('/v1/connections/waiting' + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : '')))?.data ?? {};
        posts.push(...(data.posts || []));
        cursor = data.next_cursor ?? null;
      } while (cursor && posts.length < shown.current);
      setList({ posts, total: data.total ?? posts.length, next: cursor });
    } catch (err) {
      // What was read stays on the screen; an answer to a post that is gone is refused by the node.
      swallowed('waiting-posts: load', err);
    }
  }, []);

  useEffect(() => {
    void load();
    const handler = () => void load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  const answer = async (post, decision) => {
    setBusy({ id: post.id, decision });
    try {
      const res = await apiPost(`/v1/connections/waiting/${encodeURIComponent(post.id)}`, { decision, fingerprint: post.fingerprint });
      const result = res?.data?.result;
      showToast(result === 'sent' ? w('done.sent', { account: post.account })
        : result === 'queued' ? w('done.queued', { account: post.account })
          : w('done.refused', { name: post.asked_by?.name ?? '' }));
    } catch (err) {
      swallowed('waiting-posts: answer', err);
      showToast(tOr('profile.access.cxWait.why.' + err?.code, err?.message || w('failed')), true);
    }
    await load();
    setBusy(null);
  };

  const more = () => { shown.current = list.posts.length + 1; return load(); };

  if (!list.posts.length) return null;
  return html`
    <${SubHeading} level=${4} desc=${w('intro')}>${w('title', { n: list.total })}<//>
    <${Stack} gap="medium" above="small">
      ${list.posts.map((p) => html`
        <${WaitingPost} key=${p.id} post=${p} providerLabel=${providerLabel} busy=${busy?.id === p.id ? busy.decision : ''}
          onAnswer=${answer} onOpenFile=${setOpened} />`)}
    <//>
    ${list.next && html`<${More} label=${w('more', { n: list.total - list.posts.length })} onMore=${more} />`}
    ${opened && html`<${PostFile} post=${opened} onClose=${() => setOpened(null)} />`}
    <${Space} below="section" />`;
}
