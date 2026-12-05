/**
 * @file visibility-feeds.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The product feeds block of the Visibility tab's settings: what the owner sells here as
 *   the files AI shopping reads, in euros or dollars. One row per reader, in the order of the accepted
 *   board (Microsoft Merchant Center, the Stripe catalog, the place's own agent checkout, Google
 *   Merchant Center, OpenAI), then the currency and what the feeds carry. Each feed row says whether
 *   it is on, its address, how many products of which kind it carries in which currency, when a
 *   reader last fetched it, and what the seller does at the other end.
 *
 *   ONE ANSWER, TWO READERS. The block reads GET /v1/visibility/feed and changes it with PUT, the
 *   same object the owner's AI reads and changes with aimeat_visibility_feed
 *   (services/visibility/merchant-feed-settings.ts, describeFeed). What a feed needs at the other
 *   end arrives as codes (`needs`), and the words for each code are locale data here.
 *
 *   IT WRITES NO CLASS: SubHeading, Check, Switch, Choice, TextField, Facts, Mark, Code, CopyButton,
 *   Action and Note from the component library.
 * @structure ProductFeeds (the block) · feedRow · kindsLine
 * @usage html`<${ProductFeeds} />` inside the settings fold of views/profile/visibility-tab.js
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 9: selling to buying agents).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { money, dateTime } from '/js/format.js';
import { SubHeading } from '/components/SubHeading.js';
import { Check } from '/components/Check.js';
import { Switch } from '/components/Switch.js';
import { Choice } from '/components/Choice.js';
import { TextField } from '/components/TextField.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Mark, Code } from '/components/Mark.js';
import { CopyButton } from '/components/CopyButton.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Row as Line } from '/components/Layout.js';
import { apiGet, apiPut } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';

const f = (key, vars) => t(`profile.aivis.feeds.${key}`, vars);

const KINDS = ['offer', 'app-tool', 'app-product', 'shop-product'];
/** How many listed products and left-out products the last row names before it says how many more. */
const SHOWN = 8;

/** "Products in euros: 7 (offers 1, app tools 2, …)": counts by kind, the kinds with none left out. */
function kindsLine(carries, currency) {
  const parts = KINDS.filter((k) => carries.by_kind[k]).map((k) => f(`kind.${k}`, { n: carries.by_kind[k] }));
  return carries.total
    ? f('carries', { currency: f(`in.${currency}`), n: carries.total, parts: parts.join(', ') })
    : f('carriesNone', { currency: f(`in.${currency}`) });
}

/**
 * One feed as a Facts row: its state, address, contents, last fetch and what the seller does.
 * @param {any} feed one entry of the answer's `feeds`
 * @param {{ name: string, state?: any, toggle?: any, extra?: any[] }} parts the row's name, its state
 *   (a switch for a feed the owner switches, a mark for one that follows the main switch) and extra lines
 */
function feedRow(feed, { name, state, toggle, extra }) {
  const lines = [
    html`<${FactLine} key="state">${toggle || state}<//>`,
    html`<${FactLine} key="url">
      <${Line} wrap gap="small" align="center"><${Code}>${feed.url}<//><${CopyButton} text=${feed.url} label=${f('copy')} /><//>
    <//>`,
    html`<${FactLine} key="carries">${kindsLine(feed.carries, feed.currency)}<//>`,
    html`<${FactLine} key="fetch">${feed.last_fetch
      ? f('fetched', { when: dateTime(feed.last_fetch.at, { dateStyle: 'short', timeStyle: 'short' }), reader: f(`reader.${feed.last_fetch.reader}`) })
      : f('notFetched')}<//>`,
    ...(extra || []),
    ...feed.needs.map((code) => html`<${FactLine} key=${code}>→ ${f(`need.${code}`)}<//>`),
  ];
  return { k: name, v: lines };
}

