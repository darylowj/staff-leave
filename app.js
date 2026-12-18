// Staff Leave app. Plain JavaScript, no build step.
'use strict';
const CFG = window.LEAVE_CONFIG;
const T = window.I18N;
const app = document.getElementById('app');
const S = {
  token: localStorage.getItem('sl_token') || '',
  lang: localStorage.getItem('sl_lang') || 'en',
  screen: 'loading', authMode: 'staff', me: null, mode: 'mgmt',
  tab: 'home', mtab: 'req', company: localStorage.getItem('sl_company') || 'all',
  requests: [], holidays: [], sent: '', form: {},
  m: { pending: [], staff: [], mgmtTeam: null, cal: null, month: null, day: null, staffId: null, detail: null, hyear: null, hols: [] },
  sheet: null, busy: false, error: ''
};
const KINDS = ['annual', 'emergency', 'maternity', 'paternity', 'compassionate', 'unpaid'];
const LOCALE = { en: 'en-GB', ms: 'ms-MY', bn: 'bn-BD', my: 'my-MM' };
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ------------------------------------------------------------ helpers
function t(k, vars) {
  let s = (T[S.lang] && T[S.lang][k]) || T.en[k] || k;
  if (vars) for (const v in vars) s = s.replace('{' + v + '}', vars[v]);
  return s;
}
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isWorkerView = () => S.me && (S.me.role === 'worker' || S.mode === 'self');
const loc = () => (isWorkerView() || S.screen === 'login' ? LOCALE[S.lang] : 'en-GB');
function fmtDate(d, opts) {
  if (!d) return '';
  const dt = new Date(d + (String(d).length === 10 ? 'T00:00:00' : ''));
  try { return dt.toLocaleDateString(loc(), opts || { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return d; }
}
function fmtRange(a, b) {
  if (a === b) return fmtDate(a);
  return fmtDate(a, { day: 'numeric', month: 'short' }) + ' – ' + fmtDate(b);
}
const num = (n) => { n = Number(n); return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ''); };
const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = () => (S.me && S.me.today) || iso(new Date());
const kindLabel = (k) => k === 'sick' ? t('sick') : k === 'hospital' ? t('hospital') : t(k);
const mKind = (k) => ({ annual: 'Annual leave', emergency: 'Emergency leave', maternity: 'Maternity leave', paternity: 'Paternity leave', compassionate: 'Compassionate leave', unpaid: 'Unpaid leave', sick: 'Sick day', hospital: 'Hospitalisation' }[k] || k);
const MERR = { E_DENIED: 'You are not allowed to do that.', E_REASON: 'Please give a reason for the worker.', E_ALREADY_DECIDED: 'Someone has already answered this request.', E_PASSWORD_SHORT: 'Passwords need at least 8 characters.', E_NAME: 'Please enter a name.', E_COMPANY: 'Please choose a company.', E_FILE_TYPE: 'Only PDF or photos can be uploaded.', E_FILE_BIG: 'That file is too large (6 MB at most).', E_INPUT: 'Please check what you entered.', E_ALREADY_SET_UP: 'This app is already set up. Please sign in.', E_NOT_FOUND: 'That could not be found. It may have been removed.' };
const errText = (code) => (isWorkerView() || !MERR[code]) ? t(T.en[code] ? code : 'E_OTHER') : MERR[code];

async function rpc(fn, args = {}) {
  const headers = { 'content-type': 'application/json', apikey: CFG.key };
  if (/^eyJ/.test(CFG.key)) headers.authorization = 'Bearer ' + CFG.key;
  let r;
  try { r = await fetch(CFG.url.replace(/\/$/, '') + '/rest/v1/rpc/' + fn, { method: 'POST', headers, body: JSON.stringify(args) }); }
  catch { throw Object.assign(new Error('E_NET'), { code: 'E_NET' }); }
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch { }
  if (!r.ok) {
    const code = (j && /^E_[A-Z_]+$/.test(j.message || '')) ? j.message : 'E_OTHER';
    if (code === 'E_OTHER') console.error(fn, r.status, text);
    if (code === 'E_SESSION' && fn !== 'login') { signOutLocal(); }
    throw Object.assign(new Error(code), { code });
  }
  return j;
}
const call = (fn, args) => rpc(fn, Object.assign({ p_token: S.token }, args));

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, 3500);
}
async function busy(fn) {
  if (S.busy) return;
  S.busy = true; document.body.classList.add('busy');
  try { await fn(); } catch (e) { toast(errText(e.code || 'E_OTHER')); console.error(e); }
  finally { S.busy = false; document.body.classList.remove('busy'); }
}

// images: shrink a phone photo before upload
function readImage(file, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, maxDim / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL('image/jpeg', quality);
      resolve({ mime: 'image/jpeg', data: dataUrl.split(',')[1], dataUrl, w: c.width, h: c.height });
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(Object.assign(new Error('E_FILE_TYPE'), { code: 'E_FILE_TYPE' })); };
    img.src = url;
  });
}
const fileToBase64 = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(file); });
async function photosToPdf(files) {
  const doc = await PDFLib.PDFDocument.create();
  for (const f of files) {
    const im = await readImage(f, 2000, 0.75);
    const jpg = await doc.embedJpg(Uint8Array.from(atob(im.data), (c) => c.charCodeAt(0)));
    const w = 595, h = Math.round(595 * im.h / im.w);
    doc.addPage([w, h]).drawImage(jpg, { x: 0, y: 0, width: w, height: h });
  }
  return await doc.saveAsBase64();
}
async function openFile(id) {
  const f = await call('get_file', { p_id: id });
  const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: f.mime }));
  if (f.mime.startsWith('image/')) {
    S.sheet = { kind: 'image', url, name: f.name }; render();
  } else {
    const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener';
    if (/Android/.test(navigator.userAgent)) a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
  }
}

// files shared in from another app (Android Share menu); the service worker parks them in a cache
const SHARE_CACHE = 'staff-leave-share';
async function sharedFiles() {
  if (!('caches' in window)) return [];
  try {
    const c = await caches.open(SHARE_CACHE), out = [];
    for (const k of await c.keys()) {
      const r = await c.match(k); if (!r) continue;
      const blob = await r.blob();
      out.push(new File([blob], decodeURIComponent(r.headers.get('X-Name') || 'shared.pdf'), { type: r.headers.get('Content-Type') || blob.type }));
    }
    return out;
  } catch { return []; }
}
async function clearShared() {
  try { if ('caches' in window) await caches.delete(SHARE_CACHE); } catch { }
  if (location.search.includes('shared=')) history.replaceState(null, '', location.pathname);
}
async function checkShared() {
  const files = (await sharedFiles()).filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name) || f.type.startsWith('image/'));
  if (!files.length) { if (location.search.includes('shared=')) { await clearShared(); toast('Only PDFs and photos can be shared into this app.'); } return; }
  if (!S.me || S.me.role !== 'owner') { await clearShared(); toast('Only owners can save shared files as contracts.'); return; }
  const list = await call('m_staff_list', { p_company: 'all' });
  S.sheet = { kind: 'shared', files, staff: list.staff.filter((s) => s.status === 'active') };
  render();
}
// one PDF from what was shared: a single PDF as is, photos joined, several PDFs merged
async function sharedToPdf(files) {
  const pdfs = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)), imgs = files.filter((f) => !pdfs.includes(f));
  if (pdfs.length === 1 && !imgs.length) return { name: pdfs[0].name, data: await fileToBase64(pdfs[0]), size: pdfs[0].size };
  const doc = await PDFLib.PDFDocument.create();
  for (const f of pdfs) {
    const src = await PDFLib.PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true });
    (await doc.copyPages(src, src.getPageIndices())).forEach((p) => doc.addPage(p));
  }
  for (const f of imgs) {
    const im = await readImage(f, 2000, 0.75);
    const jpg = await doc.embedJpg(Uint8Array.from(atob(im.data), (c) => c.charCodeAt(0)));
    const w = 595, h = Math.round(595 * im.h / im.w);
    doc.addPage([w, h]).drawImage(jpg, { x: 0, y: 0, width: w, height: h });
  }
  const data = await doc.saveAsBase64();
  return { name: (pdfs[0] ? pdfs[0].name.replace(/\.pdf$/i, '') : 'Contract') + '.pdf', data, size: Math.round(data.length * 3 / 4) };
}

