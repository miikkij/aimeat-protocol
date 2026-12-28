/**
 * @file online-copy.js
 * @description The page that copies the person's online AIMEAT to this computer, and the one line
 *   about it on other pages (#copyLine). The app does the work and keeps the state: this script
 *   reads online_status, draws it, and reads it again when an `online-copy` event has no payload.
 *   An event with a payload is progress. Answers and names enter through textContent only.
 * @version-history 2026-12-23: first version.
 *   2026-12-28: the report says which apps may be open to more people here than online, what outside
 *     apps stored, and which records had an end.
 */
(() => {
  'use strict';
  const invoke = window.__TAURI__?.core?.invoke;
  const $ = (id) => document.getElementById(id);
  const line = $('copyLine'), page = $('makeForm');
  const lang = () => (COPY_STRINGS[document.documentElement.lang] ? document.documentElement.lang : 'en');
  const words = () => COPY_STRINGS[lang()];
  const fill = (text, vars = {}) => Object.entries(vars).reduce((all, [name, value]) => all.split('{' + name + '}').join(String(value)), text);
  const t = (key, vars) => fill(words()[key], vars);
  const el = (tag, className = '', text = '') => { const e = document.createElement(tag); if (className) e.className = className; if (text) e.textContent = text; return e; };
  const button = (className, text, label, press) => { const b = el('button', className, text); b.type = 'button'; b.setAttribute('aria-label', label); b.addEventListener('click', press); return b; };

  let status = null;      // what online_status answered last
  let plan = null;        // the parts with their sizes, or null
  let planState = '';     // '' | 'reading' | an error
  let chosen = null;      // the ids of the parts, once the plan is here
  let report = null;      // what the last import did
  let problem = null;     // the last error, kept until the next piece of work
  let local = null;       // the state of the AIMEAT on this computer
  let bringing = null;    // the copy the import dialog is about

  const number = (n) => Number(n || 0).toLocaleString(lang());
  const localeOf = () => ({ fi: 'fi-FI', es: 'es-419' }[lang()] || 'en-GB');
  const when = (iso, style = 'short') => new Date(iso).toLocaleString(localeOf(), { dateStyle: 'long', timeStyle: style });
  function size(bytes) {
    let n = Number(bytes || 0), i = 0;
    while (n >= 1000 && i < 4) { n /= 1000; i++; }
    return n.toLocaleString(lang(), { maximumFractionDigits: n < 10 && i > 1 ? 1 : 0 }) + ' ' + ['B', 'kB', 'MB', 'GB', 'TB'][i];
  }
  /** The sentence for an error of the app: `CODE` or `CODE: detail`. Without a text it is shown as it came. */
  function explain(error) {
    const raw = String(error?.message || error), [, code, detail = ''] = raw.match(/^([A-Z][A-Z_]+)(?::\s*(.*))?$/s) || [];
    const text = code && words().errors[code];
    if (!text) return t('error', { why: raw });
    const [need, free] = detail.split(' ');
    return fill(text, { detail, need: size(need), free: size(free) }).trim();
  }

  // ── The line on the other pages ─────────────────────────────────
  function drawLine() {
    if (!status) return;
    const newest = status.copies[0], failed = status.schedule.enabled && status.schedule.last_error;
    // The front page stays quiet until the person uses this. The Status page always says it.
    line.hidden = !newest && !status.connection && !('always' in line.dataset);
    const link = el('a', '', t('lineOpen')); link.href = 'copy.html';
    line.replaceChildren(newest ? t('lineLast', { date: when(newest.created_at) }) : t('lineNone'), failed ? ' ' + t('lineFailed') : '', ' ', link);
  }

  // ── The page ────────────────────────────────────────────────────
  function drawWork() {
    const running = status?.running, box = $('work');
    box.hidden = !running;
    if (!running) return;
    const { kind, progress } = running;
    const home = { connect: 'connectSection', disconnect: 'connectSection', copy: 'makeSection' }[kind] || 'copiesSection';
    if (box.parentElement !== $(home)) $(home).append(box);
    const fixed = { connect: 'connecting', disconnect: 'disconnecting', delete: 'removing' }[kind];
    const step = words().step[progress.step];
    const text = fixed ? t(fixed) : step ? fill(step, { done: size(progress.done), total: size(progress.total) }) : t('started');
    if ($('workText').textContent !== text) $('workText').textContent = text;
    // The server's own estimate is not a promise, so its bar never says it is ready.
    const share = progress.total > 0 ? Math.min(progress.step === 'server' ? 99 : 100, (progress.done / progress.total) * 100) : null;
    if (share === null) $('workBar').removeAttribute('value'); else $('workBar').value = share;
    $('workHint').textContent = kind === 'connect' ? t('connectingHint') : ['copy', 'import'].includes(kind) ? t('workHint') : '';
    $('cancel').hidden = !['connect', 'copy', 'import'].includes(kind);
  }

  function drawParts() {
    $('planLine').hidden = !planState;
    $('planText').textContent = planState === 'reading' ? t('planning') : planState ? explain(planState) : '';
    $('planRetry').hidden = planState === 'reading';
    $('partsBox').hidden = !plan;
    if (!plan) return;
    const focused = document.activeElement?.dataset?.part;
    $('parts').replaceChildren(...plan.map((part) => {
      const [name, what, count] = words().part[part.id] || [part.id, '', words().partOther];
      const choice = el('div', 'copy-choice'), label = el('label'), box = el('input'), text = el('span'), hint = el('p', 'hint', what);
      box.type = 'checkbox'; box.dataset.part = part.id; box.checked = chosen.has(part.id); box.disabled = !!status.running;
      hint.id = 'part-' + part.id; box.setAttribute('aria-describedby', hint.id);
      box.addEventListener('change', () => { if (box.checked) chosen.add(part.id); else chosen.delete(part.id); drawTotal(); });
      text.append(el('strong', '', name), ' ', el('span', 'copy-size', fill(count, { n: number(part.count) }) + ', ' + size(part.bytes)));
      label.append(box, text); choice.append(label, hint); return choice;
    }));
    if (focused) $('parts').querySelector('[data-part="' + CSS.escape(focused) + '"]')?.focus();
    drawTotal();
  }
  function drawTotal() { $('total').textContent = t('total', { size: size(plan.filter((part) => chosen.has(part.id)).reduce((sum, part) => sum + part.bytes, 0)) }); }

  function drawCopies() {
    $('copiesNone').hidden = status.copies.length > 0;
    $('folder').textContent = t('folder', { folder: status.folder });
    $('copies').replaceChildren(...status.copies.map((copy) => {
      const date = when(copy.created_at), row = el('div', 'poster-row copy-row'), head = el('div', 'copy-row-head'), acts = el('div', 'acts below');
      head.append(el('strong', '', date));
      if (copy.encrypted) head.append(el('span', 'poster-chip', t('locked')));
      if (copy.imported_at) head.append(el('span', 'poster-chip', t('brought', { date: when(copy.imported_at) })));
      const bring = button('poster-action', t('bring'), t('ofCopy', { what: t('bring'), date }), () => openBring(copy));
      const remove = button('poster-action', t('remove'), t('ofCopy', { what: t('remove'), date }), () => askRemove(copy));
      bring.disabled = remove.disabled = !!status.running;
      acts.append(bring, remove);
      row.append(head, el('p', 'copy-size', copy.owner + ' · ' + copy.base_url.replace(/^https?:\/\//, '') + ' · ' + size(copy.bytes)), acts);
      return row;
    }));
  }

  function drawSchedule() {
    const s = status.schedule, connected = !!status.connection;
    $('schedule').checked = s.enabled; $('schedule').disabled = !connected; $('days').value = String(s.days); $('days').disabled = !connected;
    const newest = status.copies.find((copy) => copy.owner === status.connection?.owner && copy.base_url === status.connection?.address);
    const next = newest ? new Date(newest.created_at).getTime() + s.days * 86400000 : 0;
    const on = next > Date.now() ? t('scheduleOn', { date: when(next) }) : t('scheduleSoon');
    $('scheduleState').textContent = !connected ? t('scheduleFirst') : !s.enabled ? t('scheduleOff') : s.last_error ? t('scheduleFailed', { why: explain(s.last_error) }) : on;
  }

  function drawReport() {
    const box = $('report'); box.hidden = !report;
    if (!report) return;
    const list = (items) => { const ul = el('ul'); ul.append(...items.map((text) => el('li', '', text))); return ul; };
    const count = (what, c) => t('reportCount', { what: t(what), added: number(c.added), kept: number(c.kept), failed: number(c.failed) });
    const lines = [count('reportNotes', report.notes), count('reportFiles', report.files), count('reportApps', report.apps)];
    if (report.shared_notes_left) lines.push(t('reportShared', { n: number(report.shared_notes_left) }));
    if (report.server_records_left) lines.push(t('reportServer', { n: number(report.server_records_left) }));
    if (report.app_spaces_left) lines.push(t('reportSpaces'));
    if (report.outside_apps_left.length) lines.push(t('reportOutside', { names: report.outside_apps_left.join(', ') }));
    if (report.notes_ended) lines.push(t('reportEnded', { n: number(report.notes_ended) }));
    if (report.note_ends_unknown) lines.push(t('reportNoEnds'));
    if (report.agents_not_here.length) lines.push(t('reportAgents', { names: report.agents_not_here.join(', ') }));
    if (report.apps_with_new_code.length) lines.push(t('reportCodes', { names: report.apps_with_new_code.join(', ') }));
    if (report.apps_access_not_kept.length) lines.push(t('reportAccess', { names: report.apps_access_not_kept.join(', ') }));
    if (report.apps_access_unknown.length) lines.push(t('reportAccessUnknown', { names: report.apps_access_unknown.join(', ') }));
    box.replaceChildren(el('h3', 'help-title', t('reportTitle')), list(lines));
    if (report.problems.length) {
      const failures = report.problems.map((p) => (p.name ? p.name + ': ' : '') + (words().errors[p.reason] || p.reason));
      if (report.problems_left_out) failures.push(t('reportMore', { n: number(report.problems_left_out) }));
      box.append(el('p', 'poster-label below', t('reportProblems')), list(failures));
    }
  }

  function drawProblem() { $('problem').hidden = !problem; $('problem').textContent = problem ? explain(problem) : ''; }

  function draw() {
    if (line) drawLine();
    if (!page) return;
    for (const item of document.querySelectorAll('[data-copy-text]')) item.textContent = t(item.dataset.copyText);
    document.title = 'AIMEAT · ' + t('title');
    drawProblem();
    if (!status) return;
    const c = status.connection, busy = !!status.running;
    $('connectForm').hidden = !!c || status.running?.kind === 'connect'; $('connected').hidden = !c;
    if (c) { $('account').textContent = c.owner + ' · ' + c.address.replace(/^https?:\/\//, ''); $('computer').textContent = c.name; $('since').textContent = when(c.connected_at); }
    $('makeFirst').hidden = !!c; $('makeForm').hidden = !c || status.running?.kind === 'copy';
    for (const id of ['connect', 'disconnect', 'make']) $(id).disabled = busy;
    if (planState || !plan) $('make').disabled = true;
    drawParts(); drawCopies(); drawSchedule(); drawReport(); drawWork();
  }

  // ── What the person does ────────────────────────────────────────
  let toastTimer = 0;
  function say(text) { const box = $('toast'); box.textContent = text; box.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { box.hidden = true; }, 6000); }
  const toast = (key, vars) => say(t(key, vars));

  async function refresh() {
    try { status = await invoke('online_status'); } catch (error) { problem = error; }
    if (page && status?.connection && !plan && !planState) readPlan();
    if (!status?.connection) { plan = null; planState = ''; }
    draw();
  }
  async function readPlan() {
    planState = 'reading'; draw();
    try {
      const read = (await invoke('online_plan')).parts;
      const last = status.parts;
      chosen = new Set(read.filter((part) => (last ? last.includes(part.id) : part.default)).map((part) => part.id));
      plan = read; planState = '';
    } catch (error) { planState = String(error); }
    draw();
  }
  /** One piece of work: its error stays on the page, except a stop the person asked for. */
  async function work(command, args, done) {
    problem = null; draw();
    try { const answer = await invoke(command, args); await refresh(); done?.(answer); return true; }
    catch (error) {
      if (String(error) === 'CANCELLED') { await refresh(); say(words().errors.CANCELLED); return false; }
      problem = error; await refresh(); $('problem').scrollIntoView({ block: 'center' }); return false;
    }
  }

  let answer = null;
  function ask(title, text, yes, act) {
    $('askTitle').textContent = title; $('askText').textContent = text; $('askYes').textContent = yes; answer = act;
    $('ask').showModal(); $('askNo').focus();
  }
  const askRemove = (copy) => ask(t('removeAsk'), t('removeText', { date: when(copy.created_at), size: size(copy.bytes) }), t('remove'),
    () => work('online_delete_copy', { id: copy.id }, () => toast('removed')));

  function drawBring() {
    const ready = local?.state === 'ready';
    $('bringReady').hidden = !ready; $('bringStopped').hidden = ready; $('bringStart').disabled = !ready;
    $('copyPasswordField').hidden = !bringing?.encrypted;
  }
  async function openBring(copy) {
    bringing = copy; $('bringProblem').hidden = true;
    try { local = await invoke('get_node_status'); } catch { local = null; }
    drawBring(); $('bring').showModal();
  }
  function closeBring() { for (const id of ['copyPassword', 'localPassword', 'localCode']) $(id).value = ''; $('bring').close(); }
  async function bringIn(event) {
    event.preventDefault();
    const refuse = (text) => { $('bringProblem').textContent = text; $('bringProblem').hidden = false; };
    const username = $('localUser').value.trim(), password = $('localPassword').value, code = $('localCode').value.trim(), copyPassword = $('copyPassword').value;
    if (bringing.encrypted && !copyPassword) { refuse(words().errors.BACKUP_PASSWORD_REQUIRED); return; }
    if (!username || !password) { refuse(t('needBoth')); return; }
    const six = /^\d{6}$/.test(code), port = local.port;
    let token;
    $('bringStart').disabled = true;
    try { token = await invoke('node_login_with_code', { port, username, password, totpCode: six ? code : null, backupCode: code && !six ? code : null }); }
    catch (error) { refuse(t('signInFailed', { why: String(error) })); return; }
    finally { $('bringStart').disabled = false; }
    const id = bringing.id; closeBring(); report = null;
    work('online_import', { id, port, token, password: bringing.encrypted ? copyPassword : null }, (made) => { report = made; draw(); $('report').focus(); });
  }

  function make(event) {
    event.preventDefault();
    const password = $('protect').checked ? $('password').value : null;
    if (password !== null) {
      const wrong = password.length < 12 || !password.trim() ? 'passwordShort' : password !== $('passwordAgain').value ? 'passwordsDiffer' : null;
      $('passwordHint').textContent = t(wrong || 'passwordHint');
      if (wrong) { $(wrong === 'passwordShort' ? 'password' : 'passwordAgain').focus(); return; }
    }
    $('password').value = $('passwordAgain').value = '';
    work('online_make_copy', { parts: [...chosen], password }, ({ copy, warning }) => {
      if (warning) toast('madeRemain'); else toast('made', { size: size(copy.bytes) });
      $('copiesSection').scrollIntoView({ block: 'nearest' });
    });
  }
  const setSchedule = () => work('online_set_schedule', { enabled: $('schedule').checked, days: Number($('days').value) });

  if (page) {
    $('connectForm').addEventListener('submit', (event) => { event.preventDefault(); work('online_connect', { address: $('address').value.trim(), lang: lang() }, () => toast('connectDone')); });
    $('disconnect').addEventListener('click', () => ask(t('disconnectAsk'), t('disconnectText'), t('disconnect'), () => work('online_disconnect', {}, (untold) => toast(untold ? 'disconnectedHere' : 'disconnected'))));
    $('makeForm').addEventListener('submit', make);
    $('protect').addEventListener('change', () => { $('passwords').hidden = !$('protect').checked; });
    $('planRetry').addEventListener('click', readPlan);
    $('cancel').addEventListener('click', () => invoke('online_cancel'));
    $('openFolder').addEventListener('click', () => work('online_open_folder'));
    $('schedule').addEventListener('change', setSchedule); $('days').addEventListener('change', setSchedule);
    $('askNo').addEventListener('click', () => $('ask').close());
    $('askYes').addEventListener('click', () => { $('ask').close(); answer(); });
    $('bringForm').addEventListener('submit', bringIn); $('bringBack').addEventListener('click', closeBring);
  }
  document.addEventListener('desktop-language-change', draw);
  draw();
  if (!invoke) { if (page) { $('problem').hidden = false; $('problem').textContent = t('noBackend'); } return; }
  window.__TAURI__.event?.listen('online-copy', (event) => {
    if (!event.payload || !status?.running) { refresh(); return; }
    status.running.progress = event.payload;
    if (page) drawWork();
  }).catch(() => {});
  refresh();
})();