export function ProductFeeds() {
  const [feed, setFeed] = useState(null);
  const [country, setCountry] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiGet('/v1/visibility/feed');
      setFeed(res?.data ?? null);
      setCountry((cur) => cur || res?.data?.country || '');
    } catch (err) {
      swallowed('visibility-feeds: load failed', err);
      setError(err?.message || f('loadFailed'));
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    window.addEventListener('aimeat-live-update', load);
    return () => window.removeEventListener('aimeat-live-update', load);
  }, [load]);

  const save = async (body) => {
    setError('');
    setMessage('');
    try {
      const res = await apiPut('/v1/visibility/feed', body);
      setFeed(res?.data ?? null);
      setMessage(f('saved'));
    } catch (err) {
      swallowed('visibility-feeds: save failed', err);
      setError(err?.message || f('saveFailed'));
    }
  };

  const head = html`<${SubHeading} level=${3} id="vis-feeds" desc=${f('why')}>${f('title')}<//>`;
  if (!feed) return html`${head}${error ? html`<${Note} kind="message" error>${error}<//>` : html`<${Note} kind="loading">${f('loading')}<//>`}`;

  const by = Object.fromEntries(feed.feeds.map((x) => [x.id, x]));
  const onOff = (on) => html`<${Mark} kind="status" tone=${on ? 'fine' : 'off'}>${on ? f('stateOn') : f('stateOff')}<//>`;
  const channelSwitch = (id) => html`
    <${Switch} on=${by[id].on} disabled=${!feed.enabled} label=${by[id].on ? f('stateOn') : f('stateOff')}
      ariaLabel=${f(`name.${id}`)} onToggle=${() => save({ feeds: { [id]: !by[id].on } })} />`;

  const imp = by.stripe.last_import;
  const co = feed.checkout;
  const sells = KINDS.reduce((n, k) => n + (co.sells[k] || 0), 0);
  const listed = feed.products.slice(0, SHOWN);
  const skipped = feed.skipped.slice(0, SHOWN);

  const rows = [
    feedRow(by.microsoft, { name: f('name.microsoft'), toggle: channelSwitch('microsoft') }),
    feedRow(by.stripe, {
      name: f('name.stripe'), state: onOff(by.stripe.on),
      extra: [html`<${FactLine} key="import">${imp
        ? f('stripeImport', { when: dateTime(imp.at, { dateStyle: 'short', timeStyle: 'short' }), status: imp.status })
        : f('stripeNoImport')}<//>`],
    }),
    {
      k: f('name.checkout'),
      v: [
        html`<${FactLine} key="state"><${Mark} kind="status" tone=${co.ready ? 'fine' : 'attention'}>${co.ready ? f('checkoutReady') : f('checkoutWaits')}<//><//>`,
        html`<${FactLine} key="what">${f('checkoutWhat', { n: sells })}<//>`,
      ],
    },
    feedRow(by.google, { name: f('name.google'), toggle: channelSwitch('google') }),
    feedRow(by.openai, {
      name: f('name.openai'), toggle: channelSwitch('openai'),
      extra: [html`<${FactLine} key="waits"><${Mark} kind="status" tone="attention">${f('openaiWaits')}<//><//>`],
    }),
    {
      k: f('name.currency'),
      v: [
        html`<${FactLine} key="choice" sub=${f('currencySub')}>
          <${Choice} ariaLabel=${f('name.currency')} value=${feed.currency} onChange=${(c) => save({ currency: c })}
            options=${feed.currencies.map((c) => [c, f(`currency.${c}`)])} />
        <//>`,
        html`<${FactLine} key="country">
          <${TextField} label=${f('countryLabel')} value=${country} onInput=${setCountry}
            onEnter=${() => save({ country: country.trim() || null })}
            actions=${html`<${Action} small onClick=${() => save({ country: country.trim() || null })}>${f('countrySave')}<//>`} />
        <//>`,
      ],
    },
    {
      k: f('name.carries'),
      v: [
        feed.products.length ? null : html`<${FactLine} key="none">${kindsLine(by.microsoft.carries, feed.currency)}<//>`,
        ...listed.map((p) => html`<${FactLine} key=${p.id}>${p.title} · ${money(p.price_micros / 1e6, p.currency)} · ${f(`kindOne.${p.kind}`)}${p.in_stock ? '' : ` · ${f('outOfStock')}`}<//>`),
        feed.products.length > SHOWN ? html`<${FactLine} key="more">${f('more', { n: feed.products.length - SHOWN })}<//>` : null,
        feed.skipped.length ? html`<${FactLine} key="left"><${Mark} kind="status" tone="attention">${f('leftOut', { n: feed.skipped.length })}<//><//>` : null,
        ...skipped.map((s) => html`<${FactLine} key=${s.sku}>${s.title}: ${f(`skip.${s.code}`, {
          // A currency this page has a word for is said in words ("in dollars"); any other by its code.
          currency: s.code === 'other_currency' && feed.currencies.includes(s.currency) ? f(`in.${s.currency}`) : (s.currency || ''),
          feed: f(`in.${feed.currency}`),
        })}<//>`),
        feed.skipped.length > SHOWN ? html`<${FactLine} key="moreLeft">${f('more', { n: feed.skipped.length - SHOWN })}<//>` : null,
      ].filter(Boolean),
    },
  ];

  return html`
    ${head}
    <${Check} checked=${feed.enabled} onChange=${(on) => save({ enabled: on })} help="aiVisibility.productFeeds">${f('on')}<//>
    ${feed.node_enabled ? null : html`<${Note} kind="quiet">${f('nodeOff')}<//>`}
    ${feed.enabled ? null : html`<${Note} kind="quiet">${f('offNote')}<//>`}
    ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
    ${message ? html`<${Note} kind="message">${message}<//>` : null}
    <${Facts} wide rows=${rows} />`;
}