// ------------------------------------------------------------ data loading
async function boot() {
  S.screen = 'loading'; render();
  try {
    if (S.token) { await loadMe(); return; }
    const st = await rpc('setup_status');
    S.screen = st.needs_setup ? 'setup' : 'login';
  } catch (e) {
    S.screen = S.token ? 'loading' : 'login';
    if (e.code === 'E_NET') S.error = t('E_NET');
    if (!S.token) S.screen = 'login';
  }
  render();
}
async function loadMe() {
  S.me = await call('me');
  if (S.me.role === 'worker') { S.lang = S.me.lang || S.lang; localStorage.setItem('sl_lang', S.lang); }
  if (S.me.role === 'manager') S.company = S.me.company_id;
  S.screen = 'app';
  if (S.me.role === 'worker' || S.mode === 'self') await loadWorker(); else await loadMgmt();
  render();
  await checkShared();
}
async function loadWorker() {
  const yr = Number(today().slice(0, 4));
  [S.requests, S.holidays] = await Promise.all([call('my_requests'), call('holidays', { p_year: yr })]);
  if (S.me.role !== 'worker') S.me = await call('me');
}
async function loadMgmt() {
  const tab = S.mtab;
  if (tab === 'req') {
    const now = new Date(today()), mon = new Date(now); mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    const [p, list, cal] = await Promise.all([
      call('m_requests', { p_company: S.company }), call('m_staff_list', { p_company: S.company }),
      call('m_calendar', { p_from: iso(mon), p_to: iso(sun), p_company: S.company })]);
    S.m.pending = p; S.m.staff = list.staff; S.m.mgmtTeam = list.management; S.m.week = cal;
  } else if (tab === 'cal') {
    if (!S.m.month) S.m.month = today().slice(0, 7);
    const [y, m] = S.m.month.split('-').map(Number);
    S.m.cal = await call('m_calendar', { p_from: iso(new Date(y, m - 1, 1)), p_to: iso(new Date(y, m, 0)), p_company: S.company });
  } else if (tab === 'workers') {
    if (S.m.staffId) S.m.detail = await call('m_staff_get', { p_id: S.m.staffId });
    else { const list = await call('m_staff_list', { p_company: S.company }); S.m.staff = list.staff; S.m.mgmtTeam = list.management; }
  } else if (tab === 'hols') {
    if (!S.m.hyear) S.m.hyear = Number(today().slice(0, 4));
    S.m.hols = await call('holidays', { p_year: S.m.hyear });
  }
}
async function refresh() { await (isWorkerView() ? loadWorker() : loadMgmt()); render(); }
function signOutLocal() {
  localStorage.removeItem('sl_token'); S.token = ''; S.me = null; S.mode = 'mgmt'; S.screen = 'login'; S.tab = 'home'; S.mtab = 'req';
  S.m = { pending: [], staff: [], mgmtTeam: null, cal: null, month: null, day: null, staffId: null, detail: null, hyear: null, hols: [] };
  S.sheet = null;
}

// ------------------------------------------------------------ render
const ICON = {
  home: '<path d="M3 11l9-7 9 7v9h-6v-6H9v6H3z"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  plus: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 7v10M7 12h10"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  inbox: '<path d="M4 4h16v12H8l-4 4z"/><path d="M9 10l2 2 4-4"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 010 7M18.5 14.8c1.6.8 2.6 2.6 3 5.2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  bell: '<path d="M6 9a6 6 0 0112 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z"/><path d="M10 20a2 2 0 004 0"/>'
};
const icon = (n, s = 22) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg>`;

function render() {
  document.documentElement.lang = isWorkerView() || S.screen === 'login' ? S.lang : 'en';
  document.title = S.me && !isWorkerView() ? 'Staff Leave · Management' : t('appName');
  let html;
  if (S.screen === 'loading') html = `<div class="center"><p class="muted">${t('loading')}</p></div>`;
  else if (S.screen === 'setup') html = renderSetup();
  else if (S.screen === 'login') html = renderLogin();
  else html = isWorkerView() ? renderWorker() : renderMgmt();
  app.innerHTML = html + renderSheet();
  const focus = app.querySelector('[data-autofocus]'); if (focus) focus.focus();
}

function langPills() {
  return `<div class="pills" role="group" aria-label="Language">${[['en', 'EN'], ['ms', 'BM'], ['bn', 'বাংলা'], ['my', 'မြန်မာ']].map(([c, l]) =>
    `<button class="pill ${S.lang === c ? 'on' : ''}" data-act="lang" data-v="${c}" aria-pressed="${S.lang === c}">${l}</button>`).join('')}</div>`;
}

function renderSetup() {
  return `<div class="auth"><div class="authbox">
    <p class="eyebrow">NEUEPLAS · UNIP</p><h1>First-time setup</h1>
    <p class="muted">Create the first management account. You'll sign in with ID <b>MG-01</b> and this password. You can add Rahul, Jun and the workers afterwards.</p>
    <form data-submit="setup" class="stack">
      <label class="fld">Your name<input name="name" required autocomplete="name" data-autofocus></label>
      <label class="fld">Password (at least 8 characters)<input name="pw" type="password" required minlength="8" autocomplete="new-password"></label>
      <label class="fld">Type the password again<input name="pw2" type="password" required minlength="8" autocomplete="new-password"></label>
      <button class="btn primary big">Create account</button>
    </form></div></div>`;
}

function renderLogin() {
  const mg = S.authMode === 'mgmt';
  return `<div class="auth"><div class="authbox">
    <p class="eyebrow">NEUEPLAS · UNIP</p><h1>${mg ? 'Management' : t('signIn')}</h1>
    ${mg ? '' : langPills()}
    <form data-submit="login" class="stack">
      <label class="fld">${mg ? 'Management ID' : t('staffId')}<input name="code" required autocomplete="username" autocapitalize="characters" spellcheck="false" placeholder="${mg ? 'MG-01' : 'NP-001'}" class="mono"></label>
      <label class="fld">${mg ? 'Password' : t('pin')}<input name="secret" type="password" required autocomplete="current-password" ${mg ? '' : 'inputmode="numeric" maxlength="6" pattern="[0-9]{6}"'} class="mono"></label>
      ${S.error ? `<p class="err" role="alert">${esc(S.error)}</p>` : ''}
      <button class="btn ${mg ? 'dark' : 'primary'} big">${mg ? 'Sign in to management' : t('signIn')}</button>
    </form>
    ${mg ? '' : `<p class="muted">${t('forgot')}</p>`}
    <button class="link" data-act="authMode">${mg ? '‹ ' + t('staffSignIn') : t('mgmtSignIn') + ' ›'}</button>
  </div></div>`;
}

// ------------------------------------------------------------ worker screens
function renderWorker() {
  const me = S.me, my = me.malaysian;
  if (!my && S.tab === 'leave') S.tab = 'home';
  const nav = [['home', 'home', t('home')], ...(my ? [['leave', 'cal', t('leaveTab')]] : []), ['sick', 'plus', t('sickTab')], ['hols', 'flag', t('holidays')]];
  let body = '';
  if (S.tab === 'home') body = workerHome();
  else if (S.tab === 'leave') body = S.sent === 'leave' ? sentBox(t('sentLeave')) : leaveForm(false);
  else if (S.tab === 'sick') body = S.sent === 'sick' ? sentBox(t('sentSick')) : sickForm(false);
  else body = holidayList();
  return `<div class="shell">
    <header class="top">
      <div class="row between">
        <div><p class="eyebrow">${esc((me.company || '').toUpperCase())} · ${esc(me.code)}</p><p class="hello">${t('hello')}, ${esc(me.name.split(' ')[0])}</p></div>
        ${me.role !== 'worker' ? `<button class="btn small" data-act="mode" data-v="mgmt">Management</button>` : `<button class="avatar" data-act="account" aria-label="${t('signOut')}">${esc(initials(me.name))}</button>`}
      </div>
      ${langPills()}
    </header>
    <main class="main">${body}</main>
    <nav class="nav">${nav.map(([k, i, l]) => `<button data-act="tab" data-v="${k}" class="${S.tab === k ? 'on' : ''}" aria-current="${S.tab === k ? 'page' : 'false'}">${icon(i)}<span>${l}</span></button>`).join('')}</nav>
  </div>`;
}
const initials = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const sentBox = (msg) => `<div class="okbox" role="status">${msg}</div><button class="btn big" data-act="tab" data-v="home">${t('home')}</button>`;

function workerHome() {
  const me = S.me, b = me.balances || {};
  const notices = (me.notices || []).map((n) => {
    const r = n.request, what = kindLabel(r.kind) + ', ' + fmtRange(r.start_date, r.end_date);
    const cls = n.kind === 'approved' ? 'ok' : 'bad';
    const txt = n.kind === 'approved' ? t('nApproved', { x: what }) : n.kind === 'rejected' ? t('nRejected', { x: what }) : t('nCancelled', { x: what });
    return `<div class="notice ${cls}" role="status">${icon('bell', 20)}<div><b>${esc(txt)}</b>${r.reject_reason ? `<br>${t('reasonWas')}: ${esc(r.reject_reason)}` : ''}</div></div>`;
  }).join('');
  const card = (label, x, color, extra = '') => `<div class="card bal"><span class="lbl">${label}</span><span class="big" style="color:${color}">${num(x.left)}<small> / ${num(x.total)}</small></span><span class="muted sm">${t('daysLeft')}</span>${extra}</div>`;
  const reqs = S.requests.length ? S.requests.map((r) => {
    const canCancel = r.status === 'pending' || (r.status === 'approved' && r.start_date > today());
    return `<div class="card row between">
      <div><b>${esc(kindLabel(r.kind))}</b><div class="muted sm">${fmtRange(r.start_date, r.end_date)} · ${num(r.days)} ${Number(r.days) === 1 ? t('day') : t('days')}</div>
      ${r.reject_reason ? `<div class="sm bad-t">${t('reasonWas')}: ${esc(r.reject_reason)}</div>` : ''}</div>
      <div class="col end"><span class="tag ${r.status}">${t(r.status)}</span>${canCancel ? `<button class="btn small danger" data-act="cancelReq" data-id="${r.id}">${t('cancel')}</button>` : ''}</div>
    </div>`;
  }).join('') : `<p class="muted">${t('noRequests')}</p>`;
  return `${notices ? notices + `<button class="btn small" data-act="readNotices">${t('ok')}</button>` : ''}
    <div class="grid ${me.malaysian ? 'two' : ''}">
      ${me.malaysian ? card(t('annual'), b.annual, '#1D4ED8', `<span class="sm warn-t">${t('useBy')}</span>`) : ''}
      ${card(t('sick'), b.sick, '#C2410C')}
    </div>
    <div class="stack">
      ${me.malaysian ? `<button class="btn primary big" data-act="tab" data-v="leave">${t('applyLeave')}</button>` : ''}
      <button class="btn big sickbtn" data-act="tab" data-v="sick">${t('submitSick')}</button>
    </div>
    <h2>${t('myRequests')}</h2>${reqs}
    <div class="card row between"><div><b>${t('contract')}</b><div class="muted sm">${me.contract ? esc(me.contract.name) : t('noContract')}</div></div>
      ${me.contract ? `<button class="btn small" data-act="file" data-id="${me.contract.id}">${t('view')}</button>` : ''}</div>
    ${me.role === 'worker' ? `<button class="link" data-act="account">${t('changePin')} · ${t('signOut')}</button>` : ''}`;
}

function leaveForm(forWorker) {
  const f = S.form;
  const kinds = forWorker && f.staffObj && !f.staffObj.malaysian ? [] : KINDS;
  const lbl = forWorker ? mKind : kindLabel;
  return `${forWorker ? '' : `<h2 class="h1">${t('applyLeave')}</h2>`}
    <form data-submit="apply" class="stack" data-kind="leave">
      <label class="fld">${forWorker ? 'Leave type' : t('leaveType')}<select name="kind">${kinds.map((k) => `<option value="${k}" ${f.kind === k ? 'selected' : ''}>${lbl(k)}</option>`).join('')}</select></label>
      <div class="grid two">
        <label class="fld">${forWorker ? 'From' : t('from')}<input type="date" name="start" required value="${f.start || ''}" data-change="dates"></label>
        <label class="fld">${forWorker ? 'To' : t('to')}<input type="date" name="end" required value="${f.end || ''}" data-change="dates"></label>
      </div>
      <label class="check"><input type="checkbox" name="half" data-change="dates"> ${forWorker ? 'Half day (one day only)' : t('halfDay')}</label>
      <label class="fld">${forWorker ? 'Reason (optional)' : t('reason')}<textarea name="reason" rows="2" maxlength="500"></textarea></label>
      <p class="hint" id="dayCount"></p>
      <button class="btn primary big">${forWorker ? 'Submit for worker' : t('submit')}</button>
    </form>`;
}
function sickForm(forWorker) {
  const f = S.form;
  return `${forWorker ? '' : `<h2 class="h1">${t('submitSick')}</h2>`}
    <form data-submit="apply" class="stack" data-kind="sick">
      <div class="grid two">
        <label class="fld">${forWorker ? 'From' : t('from')}<input type="date" name="start" required value="${f.start || today()}" max="${today()}" data-change="dates"></label>
        <label class="fld">${forWorker ? 'To' : t('to')}<input type="date" name="end" required value="${f.end || today()}" max="${today()}" data-change="dates"></label>
      </div>
      <div class="fld">${forWorker ? 'MC photo (optional when submitting for a worker)' : t('mcPhoto')}
        <label class="photo">${f.mc ? `<img src="${f.mc.dataUrl}" alt=""><span class="sm">${forWorker ? 'Take again' : t('retake')}</span>` : `${icon('camera', 28)}<span>${forWorker ? 'Take photo of MC' : t('takePhoto')}</span>`}
          <input type="file" accept="image/*" capture="environment" data-change="mc" class="sr"></label>
      </div>
      <div class="fld">${forWorker ? 'Admitted to hospital?' : t('hospitalised')}
        <div class="seg"><button type="button" class="${f.hosp ? 'on' : ''}" data-act="hosp" data-v="1">${forWorker ? 'Yes' : t('yes')}</button><button type="button" class="${f.hosp ? '' : 'on'}" data-act="hosp" data-v="0">${forWorker ? 'No' : t('no')}</button></div>
      </div>
      <p class="hint" id="dayCount"></p>
      <button class="btn big sickfill">${forWorker ? 'Submit for worker' : t('submit')}</button>
    </form>`;
}
function holidayList() {
  const hs = S.holidays;
  return `<h2 class="h1">${t('holidays')} ${today().slice(0, 4)}</h2>` + (hs.length ? hs.map((h) => `<div class="card row gap">
    <div class="date"><b>${fmtDate(h.day, { day: 'numeric' })}</b><span>${fmtDate(h.day, { month: 'short' })}</span></div>
    <div><b>${esc(h.name)}</b><div class="muted sm">${fmtDate(h.day, { weekday: 'long' })}</div></div></div>`).join('') : `<p class="muted">${t('noHolidays')}</p>`);
}

// ------------------------------------------------------------ management screens
function renderMgmt() {
  const me = S.me, owner = me.role === 'owner';
  const tabs = [['req', 'inbox', 'Requests'], ['cal', 'cal', 'Calendar'], ['workers', 'people', 'Workers'], ['hols', 'flag', 'Holidays']];
  if (me.company_id) tabs.push(['self', 'user', 'My leave']);
  const comps = owner ? [['neueplas', 'Neueplas'], ['unip', 'Unip'], ['all', 'Both']] : [[me.company_id, me.company + ' only']];
  let body = '';
  if (S.mtab === 'req') body = mRequests();
  else if (S.mtab === 'cal') body = mCalendar();
  else if (S.mtab === 'workers') body = S.m.staffId ? mStaffDetail() : mStaffList();
  else body = mHolidays();
  return `<div class="shell">
    <header class="top dark">
      <div class="row between"><div><p class="hello">Management</p><p class="sm sub">${esc(me.name)} · ${esc(me.code)} · ${owner ? 'both companies' : esc(me.company) + ' manager'}</p></div>
      <button class="btn small ghost" data-act="account">Account</button></div>
      <div class="seg darkseg" role="group" aria-label="Company">${comps.map(([id, l]) => `<button class="${S.company === id ? 'on' : ''}" data-act="company" data-v="${id}" ${owner ? '' : 'disabled'}>${l}</button>`).join('')}</div>
    </header>
    <main class="main">${body}</main>
    <nav class="nav">${tabs.map(([k, i, l]) => `<button data-act="mtab" data-v="${k}" class="${S.mtab === k ? 'on' : ''}" aria-current="${S.mtab === k ? 'page' : 'false'}">${icon(i)}<span>${l}</span></button>`).join('')}</nav>
  </div>`;
}

function mRequests() {
  const p = S.m.pending;
  const cards = p.length ? p.map((r) => {
    const s = r.staff, rejecting = S.form.rejectId === r.id;
    const bal = r.left_after != null ? `Balance after: ${num(r.left_after)} of ${num(r.total)} days` : '';
    return `<div class="card stack-sm">
      <div class="row between"><div><b class="lg">${esc(s.name)}</b><div class="muted sm">${esc(s.code)} · ${esc(s.company)} · ${esc(s.nationality)}</div></div>
        <span class="tag ${['sick', 'hospital'].includes(r.kind) ? 'sick' : 'annual'}">${mKind(r.kind)}</span></div>
      <div>${fmtRange(r.start_date, r.end_date)} · <b>${r.half_day ? 'Half day' : num(r.days) + ' working day' + (Number(r.days) === 1 ? '' : 's')}</b>${bal ? `<div class="muted sm">${bal}</div>` : ''}
        ${r.reason ? `<div class="sm">“${esc(r.reason)}”</div>` : ''}${r.created_by_name ? `<div class="muted sm">Submitted by ${esc(r.created_by_name)}</div>` : ''}</div>
      ${r.mc_file_id ? `<button class="btn" data-act="file" data-id="${r.mc_file_id}">View MC photo</button>` : ''}
      ${!r.can_decide ? `<p class="muted sm">Daryl or Rahul will answer this one.</p>` : rejecting ? `
        <form data-submit="reject" data-id="${r.id}" class="stack-sm"><label class="fld">Reason for the worker<textarea name="reason" rows="2" required data-autofocus></textarea></label>
        <div class="row gap"><button type="button" class="btn" data-act="rejectCancel">Back</button><button class="btn dangerfill grow">Send rejection</button></div></form>` : `
        <div class="row gap"><button class="btn danger" data-act="rejectStart" data-id="${r.id}">Reject</button><button class="btn primary grow" data-act="approve" data-id="${r.id}">Approve</button></div>`}
    </div>`;
  }).join('') : `<div class="card muted">Nothing waiting. All caught up.</div>`;
  // annual leave that will be lost on 31 Dec (shown from October)
  const mo = Number(today().slice(5, 7));
  const losing = mo >= 10 ? S.m.staff.filter((s) => s.status === 'active' && s.malaysian && s.balances && s.balances.annual.left > 0) : [];
  const week = S.m.week;
  const off = week ? week.requests.filter((r) => r.status === 'approved' || r.status === 'pending') : [];
  return `<div class="row between"><h2>Waiting for you (${p.filter((r) => r.can_decide).length})</h2><button class="btn small" data-act="forWorker">+ For a worker</button></div>
    ${cards}
    ${losing.length ? `<div class="card warnbox stack-sm"><b>Annual leave lost on 31 Dec</b>${losing.map((s) => `<div class="sm">${esc(s.name)}: ${num(s.balances.annual.left)} days unused</div>`).join('')}</div>` : ''}
    <div class="card stack-sm"><b>Off this week</b>${off.length ? off.map((r) => `<div class="sm">${esc(r.name)}: ${fmtRange(r.start_date, r.end_date)} (${mKind(r.kind).toLowerCase()}${r.status === 'pending' ? ', waiting' : ''})</div>`).join('') : '<div class="muted sm">Everyone is in.</div>'}
      ${week && week.holidays.length ? week.holidays.map((h) => `<div class="sm muted">${fmtDate(h.day)}: ${esc(h.name)}</div>`).join('') : ''}</div>`;
}

function monthOptions() {
  const y = Number(today().slice(0, 4)), out = [];
  for (const yy of [y - 1, y, y + 1]) for (let m = 1; m <= 12; m++) out.push([yy + '-' + String(m).padStart(2, '0'), MONTHS[m - 1] + ' ' + yy]);
  return out;
}
function mCalendar() {
  if (!S.m.month) S.m.month = today().slice(0, 7);
  const [y, m] = S.m.month.split('-').map(Number);
  const cal = S.m.cal || { requests: [], holidays: [] };
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7, dim = new Date(y, m, 0).getDate();
  const color = (r) => ['sick', 'hospital'].includes(r.kind) ? '#EA580C' : r.status === 'pending' ? '#93C5FD' : '#1D4ED8';
  const sel = S.m.day && S.m.day.startsWith(S.m.month) ? S.m.day : (today().startsWith(S.m.month) ? today() : S.m.month + '-01');
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<span></span>');
  for (let d = 1; d <= dim; d++) {
    const ds = S.m.month + '-' + String(d).padStart(2, '0');
    const rs = cal.requests.filter((r) => r.start_date <= ds && r.end_date >= ds), hs = cal.holidays.filter((h) => h.day === ds);
    const dots = [...hs.map(() => '#64748B'), ...rs.map(color)].slice(0, 4).map((c) => `<i style="background:${c}"></i>`).join('');
    cells.push(`<button class="day ${ds === sel ? 'sel' : ''} ${ds === today() ? 'today' : ''}" data-act="day" data-v="${ds}" aria-label="${d} ${MONTHS[m - 1]}, ${rs.length + hs.length} entries">${d}<span class="dots">${dots}</span></button>`);
  }
  const items = [...cal.holidays.filter((h) => h.day === sel).map((h) => `<div class="row gap sm"><i class="dot" style="background:#64748B"></i>${esc(h.name)} · public holiday</div>`),
    ...cal.requests.filter((r) => r.start_date <= sel && r.end_date >= sel).map((r) => `<div class="row gap sm"><i class="dot" style="background:${color(r)}"></i>${esc(r.name)} · ${mKind(r.kind).toLowerCase()}${r.status === 'pending' ? ' (waiting)' : ''}</div>`)];
  return `<label class="row between fld-inline"><b>Month</b><select data-change="month">${monthOptions().map(([v, l]) => `<option value="${v}" ${v === S.m.month ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <div class="card"><div class="calgrid">${DOW.map((d) => `<span class="dow">${d}</span>`).join('')}${cells.join('')}</div></div>
    <div class="legend sm"><span><i class="dot" style="background:#1D4ED8"></i>Leave</span><span><i class="dot" style="background:#93C5FD"></i>Waiting</span><span><i class="dot" style="background:#EA580C"></i>Sick</span><span><i class="dot" style="background:#64748B"></i>Holiday</span></div>
    <div class="card stack-sm"><b>${fmtDate(sel, { weekday: 'long', day: 'numeric', month: 'long' })}</b>${items.length ? items.join('') : '<div class="muted sm">Everyone is in.</div>'}</div>`;
}

function mStaffList() {
  const owner = S.me.role === 'owner', list = S.m.staff;
  const q = (S.m.q || '').toLowerCase();
  const shown = list.filter((s) => !q || (s.name + ' ' + s.code).toLowerCase().includes(q));
  const row = (s) => `<button class="card row between listbtn ${s.status === 'left' ? 'faded' : ''}" data-act="staff" data-id="${s.id}">
    <span><b>${esc(s.name)}</b><span class="muted sm block">${esc(s.code)} · ${esc(s.nationality)} · ${s.years} yr${s.years === 1 ? '' : 's'}${s.role === 'manager' ? ' · manager' : ''}</span></span>
    <span class="sm ${s.status === 'left' ? 'bad-t' : 'muted'} right">${s.status === 'left' ? 'Left' : (s.malaysian ? 'AL ' + num(s.balances.annual.left) + ' · ' : '') + 'SL ' + num(s.balances.sick.left)}</span></button>`;
  return `<div class="row between"><h2>${list.filter((s) => s.status === 'active').length} people</h2>${owner ? `<button class="btn small primary" data-act="addStaff">+ Add person</button>` : ''}</div>
    <input class="search" type="search" placeholder="Search name or ID" value="${esc(S.m.q || '')}" data-change="q" aria-label="Search workers">
    ${shown.map(row).join('') || '<p class="muted">No one here yet.</p>'}
    ${owner && S.m.mgmtTeam ? `<div class="card stack-sm"><b>Management team</b>${S.m.mgmtTeam.map((s) => `<button class="row between listbtn plain" data-act="staff" data-id="${s.id}"><span><b>${esc(s.name)}</b> · ${esc(s.code)}</span><span class="muted sm">${s.role === 'owner' ? 'Both companies' : esc(s.company) + ' only'}</span></button>`).join('')}</div>` : ''}`;
}

function mStaffDetail() {
  const d = S.m.detail;
  if (!d) return `<p class="muted">Loading…</p>`;
  const b = d.balances, wd = (d.work_days || []).map((n) => DOW[n - 1]).join(', ');
  const bands = (k) => d.bands.filter((x) => x.kind === k).map((x, i, a) => `<tr><td>${a[i + 1] ? `${x.min_years}–${a[i + 1].min_years - 1} yrs` : `${x.min_years}+ yrs`}</td><td>${num(x.days)} days</td></tr>`).join('') || '<tr><td colspan="2" class="muted">Not set</td></tr>';
  return `<button class="link" data-act="staffBack">‹ All people</button>
    <div><h2 class="h1">${esc(d.name)} <span class="muted">${esc(d.code)}</span></h2>
      <p class="muted sm">${d.company ? esc(d.company) + ' · ' : ''}${esc(d.nationality)} · started ${fmtDate(d.start_date)} (${d.years} yr${d.years === 1 ? '' : 's'})${d.role !== 'worker' ? ' · ' + d.role : ''}${d.status === 'left' ? ` · <b class="bad-t">left ${fmtDate(d.left_on)}</b>` : ''}</p></div>
    ${b ? `<div class="grid ${d.malaysian ? 'two' : ''}">${d.malaysian ? `<div class="card bal"><span class="lbl">Annual leave</span><span class="big" style="color:#1D4ED8">${num(b.annual.left)}<small> / ${num(b.annual.total)}</small></span><span class="muted sm">days left</span></div>` : ''}
      <div class="card bal"><span class="lbl">Sick leave</span><span class="big" style="color:#C2410C">${num(b.sick.left)}<small> / ${num(b.sick.total)}</small></span><span class="muted sm">days left · hospital ${num(b.hospital.left)}/60</span></div></div>` : ''}
    ${d.company_id ? `<div class="card stack-sm"><div class="row between"><b>Entitlements from contract</b>${d.can_edit ? '<button class="btn small" data-act="editStaff">Edit</button>' : ''}</div>
      <div class="grid two"><table class="tbl"><caption>Annual</caption>${d.malaysian ? bands('annual') : '<tr><td class="muted">Malaysian workers only</td></tr>'}</table><table class="tbl"><caption>Sick</caption>${bands('sick')}</table></div>
      <p class="muted sm">Years served counts from the start date. Leave year is Jan to Dec; unused annual leave is lost on 31 Dec. Joiners and leavers get a pro-rated share.</p></div>
    <div class="card row between"><div><b>Work week</b><div class="muted sm">${d.work_days.length} days: ${wd}</div></div>${d.can_edit ? '<button class="btn small" data-act="editStaff">Edit</button>' : ''}</div>` : ''}
    <div class="card row between"><div><b>Details</b><div class="muted sm">Phone ${esc(d.phone || 'not set')}</div></div>${d.can_edit ? '<button class="btn small" data-act="editStaff">Edit</button>' : ''}</div>
    ${d.company_id ? `<div class="card stack-sm"><b>Contracts</b>
      ${d.contracts.length ? d.contracts.map((c, i) => `<div class="row between filerow ${i === 0 ? 'cur' : ''}"><span><span class="sm"><b>${esc(c.name)}</b></span><span class="muted sm block">${i === 0 ? 'Current' : 'Previous'} · uploaded ${fmtDate(c.created_at)}</span></span><button class="btn small" data-act="file" data-id="${c.id}">View</button></div>`).join('') : '<p class="muted sm">No contract uploaded yet.</p>'}
      ${d.can_edit ? `<div class="grid two"><label class="btn primary">Upload PDF<input type="file" accept="application/pdf" class="sr" data-change="contractPdf"></label><label class="btn">Photo the pages<input type="file" accept="image/*" multiple class="sr" data-change="contractPhotos"></label></div>
      <p class="muted sm">Photos of each page are joined into one PDF. The worker sees only their current contract.</p>` : ''}</div>` : ''}
    <div class="card row between"><div><b>Sign-in</b><div class="muted sm">ID ${esc(d.code)} · ${d.status === 'left' ? 'switched off' : d.role === 'worker' ? 'PIN set' : 'password set'}</div></div>${d.can_reset && d.status === 'active' ? `<button class="btn small" data-act="resetSecret">${d.role === 'worker' ? 'Reset PIN' : 'Reset password'}</button>` : ''}</div>
    ${d.can_edit && d.id !== S.me.id ? (d.status === 'active' ? `<button class="btn danger big" data-act="markLeft">Mark as left</button>` : `<button class="btn big" data-act="reactivate">Reactivate (came back)</button>`) : ''}
    ${d.requests.length ? `<div class="card stack-sm"><b>Leave this year and last</b>${d.requests.map((r) => `<div class="row between sm"><span>${mKind(r.kind)} · ${fmtRange(r.start_date, r.end_date)} · ${num(r.days)}d</span><span class="tag ${r.status}">${r.status === 'pending' ? 'waiting' : r.status}</span></div>`).join('')}</div>` : ''}
    <div class="card stack-sm"><b>History</b>${d.history.length ? d.history.map((h) => `<div class="sm"><span class="muted">${new Date(h.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}${h.by ? ' · ' + esc(h.by) : ''}</span><br>${esc(h.action)}</div>`).join('') : '<p class="muted sm">Nothing yet.</p>'}</div>`;
}

function mHolidays() {
  if (!S.m.hyear) S.m.hyear = Number(today().slice(0, 4));
  const owner = S.me.role === 'owner', y = S.m.hyear, yy = Number(today().slice(0, 4));
  const cname = (c) => c === 'neueplas' ? 'Neueplas' : c === 'unip' ? 'Unip' : 'Both';
  return `<div class="row between"><label class="fld-inline"><b>Holidays</b> <select data-change="hyear">${[yy - 1, yy, yy + 1].map((v) => `<option ${v === y ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      ${owner ? `<button class="btn small primary" data-act="holAdd">+ Add</button>` : ''}</div>
    <p class="muted sm">${S.m.hols.length} holidays. Malaysian law gives 11 paid public holidays a year: 5 are fixed (National Day, Malaysia Day, Labour Day, the Agong's birthday and the Ruler's birthday) and you choose the other 6.</p>
    ${S.m.hols.map((h) => `<div class="card row between"><span><b>${esc(h.name)}</b><span class="muted sm block">${fmtDate(h.day, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</span></span>
      <span class="col end"><span class="muted sm">${cname(h.company_id)}</span>${owner ? `<button class="btn small" data-act="holEdit" data-id="${h.id}">Edit</button>` : ''}</span></div>`).join('') || '<p class="muted">No holidays for this year yet.</p>'}`;
}

// ------------------------------------------------------------ sheets (pop-up panels)
function renderSheet() {
  const sh = S.sheet;
  if (!sh) return '';
  let inner = '';
  const wk = isWorkerView();
  if (sh.kind === 'shared') {
    inner = `<h2>Save as a contract</h2>
      <div class="stack-sm">${sh.files.map((f) => `<div class="card row between filerow"><span class="sm"><b>${esc(f.name)}</b><span class="muted block">${f.type.startsWith('image/') ? 'Photo' : 'PDF'} · ${f.size < 1e6 ? Math.max(1, Math.round(f.size / 1e3)) + ' KB' : (f.size / 1e6).toFixed(1) + ' MB'}</span></span></div>`).join('')}</div>
      ${sh.files.length > 1 ? '<p class="muted sm">These will be joined into one PDF, in this order.</p>' : ''}
      <form data-submit="sharedSave" class="stack">
        <label class="fld">Whose contract is this?<select name="staff" required><option value="">Choose a person</option>${sh.staff.map((s) => `<option value="${s.id}">${esc(s.name)} · ${esc(s.code)}</option>`).join('')}</select></label>
        <p class="muted sm">It becomes their current contract. Older contracts stay in their history.</p>
        <button class="btn primary big">Save contract</button>
        <button type="button" class="btn" data-act="sharedDiscard">Don't save</button>
      </form>`;
  } else if (sh.kind === 'image') inner = `<img src="${sh.url}" alt="${esc(sh.name)}" class="full">`;
  else if (sh.kind === 'account') {
    const me = S.me, owner = me.role === 'owner';
    inner = `<h2>${esc(me.name)}</h2><p class="muted sm">${esc(me.code)}</p>
      <form data-submit="changeSecret" class="stack">
        <b>${wk ? t('changePin') : 'Change password'}</b>
        <label class="fld">${wk ? t('oldPin') : 'Current password'}<input name="old" type="password" required ${wk ? 'inputmode="numeric" maxlength="6"' : ''} autocomplete="current-password"></label>
        <label class="fld">${wk ? t('newPin') : 'New password (at least 8 characters)'}<input name="new" type="password" required ${wk ? 'inputmode="numeric" maxlength="6" pattern="[0-9]{6}"' : 'minlength="8"'} autocomplete="new-password"></label>
        <button class="btn primary">${wk ? t('save') : 'Save'}</button>
      </form>
      ${owner ? `<div class="stack"><b>Backup</b><p class="muted sm">The free plan has no automatic backups. Download one every week and keep it on your PC.</p><button class="btn" data-act="backup">Download backup</button></div>` : ''}
      <button class="btn danger big" data-act="signOut">${wk ? t('signOut') : 'Sign out'}</button>`;
  } else if (sh.kind === 'forWorker') {
    const opts = S.m.staff.filter((s) => s.status === 'active' && s.id !== S.me.id);
    const sel = S.form.staffObj;
    inner = `<h2>Submit for a worker</h2>
      <label class="fld">Worker<select data-change="forStaff"><option value="">Choose…</option>${opts.map((s) => `<option value="${s.id}" ${sel && sel.id === s.id ? 'selected' : ''}>${esc(s.name)} (${esc(s.code)})</option>`).join('')}</select></label>
      ${sel ? `<div class="seg"><button type="button" class="${S.form.type !== 'sick' ? 'on' : ''}" data-act="forType" data-v="leave" ${sel.malaysian ? '' : 'disabled'}>Leave</button><button type="button" class="${S.form.type === 'sick' ? 'on' : ''}" data-act="forType" data-v="sick">Sick day</button></div>
      ${S.form.type === 'sick' || !sel.malaysian ? sickForm(true) : leaveForm(true)}` : ''}`;
  } else if (sh.kind === 'staffForm') {
    const d = sh.data || {}, isNew = !d.id;
    const bandsOf = (k) => (d.bands || []).filter((x) => x.kind === k);
    const defA = [[0, 8], [2, 12], [5, 16]], defS = [[0, 14], [2, 18], [5, 22]];
    const bandRows = (k, def) => { const have = bandsOf(k); const rows = have.length ? have.map((x) => [x.min_years, x.days]) : def;
      return rows.map(([y, v], i) => `<div class="row gap band" data-band="${k}"><label class="fld">From year<input type="number" min="0" max="50" value="${y}" name="y"></label><label class="fld">Days a year<input type="number" min="0" max="100" step="0.5" value="${v}" name="d"></label>${i ? `<button type="button" class="btn small" data-act="bandDel" aria-label="Remove">✕</button>` : '<span class="bandsp"></span>'}</div>`).join(''); };
    const role = d.role || 'worker';
    inner = `<h2>${isNew ? 'Add a person' : 'Edit ' + esc(d.name)}</h2>
      <form data-submit="staffSave" class="stack">
        <label class="fld">Role<select name="role" data-change="role">${[['worker', 'Worker'], ['manager', 'Manager (one company)'], ['owner', 'Owner (both companies)']].map(([v, l]) => `<option value="${v}" ${role === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="fld">Full name<input name="name" required value="${esc(d.name || '')}"></label>
        <div class="${role === 'owner' ? 'hidden' : 'stack'}" id="workerFields">
          <label class="fld">Company<select name="company_id"><option value="neueplas" ${d.company_id === 'neueplas' ? 'selected' : ''}>Neueplas</option><option value="unip" ${d.company_id === 'unip' ? 'selected' : ''}>Unip</option></select></label>
          <label class="fld">Nationality<input name="nationality" list="nats" value="${esc(d.nationality || 'Malaysian')}"><datalist id="nats"><option>Malaysian</option><option>Bangladeshi</option><option>Myanmar</option><option>Indonesian</option><option>Nepali</option><option>Indian</option></datalist></label>
          <label class="fld">Start date<input name="start_date" type="date" value="${d.start_date || today()}"></label>
          <label class="fld">Contact phone<input name="phone" type="tel" value="${esc(d.phone || '')}"></label>
          <fieldset class="fld"><legend>Work week</legend><div class="days">${DOW.map((n, i) => `<label class="chip"><input type="checkbox" name="wd" value="${i + 1}" ${(d.work_days || [1, 2, 3, 4, 5]).includes(i + 1) ? 'checked' : ''}><span>${n}</span></label>`).join('')}</div></fieldset>
          <fieldset class="fld"><legend>Annual leave by years served (Malaysian workers)</legend><div class="stack-sm" id="band-annual">${bandRows('annual', defA)}</div><button type="button" class="btn small" data-act="bandAdd" data-v="annual">+ Add step</button></fieldset>
          <fieldset class="fld"><legend>Sick leave by years served</legend><div class="stack-sm" id="band-sick">${bandRows('sick', defS)}</div><button type="button" class="btn small" data-act="bandAdd" data-v="sick">+ Add step</button></fieldset>
          <p class="muted sm">Pre-filled with the Employment Act minimums. Change them to match the contract.</p>
        </div>
        ${isNew ? `<label class="fld" id="secretFld">${role === 'worker' ? 'Starting PIN (6 digits)' : 'Starting password (at least 8 characters)'}<input name="secret" required ${role === 'worker' ? 'inputmode="numeric" maxlength="6" pattern="[0-9]{6}"' : 'minlength="8"'} value="${role === 'worker' ? String(Math.floor(100000 + Math.random() * 900000)) : ''}" class="mono"></label>` : ''}
        <button class="btn primary big">${isNew ? 'Add person' : 'Save'}</button>
      </form>`;
  } else if (sh.kind === 'reset') {
    const d = S.m.detail, w = d.role === 'worker';
    inner = `<h2>${w ? 'Reset PIN' : 'Reset password'} for ${esc(d.name)}</h2>
      <form data-submit="resetSecret" class="stack"><label class="fld">${w ? 'New 6-digit PIN' : 'New password (at least 8 characters)'}<input name="secret" required class="mono" ${w ? `inputmode="numeric" maxlength="6" pattern="[0-9]{6}" value="${Math.floor(100000 + Math.random() * 900000)}"` : 'minlength="8"'}></label>
      <p class="muted sm">Give this to them in person. They'll be signed out of their phone.</p><button class="btn primary big">Save</button></form>`;
  } else if (sh.kind === 'left') {
    inner = `<h2>Mark ${esc(S.m.detail.name)} as left</h2>
      <form data-submit="markLeft" class="stack"><label class="fld">Last day<input type="date" name="day" required value="${today()}"></label>
      <p class="muted sm">Their sign-in stops at once. Their history and contracts are kept, and their ID is never given to anyone else. You can reactivate them later.</p>
      <button class="btn dangerfill big">Mark as left</button></form>`;
  } else if (sh.kind === 'holiday') {
    const h = sh.data || {};
    inner = `<h2>${h.id ? 'Edit holiday' : 'Add holiday'}</h2>
      <form data-submit="holSave" class="stack">
        <label class="fld">Date<input type="date" name="day" required value="${h.day || ''}"></label>
        <label class="fld">Name<input name="name" required value="${esc(h.name || '')}" placeholder="e.g. Hari Raya Aidilfitri"></label>
        <label class="fld">For<select name="company"><option value="">Both companies</option><option value="neueplas" ${h.company_id === 'neueplas' ? 'selected' : ''}>Neueplas only</option><option value="unip" ${h.company_id === 'unip' ? 'selected' : ''}>Unip only</option></select></label>
        <button class="btn primary big">Save</button>
        ${h.id ? `<button type="button" class="btn danger" data-act="holDelete">Delete holiday</button>` : ''}
      </form>`;
  }
  return `<div class="scrim" data-act="closeSheet"></div><div class="sheet" role="dialog" aria-modal="true"><button class="x" data-act="closeSheet" aria-label="Close">✕</button>${inner}</div>`;
}

// ------------------------------------------------------------ actions
const A = {
  lang: async (el) => { S.lang = el.dataset.v; localStorage.setItem('sl_lang', S.lang); render(); if (S.token && S.me && S.me.role === 'worker') call('set_lang', { p_lang: S.lang }).catch(() => { }); },
  authMode: () => { S.authMode = S.authMode === 'mgmt' ? 'staff' : 'mgmt'; S.error = ''; render(); },
  tab: (el) => { S.tab = el.dataset.v; S.sent = ''; S.form = {}; render(); if (S.tab === 'home') busy(refresh); else updateCount(); },
  mtab: (el) => {
    const v = el.dataset.v; S.form = {};
    if (v === 'self') { S.mode = 'self'; S.tab = 'home'; return busy(async () => { await loadWorker(); render(); }); }
    S.mtab = v; if (v === 'workers') { S.m.staffId = null; S.m.detail = null; }
    render(); busy(refresh);
  },
  mode: (el) => { S.mode = el.dataset.v; S.form = {}; busy(async () => { await loadMgmt(); render(); }); },
  company: (el) => { S.company = el.dataset.v; localStorage.setItem('sl_company', S.company); S.m.staffId = null; busy(refresh); },
  account: () => { S.sheet = { kind: 'account' }; render(); },
  sharedDiscard: () => { S.sheet = null; render(); clearShared(); },
  closeSheet: () => { if (S.sheet && S.sheet.kind === 'shared') clearShared(); if (S.sheet && S.sheet.url) URL.revokeObjectURL(S.sheet.url); S.sheet = null; S.form = {}; render(); },
  signOut: () => busy(async () => { try { await call('logout'); } catch { } signOutLocal(); render(); }),
  readNotices: () => busy(async () => { await call('read_notices'); S.me.notices = []; render(); }),
  cancelReq: (el) => { if (!confirm(t('confirmCancel'))) return; busy(async () => { await call('cancel_request', { p_id: el.dataset.id }); S.me = await call('me'); await loadWorker(); render(); }); },
  file: (el) => busy(() => openFile(el.dataset.id)),
  hosp: (el) => { S.form.hosp = el.dataset.v === '1'; render(); },
  approve: (el) => busy(async () => { await call('decide', { p_id: el.dataset.id, p_approve: true, p_reason: '' }); toast('Approved. The worker has been told.'); await refresh(); }),
  rejectStart: (el) => { S.form.rejectId = el.dataset.id; render(); },
  rejectCancel: () => { S.form.rejectId = null; render(); },
  forWorker: () => { S.form = { type: 'leave' }; S.sheet = { kind: 'forWorker' }; render(); },
  forType: (el) => { S.form.type = el.dataset.v; render(); updateCount(); },
  day: (el) => { S.m.day = el.dataset.v; render(); },
  staff: (el) => { S.mtab = 'workers'; S.m.staffId = el.dataset.id; S.m.detail = null; render(); busy(refresh); },
  staffBack: () => { S.m.staffId = null; S.m.detail = null; busy(refresh); },
  addStaff: () => { S.sheet = { kind: 'staffForm', data: { company_id: S.company === 'unip' ? 'unip' : 'neueplas' } }; render(); },
  editStaff: () => { S.sheet = { kind: 'staffForm', data: S.m.detail }; render(); },
  bandAdd: (el) => {
    const box = document.getElementById('band-' + el.dataset.v), last = box.lastElementChild;
    const row = last.cloneNode(true); row.querySelector('[name=y]').value = Number(last.querySelector('[name=y]').value) + 1;
    const sp = row.querySelector('.bandsp'); if (sp) sp.outerHTML = '<button type="button" class="btn small" data-act="bandDel" aria-label="Remove">✕</button>';
    box.appendChild(row);
  },
  bandDel: (el) => el.closest('.band').remove(),
  resetSecret: () => { S.sheet = { kind: 'reset' }; render(); },
  markLeft: () => { S.sheet = { kind: 'left' }; render(); },
  reactivate: () => busy(async () => { await call('m_set_left', { p_id: S.m.detail.id, p_left_on: null }); toast('Reactivated. They can sign in again.'); await refresh(); }),
  holAdd: () => { S.sheet = { kind: 'holiday', data: { day: S.m.hyear + '-01-01' } }; render(); },
  holEdit: (el) => { S.sheet = { kind: 'holiday', data: S.m.hols.find((h) => h.id === el.dataset.id) }; render(); },
  holDelete: () => { if (!confirm('Delete this holiday?')) return; busy(async () => { await call('m_holiday_delete', { p_id: S.sheet.data.id }); S.sheet = null; await refresh(); }); },
  backup: () => busy(async () => {
    const b = await call('m_backup');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(b)], { type: 'application/json' }));
    a.download = 'staff-leave-backup-' + today() + '.json'; document.body.appendChild(a); a.click(); a.remove();
    toast('Backup downloaded. Keep it somewhere safe.');
  })
};

const SUBMIT = {
  sharedSave: async (f) => {
    const id = f.staff.value, who = S.sheet.staff.find((s) => s.id === id); if (!who) return;
    if (S.sheet.files.length > 1 || S.sheet.files[0].type.startsWith('image/')) toast('Joining into one PDF…');
    const pdf = await sharedToPdf(S.sheet.files);
    if (pdf.size > 6e6) throw Object.assign(new Error(), { code: 'E_FILE_BIG' });
    await call('m_upload_contract', { p_id: id, p_name: pdf.name, p_mime: 'application/pdf', p_data: pdf.data });
    S.sheet = null; await clearShared();
    toast('Contract saved for ' + who.name + '.');
    S.mode = 'mgmt'; S.mtab = 'workers'; S.m.staffId = id; S.m.detail = null; await refresh();
  },
  setup: async (f) => {
    if (f.pw.value !== f.pw2.value) return toast('The two passwords are different.');
    const r = await rpc('setup_first_owner', { p_name: f.name.value, p_password: f.pw.value });
    S.token = r.token; localStorage.setItem('sl_token', S.token); toast('Welcome! Your ID is ' + r.code + '.'); await loadMe();
  },
  login: async (f) => {
    S.error = '';
    try {
      const r = await rpc('login', { p_code: f.code.value.trim(), p_secret: f.secret.value });
      if (r.error) { S.error = S.authMode === 'mgmt' ? 'Wrong ID or password.' : t(r.error); render(); return; }
      S.token = r.token; localStorage.setItem('sl_token', S.token); S.mode = 'mgmt'; await loadMe();
    } catch (e) { S.error = S.authMode === 'mgmt' && MERR[e.code] ? MERR[e.code] : t(T.en[e.code] ? e.code : 'E_OTHER'); render(); }
  },
  apply: async (f) => {
    const sick = f.dataset.kind === 'sick', forWorker = !!(S.sheet && S.sheet.kind === 'forWorker');
    if (!sick && f.end.value < f.start.value) return toast(t('E_DATES'));
    if (sick && !S.form.mc && !forWorker) return toast(t('E_MC_NEEDED'));
    const args = { p_kind: sick ? (S.form.hosp ? 'hospital' : 'sick') : f.kind.value, p_start: f.start.value, p_end: f.end.value,
      p_half: !sick && f.half.checked, p_reason: sick ? '' : f.reason.value, p_for: forWorker ? S.form.staffObj.id : null };
    if (S.form.mc) Object.assign(args, { p_mc_name: 'MC ' + f.start.value + '.jpg', p_mc_mime: S.form.mc.mime, p_mc_data: S.form.mc.data });
    await call('apply', args);
    if (forWorker) { S.sheet = null; S.form = {}; toast('Submitted. It is waiting for approval below.'); await refresh(); return; }
    S.sent = sick ? 'sick' : 'leave'; S.form = {}; S.me = await call('me'); await loadWorker(); render();
  },
  reject: async (f) => {
    await call('decide', { p_id: f.dataset.id, p_approve: false, p_reason: f.reason.value });
    S.form = {}; toast('Rejected. The worker has been told why.'); await refresh();
  },
  changeSecret: async (f) => {
    await call('change_secret', { p_old: f.old.value, p_new: f.new.value });
    S.sheet = null; render(); toast(isWorkerView() ? t('saved') : 'Password changed.');
  },
  staffSave: async (f) => {
    const d = S.sheet.data || {}, role = f.role.value;
    const bands = [];
    for (const k of ['annual', 'sick']) for (const row of f.querySelectorAll(`[data-band="${k}"]`)) {
      const y = row.querySelector('[name=y]').value, v = row.querySelector('[name=d]').value;
      if (y !== '' && v !== '') bands.push({ kind: k, min_years: Number(y), days: Number(v) });
    }
    const p = { id: d.id || undefined, name: f.name.value, role, company_id: role === 'owner' ? '' : f.company_id.value,
      nationality: f.nationality.value.trim() || 'Malaysian', start_date: f.start_date.value, phone: f.phone.value,
      work_days: [...f.querySelectorAll('[name=wd]:checked')].map((x) => Number(x.value)), bands };
    if (!d.id) p.secret = f.secret.value;
    if (role !== 'owner' && !p.work_days.length) return toast('Tick at least one work day.');
    const s = await call('m_staff_save', { p });
    S.sheet = null;
    if (!d.id) { alert(`${s.name} has been added.\n\nSign-in ID: ${s.code}\n${role === 'worker' ? 'PIN' : 'Password'}: ${p.secret}\n\nGive these to them in person.`); S.m.staffId = s.id; }
    await refresh();
  },
  resetSecret: async (f) => {
    const d = S.m.detail;
    await call('m_reset_secret', { p_id: d.id, p_secret: f.secret.value });
    S.sheet = null; alert(`New ${d.role === 'worker' ? 'PIN' : 'password'} for ${d.name} (${d.code}): ${f.secret.value}`); await refresh();
  },
  markLeft: async (f) => { await call('m_set_left', { p_id: S.m.detail.id, p_left_on: f.day.value }); S.sheet = null; toast('Marked as left. Their sign-in is switched off.'); await refresh(); },
  holSave: async (f) => {
    await call('m_holiday_save', { p_id: (S.sheet.data && S.sheet.data.id) || null, p_day: f.day.value, p_name: f.name.value, p_company: f.company.value });
    S.sheet = null; S.m.hyear = Number(f.day.value.slice(0, 4)); await refresh();
  }
};

const CHANGE = {
  dates: () => updateCount(),
  mc: (el) => busy(async () => { const file = el.files[0]; if (!file) return; S.form.mc = await readImage(file, 1600, 0.7); const f = el.closest('form'); S.form.start = f.start.value; S.form.end = f.end.value; render(); updateCount(); }),
  month: (el) => { S.m.month = el.value; S.m.day = null; busy(refresh); },
  hyear: (el) => { S.m.hyear = Number(el.value); busy(refresh); },
  q: (el) => { S.m.q = el.value; render(); const i = app.querySelector('.search'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); },
  forStaff: (el) => { S.form.staffObj = S.m.staff.find((s) => s.id === el.value) || null; S.form.type = S.form.staffObj && !S.form.staffObj.malaysian ? 'sick' : 'leave'; S.form.mc = null; render(); },
  role: (el) => { const f = el.closest('form'); S.sheet.data = Object.assign({}, S.sheet.data, { role: el.value, name: f.name.value }); render(); },
  contractPdf: (el) => busy(async () => {
    const file = el.files[0]; if (!file) return;
    if (file.size > 6e6) throw Object.assign(new Error(), { code: 'E_FILE_BIG' });
    await call('m_upload_contract', { p_id: S.m.detail.id, p_name: file.name, p_mime: 'application/pdf', p_data: await fileToBase64(file) });
    toast('Contract uploaded.'); await refresh();
  }),
  contractPhotos: (el) => busy(async () => {
    const files = [...el.files]; if (!files.length) return;
    toast('Joining ' + files.length + ' page' + (files.length > 1 ? 's' : '') + ' into a PDF…');
    const data = await photosToPdf(files);
    await call('m_upload_contract', { p_id: S.m.detail.id, p_name: 'Contract ' + S.m.detail.name + ' ' + today() + '.pdf', p_mime: 'application/pdf', p_data: data });
    toast('Contract uploaded.'); await refresh();
  })
};

// live "X working days" line under the date fields
async function updateCount() {
  const out = document.getElementById('dayCount'); if (!out) return;
  const f = out.closest('form'), s = f.start.value, e = f.end.value;
  const half = f.half && f.half.checked;
  if (f.half) f.half.disabled = !(s && e && s === e);
  if (!s || !e || e < s) { out.textContent = ''; return; }
  const forWorker = !!(S.sheet && S.sheet.kind === 'forWorker');
  try {
    const n = await call('count_days', { p_start: s, p_end: e, p_half: !!half, p_staff: forWorker ? S.form.staffObj.id : null });
    const wk = !forWorker, sick = f.dataset.kind === 'sick';
    const who = forWorker ? S.form.staffObj : S.me, b = who.balances;
    const bk = sick ? (S.form.hosp ? 'hospital' : 'sick') : (['annual', 'emergency'].includes(f.kind.value) ? 'annual' : null);
    const left = b && bk ? b[bk].left : null;
    out.innerHTML = wk ? `<b>${num(n)} ${t('workDays')}</b>${left != null ? ` · ${num(left)} ${t('daysLeft')}` : ''}<br><span class="muted sm">${t('notCounted')}</span>`
      : `<b>${num(n)} working days</b>${left != null ? ` · ${num(left)} left` : ''}. Rest days and holidays are not counted.`;
    out.classList.toggle('bad-t', left != null && n > left);
  } catch { out.textContent = ''; }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = A[el.dataset.act]; if (!fn) return;
  e.preventDefault(); fn(el);
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]'); if (!el) return;
  const fn = CHANGE[el.dataset.change]; if (fn) fn(el);
});
document.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.change === 'q') { clearTimeout(CHANGE.qt); CHANGE.qt = setTimeout(() => CHANGE.q(e.target), 250); } });
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-submit]'); if (!f) return;
  e.preventDefault();
  const fn = SUBMIT[f.dataset.submit]; if (fn) busy(() => fn(f));
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.sheet) A.closeSheet(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.screen === 'app' && !S.sheet && !S.busy) busy(async () => { S.me = await call('me'); await refresh(); }); });

if ('serviceWorker' in navigator && !['localhost', '127.0.0.1'].includes(location.hostname)) navigator.serviceWorker.register('sw.js');
boot();
