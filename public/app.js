/* Family Planner SPA */

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

// ---------- family auth ----------
// Everything requires a login. Parents sign in with their own account and can
// change anything; the wall tablet signs in once as a read-only "display"
// account (not in public.parents) and can only tap chores done.
// Tokens live in localStorage and refresh silently.

const auth = {
  load() { try { return JSON.parse(localStorage.getItem('fp_auth')) || null; } catch { return null; } },
  save(s) { localStorage.setItem('fp_auth', JSON.stringify(s)); },
  clear() {
    localStorage.removeItem('fp_auth');
    fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});   // also ends books/audio access
  },
  get session() { return this.load(); },
  // Refresh tokens are single-use, so concurrent callers must share one request.
  refreshing: null,
  refresh() {
    if (!this.refreshing) {
      this.refreshing = this.doRefresh().finally(() => { this.refreshing = null; });
    }
    return this.refreshing;
  },
  async doRefresh() {
    const s = this.load();
    if (!s?.refresh_token) return false;
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: s.refresh_token }),
      });
      // Only an explicit rejection ends the session; a network blip (tablet
      // waking up before wifi is back) must not log the display out.
      if (res.status === 400 || res.status === 401) { this.clear(); return false; }
      if (!res.ok) return false;
      this.save(await res.json());
      return true;
    } catch { return false; }
  },
};

const api = {
  async req(method, url, body, retried) {
    const headers = body ? { 'Content-Type': 'application/json' } : {};
    let s = auth.session;
    // Refresh proactively when the access token is about to expire, so a
    // phone that sat idle for an hour doesn't silently lose parent powers.
    if (s?.expires_at && s.expires_at * 1000 < Date.now() + 60000 && !retried) {
      await auth.refresh();
      s = auth.session;
    }
    if (s?.access_token) headers['Authorization'] = `Bearer ${s.access_token}`;
    const res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && method !== 'GET') {
      if (!retried && await auth.refresh()) return api.req(method, url, body, true);
      const loggedIn = await promptLogin();
      if (loggedIn) return api.req(method, url, body, true);
      throw new Error('Parent login required');
    }
    if (res.status === 401 && method === 'GET') {
      // Stale or missing session on a read: refresh once, else ask for a login.
      if (!retried && s && await auth.refresh()) return api.req(method, url, body, true);
      if (retried && auth.session) throw new Error('Login required');
      auth.clear(); updateParentBtn();
      await promptLogin({ required: true });
      return api.req(method, url, body, true);
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || res.statusText);
    }
    return res.json();
  },
  get: (url) => api.req('GET', url),
  post: (url, body) => api.req('POST', url, body),
  put: (url, body) => api.req('PUT', url, body),
  del: (url) => api.req('DELETE', url),
};

// ---------- date helpers (all local time) ----------

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fromYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function addDays(d, n) { const c = new Date(d); c.setDate(c.getDate() + n); return c; }
function startOfWeek(d) { return addDays(d, -d.getDay()); }  // week starts Sunday
function todayStr() { return ymd(new Date()); }
function fmtTime(t) {
  if (!t) return '';
  let [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')} ${ap}`;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- app state ----------

const state = {
  view: 'today',
  members: [],
  todayFocus: null,              // member id: Today shows only their items
  todayFocusTimer: null,
  listsFilter: null,             // member id: Lists shows only their tasks
  calMonth: new Date(),          // any date within the displayed month
  calFilter: null,               // member id | 'family' | null (= everyone)
  mealsWeekStart: startOfWeek(new Date()),
  choresWeekStart: startOfWeek(new Date()),
};

const COLORS = ['#e07a3f', '#4A90D9', '#5a9e6f', '#b05fa3', '#c85454', '#c9a227', '#5b8a8f', '#7a6fd0'];
const AVATARS = [
  '😀', '😎', '🥰', '🤩', '😜', '🥳', '😇', '🤠',
  '🦄', '🦖', '🐻', '🐼', '🐨', '🦊', '🐱', '🐶',
  '🐰', '🐹', '🦁', '🐯', '🐸', '🐢', '🦋', '🐞',
  '🐬', '🐳', '🦈', '🐙', '🦩', '🦉', '🐧', '🦜',
  '🐴', '🦓', '🦒', '🐘', '🦥', '🦦', '🐿️', '🦔',
  '👧', '👦', '👩', '👨', '👵', '👴', '🧑‍🚀', '🦸',
  '🧜‍♀️', '🧚', '🧙', '🐲', '👑', '🤖', '👾', '🌟',
  '🌈', '🍩', '🍕', '🧁', '⚽', '🎨', '🎸', '📚',
];
const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'];
const CHORE_ICONS = ['🧹', '🛏️', '🍽️', '🗑️', '🐕', '🧺', '📚', '🌱', '🚿', '🧸', '🥗', '♻️'];

// ---------- clock ----------

function tickClock() {
  const now = new Date();
  let h = now.getHours();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  $('#clock-time').textContent = `${h}:${String(now.getMinutes()).padStart(2, '0')}`;
  $('#clock-date').textContent = `${DOW[now.getDay()]}, ${MONTHS[now.getMonth()].slice(0, 3)} ${now.getDate()}`;
}
setInterval(tickClock, 1000);
tickClock();

// ---------- modal ----------

function openModal(html) {
  stopScanner();   // never leave the barcode camera running behind another dialog
  $('#modal').innerHTML = html;
  // Generic fields (names, tasks, meals) trip mobile autofill heuristics and
  // summon the password/payment bar; opt everything out unless a field
  // explicitly declares autocomplete (the login form does).
  $$('#modal input:not([autocomplete]), #modal textarea:not([autocomplete])')
    .forEach(el => el.setAttribute('autocomplete', 'off'));
  $('#modal-backdrop').classList.remove('hidden');
}
function closeModal() {
  stopScanner();
  $('#modal-backdrop').classList.add('hidden');
  $('#modal').innerHTML = '';
}
$('#modal-backdrop').addEventListener('click', (e) => {
  if (e.target.id === 'modal-backdrop' && !loginRequired) closeModal();
});

// ---------- login modal ----------

let loginResolve = null;
let loginPromise = null;
let loginRequired = false;

// One login dialog at a time; concurrent callers share the same promise.
// required: true = the app is unusable without a session, so no Cancel button
// and tapping outside the dialog does nothing.
function promptLogin({ required = false, notice = '' } = {}) {
  if (loginPromise) return loginPromise;
  loginRequired = required;
  loginPromise = new Promise(resolve => {
    loginResolve = resolve;
    openModal(`
      <h2>🔒 ${required ? 'Family Login' : 'Parent Login'}</h2>
      <p class="view-sub" style="margin-bottom:12px">${required
        ? 'Log in to open the family planner.'
        : 'Log in as a parent to add or change things.'}</p>
      ${notice ? `<p class="view-sub" style="margin-bottom:12px;color:#3a8a5a">${esc(notice)}</p>` : ''}
      <div class="form-row"><label>Email</label><input id="f-email" type="email" autocomplete="username"></div>
      <div class="form-row"><label>Password</label><input id="f-password" type="password" autocomplete="current-password"></div>
      <div id="login-error" class="empty" style="display:none;color:#c85454"></div>
      <div class="modal-actions">
        ${required ? '' : '<button class="btn ghost" id="f-cancel">Cancel</button>'}
        <button class="btn ghost" id="f-forgot" type="button">Forgot password?</button>
        <button class="btn" id="f-login">Log in</button>
      </div>`);
    $('#f-email').focus();
    const finish = (val) => {
      const r = loginResolve; loginResolve = null; loginPromise = null; loginRequired = false;
      closeModal(); r?.(val);
    };
    $('#f-cancel')?.addEventListener('click', () => finish(false));
    const submit = async () => {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: $('#f-email').value.trim(), password: $('#f-password').value }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const el = $('#login-error');
        el.textContent = err.error || 'Login failed';
        el.style.display = 'block';
        return;
      }
      auth.save(await res.json());
      updateParentBtn();
      finish(true);
    };
    $('#f-forgot').addEventListener('click', async () => {
      const el = $('#login-error');
      const email = $('#f-email').value.trim();
      el.style.display = 'block';
      if (!email) { el.style.color = '#c85454'; el.textContent = 'Type your email above first.'; return; }
      try {
        await fetch('/api/auth/recover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
      } catch { /* same message either way */ }
      el.style.color = '#3a8a5a';
      el.textContent = 'If that email has an account, a reset link is on its way. It can take a minute, and you can only ask once a minute.';
    });
    $('#f-login').addEventListener('click', submit);
    $('#f-password').addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  });
  return loginPromise;
}

// ---------- set a new password ----------

// Reset links land on the site with the token in the URL hash.
function recoveryTokenFromUrl() {
  const p = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (p.get('type') !== 'recovery' || !p.get('access_token')) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return p.get('access_token');
}

async function postPassword(token, password) {
  const send = (t) => fetch('/api/auth/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
    body: JSON.stringify({ password }),
  });
  let res = await send(token);
  // A normal session token may have expired; the reset-link token can't be refreshed.
  if (res.status === 401 && auth.session && token === auth.session.access_token) {
    if (await auth.refresh()) res = await send(auth.session.access_token);
  }
  if (res.ok) return { ok: true };
  const err = await res.json().catch(() => ({}));
  return { ok: false, error: err.error || 'Could not update password' };
}

// token = the reset-link token, or null to use the current login.
// Resolves true once the password has been changed, false if cancelled.
function promptNewPassword(token = null) {
  const wasRequired = loginRequired;
  loginRequired = true;   // tapping outside must not dismiss it
  return new Promise(resolve => {
    openModal(`
      <h2>🔑 Set a new password</h2>
      <div class="form-row"><label>New password (8+ characters)</label><input id="f-newpw" type="password" autocomplete="new-password"></div>
      <div class="form-row"><label>Type it again</label><input id="f-newpw2" type="password" autocomplete="new-password"></div>
      <div id="pw-error" class="empty" style="display:none;color:#c85454"></div>
      <div class="modal-actions">
        <button class="btn ghost" id="f-pw-cancel">Cancel</button>
        <button class="btn" id="f-pw-save">Save password</button>
      </div>`);
    $('#f-newpw').focus();
    const finish = (val) => { loginRequired = wasRequired; closeModal(); resolve(val); };
    const fail = (msg) => { const el = $('#pw-error'); el.textContent = msg; el.style.display = 'block'; };
    $('#f-pw-cancel').addEventListener('click', () => finish(false));
    const save = async () => {
      const a = $('#f-newpw').value, b = $('#f-newpw2').value;
      if (a.length < 8) return fail('Use at least 8 characters.');
      if (a !== b) return fail('The two passwords do not match.');
      const t = token || auth.session?.access_token;
      if (!t) return fail('You are not logged in. Log in and try again.');
      $('#f-pw-save').disabled = true;
      const r = await postPassword(t, a);
      $('#f-pw-save').disabled = false;
      if (!r.ok) return fail(r.error);
      $('#modal').innerHTML = `
        <h2>✅ Password updated</h2>
        <p class="view-sub" style="margin-bottom:12px">Use the new password the next time you log in.</p>
        <div class="modal-actions"><button class="btn" id="f-pw-ok">OK</button></div>`;
      $('#f-pw-ok').addEventListener('click', () => finish(true));
    };
    $('#f-pw-save').addEventListener('click', save);
    $('#f-newpw2').addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
  });
}

function updateParentBtn() {
  const s = auth.session;
  const btn = $('#parent-btn');
  if (!btn) return;
  btn.innerHTML = s?.parent
    ? `<span class="nav-icon" aria-hidden="true">🔓</span><span>Parent</span>`
    : `<span class="nav-icon" aria-hidden="true">🔒</span><span>${s ? 'Display' : 'Log in'}</span>`;
  btn.title = s
    ? `Logged in as ${s.email}${s.parent ? '' : ' (view only)'} — tap to switch or log out`
    : 'Log in';
}

// ---------- fullscreen (Fire tablet / Silk has no kiosk mode) ----------

if (document.documentElement.requestFullscreen) {
  $('#fullscreen-btn').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  });
  document.addEventListener('fullscreenchange', () => {
    $('#fullscreen-btn').querySelector('span:last-child').textContent =
      document.fullscreenElement ? 'Exit full screen' : 'Full screen';
  });
} else {
  $('#fullscreen-btn').style.display = 'none';
}

$('#parent-btn')?.addEventListener('click', async () => {
  if (auth.session) {
    if (confirm(`Log out ${auth.session.email}?`)) {
      auth.clear(); updateParentBtn();
      await promptLogin({ required: true });
      render().catch(() => {});
    }
  } else {
    await promptLogin({ required: true });
    render().catch(() => {});
  }
});
updateParentBtn();

// ---------- navigation ----------

const moreNav = $('#more-nav');

function setMoreNav(open) {
  moreNav.setAttribute('aria-expanded', String(open));
}

moreNav.addEventListener('click', () => setMoreNav(moreNav.getAttribute('aria-expanded') !== 'true'));
document.addEventListener('click', e => {
  if (moreNav.getAttribute('aria-expanded') !== 'true') return;
  if (!e.target.closest('#sidebar') || e.target.closest('.nav-btn:not(#more-nav)')) setMoreNav(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && moreNav.getAttribute('aria-expanded') === 'true') {
    setMoreNav(false);
    moreNav.focus();
  }
});

$$('.nav-btn[data-view]').forEach(btn => btn.addEventListener('click', () => {
  state.view = btn.dataset.view;
  $$('.nav-btn[data-view]').forEach(b => {
    b.classList.toggle('active', b === btn);
    if (b === btn) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  const secondary = Boolean(btn.closest('#secondary-nav'));
  moreNav.classList.toggle('active', secondary);
  if (secondary && moreNav.getAttribute('aria-expanded') === 'true') moreNav.focus();
  render();
}));

async function render() {
  state.members = await api.get('/api/members');
  const views = {
    today: renderToday,
    calendar: renderCalendar,
    meals: renderMeals,
    chores: renderChores,
    reading: renderReading,
    routines: renderRoutines,
    lists: renderLists,
    family: renderFamily,
    apps: renderApps,
  };
  await views[state.view]();
}

// Refresh periodically so edits from phones show up on the tablet.
const safeRefresh = () => {
  // Never re-render while someone is typing — it would wipe their input.
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (!typing &&
      document.visibilityState === 'visible' &&
      $('#modal-backdrop').classList.contains('hidden') &&
      $('#screensaver').classList.contains('hidden')) {
    render().catch(() => {});
  }
};
setInterval(safeRefresh, 30000);
// And refresh instantly when the tablet wakes up or the app regains focus,
// so the screen is never stale right when someone looks at it.
document.addEventListener('visibilitychange', safeRefresh);
window.addEventListener('focus', safeRefresh);
window.addEventListener('pageshow', safeRefresh);

function memberById(id) { return state.members.find(m => m.id === id); }

function memberSelectOptions(selectedId, familyLabel = 'Whole family') {
  return `<option value="">${esc(familyLabel)}</option>` + state.members.map(m =>
    `<option value="${m.id}" ${m.id === selectedId ? 'selected' : ''}>${esc(m.avatar)} ${esc(m.name)}</option>`
  ).join('');
}

// ---------- Today ----------

// ---------- weather (Open-Meteo, no key needed; cached 30 min) ----------

const WEATHER_LAT = 34.85, WEATHER_LON = -82.40;   // Greenville, SC
const WMO_ICON = (c) =>
  c === 0 ? '☀️' : c <= 2 ? '🌤️' : c === 3 ? '☁️' : c <= 48 ? '🌫️' :
  c <= 57 ? '🌦️' : c <= 67 ? '🌧️' : c <= 77 ? '❄️' : c <= 82 ? '🌧️' :
  c <= 86 ? '🌨️' : '⛈️';
let weatherCache = { at: 0, html: '' };

async function weatherHtml() {
  if (Date.now() - weatherCache.at < 30 * 60 * 1000) return weatherCache.html;
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${WEATHER_LAT}&longitude=${WEATHER_LON}&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min&temperature_unit=fahrenheit&timezone=America%2FNew_York&forecast_days=1`);
    const w = await r.json();
    const cur = w.current, day = w.daily;
    weatherCache = {
      at: Date.now(),
      html: `<span class="weather">${WMO_ICON(cur.weather_code)} ${Math.round(cur.temperature_2m)}°
        <span class="li-by">H ${Math.round(day.temperature_2m_max[0])}° / L ${Math.round(day.temperature_2m_min[0])}°</span></span>`,
    };
  } catch { weatherCache = { at: Date.now(), html: '' }; }
  return weatherCache.html;
}

function inWindow(r) {
  const now = new Date();
  const cur = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return (!r.start_time || cur >= r.start_time) && (!r.end_time || cur <= r.end_time);
}

const FOCUS_MINUTES = 3;

function setTodayFocus(memberId) {
  state.todayFocus = memberId;
  clearTimeout(state.todayFocusTimer);
  if (memberId !== null) {
    // Snap back to the family overview automatically.
    state.todayFocusTimer = setTimeout(() => {
      state.todayFocus = null;
      if (state.view === 'today') renderToday().catch(() => {});
    }, FOCUS_MINUTES * 60 * 1000);
  }
  renderToday().catch(() => {});
}

async function renderToday() {
  const [d, weather, booksDue] = await Promise.all([api.get('/api/dashboard'), weatherHtml(), fetchBooksDue()]);
  const day = fromYmd(d.date);

  // Focus mode: narrow everything to one member (family-wide events stay).
  const focus = state.todayFocus !== null ? memberById(state.todayFocus) : null;
  if (focus) {
    d.events = d.events.filter(e => e.member_id === focus.id || e.member_id === null);
    d.chores = d.chores.filter(c => c.member_id === focus.id);
    d.routines = (d.routines || []).filter(r => r.member_id === focus.id || r.member_id === null);
    d.due_tasks = (d.due_tasks || []).filter(t => t.member_id === focus.id);
  }
  const dueBooks = focus ? booksDue.filter(b => b.member_id === focus.id) : booksDue;

  const eventsHtml = d.events.length ? d.events.map(e => {
    const m = e.member_id ? memberById(e.member_id) : null;
    const color = /^#[0-9a-f]{6}$/i.test(m?.color || '') ? m.color : 'var(--muted)';
    return `<div class="event-row">
      <span class="member-dot" style="background:${color}"></span>
      <span class="event-time">${e.start_time ? esc(fmtTime(e.start_time)) : 'All day'}</span>
      <div class="agenda-event">
        <span class="event-title">${esc(e.title)}</span>
        ${e.location ? `<span class="event-loc">${esc(e.location)}</span>` : ""}
      </div>
      <span class="agenda-who">${m ? esc(m.name) : "Everyone"}</span>
    </div>`;
  }).join('') : '<div class="empty">No events today — enjoy!</div>';

  const mealOrder = MEAL_TYPES.filter(t => d.meals.some(m => m.meal_type === t));
  const mealsHtml = mealOrder.length ? mealOrder.map(t => {
    const m = d.meals.find(x => x.meal_type === t);
    return `<div class="meal-line ${m.recipe_id ? 'has-recipe' : ''}" ${m.recipe_id ? `data-recipe="${m.recipe_id}"` : ''}>
      <span class="meal-label">${t}</span><span>${esc(m.title)}${m.recipe_id ? ' <span class="li-by">📖</span>' : ''}</span></div>`;
  }).join('') : '<div class="empty">Nothing planned yet</div>';

  const choresHtml = d.chores.length ? d.chores.map(c => `
    <div class="chore-line ${c.done ? 'done' : ''}">
      <button class="chore-check ${c.done ? 'done' : ''}" data-chore="${c.id}" aria-label="${esc(c.title)}" aria-pressed="${Boolean(c.done)}">${c.done ? '✓' : ''}</button>
      <span>${esc(c.icon)}</span>
      <span class="chore-title">${esc(c.title)}</span>
      ${c.member_id ? `<span class="li-by" style="margin-left:auto">${esc(memberById(c.member_id)?.avatar || '')} ${esc(c.member_name || '')}</span>` : ''}
    </div>`).join('') : '<div class="empty">No chores today 🎉</div>';

  const grocery = d.lists.find(l => l.type === 'grocery');
  const groceryHtml = grocery && grocery.items.length
    ? grocery.items.slice(0, 6).map(i => `<div class="list-item"><span class="li-text">• ${esc(i.text)}</span></div>`).join('')
      + (grocery.items.length > 6 ? `<div class="empty">+${grocery.items.length - 6} more…</div>` : '')
    : '<div class="empty">List is empty</div>';

  const annHtml = (d.announcements || []).length ? `
    <div class="card announce-card">
      ${d.announcements.map(a => `<div class="announce-line">
        <span>${esc(a.icon)}</span><span>${esc(a.text)}</span>
        <button class="li-del" data-del-ann="${a.id}">✕</button>
      </div>`).join('')}
    </div>` : '';

  const cds = (d.countdowns || []);
  const cdHtml = cds.length ? `
    <div class="countdown-row">
      ${cds.map(c => {
        const days = Math.round((fromYmd(c.date) - fromYmd(d.date)) / 86400000);
        return `<div class="countdown-chip" data-del-cd="${c.id}">
          <span class="cd-icon">${esc(c.icon)}</span>
          <span class="cd-days">${days === 0 ? 'Today!' : days === 1 ? 'Tomorrow' : days + ' days'}</span>
          <span class="cd-title">${esc(c.title)}</span>
        </div>`;
      }).join('')}
    </div>` : '';

  // Every dashboard card is drag-to-rearrange; the order lives in
  // localStorage, so the wall tablet and each phone keep their own layout.
  const HANDLE = '<span class="drag-handle" title="Drag to rearrange">✥</span>';
  const cards = [
    {
      key: 'schedule',
      html: `<h3>${focus ? esc(focus.name) + "’s Schedule" : "Schedule"}${HANDLE}</h3>${eventsHtml}
        <button type="button" class="agenda-link" id="open-calendar">Open calendar <span aria-hidden="true">↗</span></button>`,
    },
    ...(focus ? [] : [{
      key: 'meals',
      cls: mealOrder.length ? 'meal-photo' : '',
      html: `<h3>Meals${HANDLE}</h3>${mealsHtml}`,
    }]),
    { key: 'chores', html: `<h3>${focus ? esc(focus.name) + "’s Chores" : "Chores"}${HANDLE}</h3>${choresHtml}` },
    ...(focus ? [] : [{ key: 'grocery', html: `<h3>${grocery ? esc(grocery.name) : "Groceries"}${HANDLE}</h3>${groceryHtml}` }]),
  ];
  if ((d.due_tasks || []).length) {
    const dueHtml = d.due_tasks.map(t => {
      const m = t.member_id ? memberById(t.member_id) : null;
      return `<div class="list-item">
        <button class="chore-check" data-done-task="${t.id}"></button>
        ${t.image_url ? `<img class="task-thumb" src="${t.image_url}" data-view-image="${t.image_url}" loading="lazy">` : ''}
        <span class="li-text">${esc(t.text) || (t.image_url ? '<span class="li-by">📷 photo note</span>' : '')}${t.notes ? `<div class="li-notes">${esc(t.notes)}</div>` : ''}</span>
        ${dueBadge(t)}
        ${m ? `<span class="assignee-chip" style="color:${m.color}" title="${esc(m.name)}">${esc(m.avatar)}</span>` : ''}
        ${t.list_name ? `<span class="li-by">${esc(t.list_name)}</span>` : ''}
      </div>`;
    }).join('');
    cards.push({ key: 'due', cls: 'due-card', html: `<h3>📌 Due${HANDLE}</h3>${dueHtml}` });
  }
  if (dueBooks.length) {
    // Compact "books due soon" card: unreturned library books due within a few days (or overdue).
    cards.push({ key: 'books-due', cls: 'due-card', html: `<h3>📚 Books due soon${HANDLE}</h3>${dueBooks.map(b => {
      const m = memberById(b.member_id);
      return `<div class="list-item"><span class="assignee-chip" title="${esc(m ? m.name : '')}">${esc(m ? m.avatar : '')}</span>
        <span class="li-text book-due-title">${esc(b.title)}</span>${bookDueBadge(b)}</div>`;
    }).join('')}` });
  }
  for (const r of (d.routines || []).filter(r => r.items.length)) {
    const m = r.member_id ? memberById(r.member_id) : null;
    const doneCount = r.items.filter(i => i.done).length;
    const live = inWindow(r);
    cards.push({
      key: `routine-${r.id}`,
      cls: `routine-card ${live ? '' : 'routine-idle'}`,
      html: `<h3>${esc(r.icon)} ${esc(r.title)}${m ? ` · ${esc(m.avatar)} ${esc(m.name)}` : ''}
        <span style="margin-left:auto" class="li-by">${doneCount}/${r.items.length}${live ? '' : r.start_time ? ' · at ' + fmtTime(r.start_time) : ''}</span>${HANDLE}</h3>
      ${doneCount === r.items.length ? '<div class="routine-done-banner">🎉 All done!</div>' : ''}
      ${r.items.map(i => `
        <div class="chore-line ${i.done ? 'done' : ''}">
          <button class="chore-check ${i.done ? 'done' : ''}" data-ritem="${i.id}" aria-label="${esc(i.text)}" aria-pressed="${Boolean(i.done)}">${i.done ? '✓' : ''}</button>
          <span>${esc(i.icon)}</span><span class="chore-title">${esc(i.text)}</span>
        </div>`).join('')}`,
    });
  }

  let order;
  try { order = JSON.parse(localStorage.getItem('fp_today_order')); } catch { /* ignore stale data */ }
  if (Array.isArray(order)) {
    const savedPositions = new Map(order.map((key, index) => [key, index]));
    cards.sort((a, b) => (savedPositions.get(a.key) ?? order.length) - (savedPositions.get(b.key) ?? order.length));
  }
  const gridHtml = cards.map(c =>
    `<div class="card today-card ${c.cls || ''}" data-key="${c.key}">${c.html}</div>`).join('');

  const focusChips = `
    <div class="member-filter today-members">
      <button class="member-chip ${!focus ? 'active' : ''}" data-focus="">👪 Everyone</button>
      ${state.members.map(m => `
        <button class="member-chip ${focus?.id === m.id ? 'active' : ''}" data-focus="${m.id}"
          style="color:${m.color}">${esc(m.avatar)} ${esc(m.name)}</button>`).join('')}
    </div>`;

  $('#main').innerHTML = `
    <div class="view-header today-header">
      <div class="hero-copy">
        <div class="today-date">${day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</div>
        <h1 class="view-title">${focus ? `${esc(focus.name)}’s day` : `Good <em>${greeting()}.</em>`}</h1>
        ${focus ? `<p class="focus-note">Back to everyone in ${FOCUS_MINUTES} min</p>` : ""}
        <div class="header-actions">
          <button class="btn" id="quick-add-event">+ Add event</button>
          <button class="btn ghost" id="add-extra">Add announcement or countdown</button>
        </div>
      </div>
      ${weather ? `<div class="hero-weather">${weather}</div>` : ""}
    </div>
    ${focusChips}
    ${focus ? '' : `<div class="today-notes">${annHtml}${cdHtml}</div>`}
    <div class="today-grid" id="today-grid">${gridHtml}</div>`;

  $$('[data-focus]').forEach(chip => chip.addEventListener('click', () => {
    const v = chip.dataset.focus;
    setTodayFocus(v === '' || Number(v) === state.todayFocus ? null : Number(v));
  }));
  $$('#today-grid .drag-handle').forEach(h => h.addEventListener('pointerdown', startCardDrag));
  $('#open-calendar').addEventListener('click', () => $('#sidebar [data-view="calendar"]').click());
  $('#quick-add-event').addEventListener('click', () => eventForm({ date: d.date }));
  $('#add-extra').addEventListener('click', extrasForm);
  $$('.chore-check[data-chore]').forEach(btn => btn.addEventListener('click', async () => {
    await api.post(`/api/chores/${btn.dataset.chore}/toggle`, { date: d.date });
    renderToday();
  }));
  $$('[data-ritem]').forEach(btn => btn.addEventListener('click', async () => {
    await api.post(`/api/routine-items/${btn.dataset.ritem}/toggle`, { date: d.date });
    renderToday();
  }));
  $$('[data-done-task]').forEach(btn => btn.addEventListener('click', async () => {
    try {
      await api.put(`/api/list-items/${btn.dataset.doneTask}`, { done: true });
      renderToday();
    } catch (e) { alert(e.message); }
  }));
  $$('#today-grid [data-view-image]').forEach(img => img.addEventListener('click', () =>
    imageView(img.dataset.viewImage)));
  $$('[data-del-ann]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Remove this announcement?')) return;
    await api.del(`/api/announcements/${b.dataset.delAnn}`);
    renderToday();
  }));
  $$('[data-del-cd]').forEach(chip => chip.addEventListener('click', async () => {
    if (!confirm('Remove this countdown?')) return;
    await api.del(`/api/countdowns/${chip.dataset.delCd}`);
    renderToday();
  }));
  $$('[data-recipe]').forEach(el => el.addEventListener('click', async () => {
    try {
      const recipes = await api.get('/api/recipes');
      const r = recipes.find(x => x.id === Number(el.dataset.recipe));
      if (r) recipeView(r);
    } catch (e) { alert(e.message); }
  }));
}

// Read-only recipe card: ingredients + method, with a push-to-groceries button.
function recipeView(r) {
  openModal(`
    <h2>📖 ${esc(r.title)}</h2>
    ${(r.ingredients || []).length ? `
      <h3 style="font-size:13px;text-transform:uppercase;letter-spacing:1px;color:var(--muted);margin:8px 0 6px">Ingredients</h3>
      ${r.ingredients.map(i => `<div class="list-item" style="padding:5px 4px"><span class="li-text">• ${esc(i)}</span></div>`).join('')}` : ''}
    ${r.notes ? `
      <h3 style="font-size:13px;text-transform:uppercase;letter-spacing:1px;color:var(--muted);margin:14px 0 6px">Method</h3>
      <div class="li-notes" style="font-size:15px;color:var(--ink)">${esc(r.notes)}</div>` : ''}
    <div class="modal-actions">
      ${(r.ingredients || []).length ? `<button class="btn ghost" id="r-grocery">🛒 Add to Groceries</button>` : ''}
      <span class="spacer"></span>
      <button class="btn" id="r-close">Close</button>
    </div>`);
  $('#r-close').addEventListener('click', closeModal);
  $('#r-grocery')?.addEventListener('click', async () => {
    try {
      const res = await api.post(`/api/recipes/${r.id}/to-grocery`, {});
      $('#r-grocery').textContent = `✓ Added ${res.added}${res.skipped ? ` (${res.skipped} already listed)` : ''}`;
    } catch (e) { alert(e.message); }
  });
}

// Pointer-based card reordering (works for both mouse and touch).
function startCardDrag(e) {
  e.preventDefault();
  const card = e.target.closest('.today-card');
  const grid = card.parentElement;
  card.classList.add('dragging');
  card.setPointerCapture?.(e.pointerId);

  const move = (ev) => {
    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    const over = el && el.closest('.today-card:not(.dragging)');
    if (over && over.parentElement === grid) {
      const r = over.getBoundingClientRect();
      const before = ev.clientY < r.top + r.height / 2 ||
        (ev.clientY < r.bottom && ev.clientX < r.left + r.width / 2);
      grid.insertBefore(card, before ? over : over.nextSibling);
    }
  };
  const up = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.removeEventListener('pointercancel', up);
    card.classList.remove('dragging');
    // Don't persist while in single-member focus: hidden cards would lose
    // their saved slots in the family layout.
    if (state.todayFocus === null) {
      localStorage.setItem('fp_today_order',
        JSON.stringify($$('.today-card', grid).map(c => c.dataset.key)));
    }
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
}

// Quick-add modal for announcements and countdowns (parent-gated by the API).
function extrasForm() {
  openModal(`
    <h2>Add to the board</h2>
    <div class="form-row"><label>📣 Announcement</label>
      <input id="f-ann" placeholder="Grandma arrives Friday!"></div>
    <hr style="border:none;border-top:1px solid var(--line);margin:16px 0">
    <div class="form-row"><label>🎉 Countdown</label>
      <input id="f-cd-title" placeholder="Beach trip"></div>
    <div class="form-cols">
      <div class="form-row"><label>Date</label><input id="f-cd-date" type="date"></div>
      <div class="form-row"><label>Icon</label>
        <div class="emoji-picker">${['🎉', '🎂', '✈️', '🏖️', '🎄', '🎓', '⚽'].map((e, i) =>
          `<button class="emoji-opt ${i === 0 ? 'on' : ''}" data-emoji="${e}">${e}</button>`).join('')}</div>
      </div>
    </div>
    <div class="modal-actions">
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Add</button>
    </div>`);
  $$('#modal .emoji-opt').forEach(b => b.addEventListener('click', () => {
    $$('#modal .emoji-opt').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
  }));
  $('#f-cancel').addEventListener('click', closeModal);
  $('#f-save').addEventListener('click', async () => {
    try {
      const ann = $('#f-ann').value.trim();
      const cdTitle = $('#f-cd-title').value.trim();
      if (ann) await api.post('/api/announcements', { text: ann });
      if (cdTitle) {
        if (!$('#f-cd-date').value) { alert('Pick a date for the countdown'); return; }
        await api.post('/api/countdowns', {
          title: cdTitle, date: $('#f-cd-date').value,
          icon: $('#modal .emoji-opt.on')?.dataset.emoji || '🎉',
        });
      }
      closeModal(); render();
    } catch (e) { alert(e.message); }
  });
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}

// ---------- Calendar ----------

async function renderCalendar() {
  const y = state.calMonth.getFullYear();
  const mo = state.calMonth.getMonth();
  const first = new Date(y, mo, 1);
  const gridStart = startOfWeek(first);
  const gridEnd = addDays(gridStart, 41);
  const events = await api.get(`/api/events?start=${ymd(gridStart)}&end=${ymd(gridEnd)}`);

  const filtered = events.filter(e => {
    if (state.calFilter === null) return true;
    if (state.calFilter === 'family') return e.member_id === null;
    return e.member_id === state.calFilter;
  });
  const byDay = {};
  for (const e of filtered) (byDay[e.occurs_on] ||= []).push(e);

  const chips = [
    { key: null, label: 'Everyone', color: 'var(--ink)' },
    { key: 'family', label: '👪 Family', color: 'var(--muted)' },
    ...state.members.map(m => ({ key: m.id, label: `${m.avatar} ${m.name}`, color: m.color })),
  ].map(c => `<button class="member-chip ${state.calFilter === c.key ? 'active' : ''}"
      data-filter="${c.key === null ? '' : c.key}" style="color:${c.color}">${esc(c.label)}</button>`).join('');

  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = addDays(gridStart, i);
    const ds = ymd(d);
    const evs = byDay[ds] || [];
    const shown = evs.slice(0, 3).map(e => {
      const m = e.member_id ? memberById(e.member_id) : null;
      return `<div class="cal-event" style="background:${m ? m.color : '#9a938a'}">${e.start_time ? esc(fmtTime(e.start_time)) + ' ' : ''}${esc(e.title)}</div>`;
    }).join('');
    cells += `<div class="cal-cell ${d.getMonth() !== mo ? 'other-month' : ''} ${ds === todayStr() ? 'today' : ''}" data-date="${ds}">
      <div class="cal-day-num">${d.getDate()}</div>${shown}
      ${evs.length > 3 ? `<div class="cal-more">+${evs.length - 3} more</div>` : ''}
    </div>`;
  }

  $('#main').innerHTML = `
    <div class="view-header">
      <div class="cal-controls">
        <button class="btn ghost small" id="cal-prev" aria-label="Previous month">‹</button>
        <div class="view-title calendar-month">${MONTHS[mo]} ${y}</div>
        <button class="btn ghost small" id="cal-next" aria-label="Next month">›</button>
        <button class="btn ghost small" id="cal-today">Today</button>
      </div>
      <button class="btn" id="add-event">+ Add Event</button>
    </div>
    <div class="member-filter" style="margin-bottom:14px">${chips}</div>
    <div class="grid-scroll" tabindex="0" role="region" aria-label="Monthly calendar">
      <div class="cal-grid">
        ${DOW.map(d => `<div class="cal-dow">${d}</div>`).join('')}
        ${cells}
      </div>
    </div>`;

  $('#cal-prev').addEventListener('click', () => { state.calMonth = new Date(y, mo - 1, 1); renderCalendar(); });
  $('#cal-next').addEventListener('click', () => { state.calMonth = new Date(y, mo + 1, 1); renderCalendar(); });
  $('#cal-today').addEventListener('click', () => { state.calMonth = new Date(); renderCalendar(); });
  $('#add-event').addEventListener('click', () => eventForm({ date: todayStr() }));
  $$('.member-chip').forEach(chip => chip.addEventListener('click', () => {
    const v = chip.dataset.filter;
    state.calFilter = v === '' ? null : (v === 'family' ? 'family' : Number(v));
    renderCalendar();
  }));
  $$('.cal-cell').forEach(cell => cell.addEventListener('click', () => dayDetail(cell.dataset.date)));
}

async function dayDetail(dateStr) {
  const events = await api.get(`/api/events?start=${dateStr}&end=${dateStr}`);
  const d = fromYmd(dateStr);
  const rows = events.length ? events.map(e => {
    const m = e.member_id ? memberById(e.member_id) : null;
    const isGoogle = e.source === 'google';
    return `<div class="event-row">
      <span class="member-dot" style="background:${m ? m.color : 'var(--muted)'}"></span>
      <span class="event-time">${e.start_time ? esc(fmtTime(e.start_time)) : 'All day'}</span>
      <span class="event-title">${esc(e.title)}${m ? ` <span class="li-by">(${esc(m.name)})</span>` : ''}${isGoogle ? ' <span class="li-by">📆 Google</span>' : ''}</span>
      ${isGoogle ? '' : `<button class="btn ghost small" data-edit="${e.id}">Edit</button>
      <button class="li-del" data-del="${e.id}">🗑️</button>`}
    </div>`;
  }).join('') : '<div class="empty">No events this day</div>';

  openModal(`
    <h2>${DOW[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}</h2>
    ${rows}
    <div class="modal-actions">
      <button class="btn ghost" id="m-close">Close</button>
      <button class="btn" id="m-add">+ Add Event</button>
    </div>`);

  $('#m-close').addEventListener('click', closeModal);
  $('#m-add').addEventListener('click', () => eventForm({ date: dateStr }));
  $$('#modal [data-edit]').forEach(b => b.addEventListener('click', async () => {
    const ev = events.find(e => e.id === Number(b.dataset.edit));
    eventForm(ev);
  }));
  $$('#modal [data-del]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Delete this event?')) return;
    await api.del(`/api/events/${b.dataset.del}`);
    closeModal();
    render();
  }));
}

function eventForm(ev = {}) {
  const isEdit = !!ev.id;
  openModal(`
    <h2>${isEdit ? 'Edit Event' : 'New Event'}</h2>
    <div class="form-row"><label>Title</label><input id="f-title" value="${esc(ev.title || '')}" placeholder="Soccer practice"></div>
    <div class="form-row"><label>Who</label><select id="f-member">${memberSelectOptions(ev.member_id)}</select></div>
    <div class="form-cols">
      <div class="form-row"><label>Date</label><input id="f-date" type="date" value="${ev.date || todayStr()}"></div>
      <div class="form-row"><label>Start</label><input id="f-start" type="time" value="${ev.start_time || ''}"></div>
      <div class="form-row"><label>End</label><input id="f-end" type="time" value="${ev.end_time || ''}"></div>
    </div>
    <div class="form-row"><label>Location</label><input id="f-loc" value="${esc(ev.location || '')}" placeholder="(optional)"></div>
    <div class="form-cols">
      <div class="form-row"><label>Repeats</label>
        <select id="f-rec">
          ${['none', 'daily', 'weekly', 'monthly'].map(r =>
            `<option value="${r}" ${(ev.recurrence || 'none') === r ? 'selected' : ''}>${r === 'none' ? 'Does not repeat' : r[0].toUpperCase() + r.slice(1)}</option>`).join('')}
        </select>
      </div>
      <div class="form-row"><label>Until (optional)</label><input id="f-until" type="date" value="${ev.recurrence_until || ''}"></div>
    </div>
    <div class="modal-actions">
      ${isEdit ? '<button class="btn danger" id="f-delete">Delete</button>' : ''}
      <span class="spacer"></span>
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);

  $('#f-cancel').addEventListener('click', closeModal);
  if (isEdit) $('#f-delete').addEventListener('click', async () => {
    if (!confirm('Delete this event?')) return;
    await api.del(`/api/events/${ev.id}`);
    closeModal(); render();
  });
  $('#f-save').addEventListener('click', async () => {
    const body = {
      title: $('#f-title').value,
      member_id: $('#f-member').value ? Number($('#f-member').value) : null,
      date: $('#f-date').value,
      start_time: $('#f-start').value || null,
      end_time: $('#f-end').value || null,
      location: $('#f-loc').value || null,
      recurrence: $('#f-rec').value,
      recurrence_until: $('#f-until').value || null,
    };
    if (!body.title.trim()) { alert('Please enter a title'); return; }
    try {
      if (isEdit) await api.put(`/api/events/${ev.id}`, body);
      else await api.post('/api/events', body);
      closeModal(); render();
    } catch (e) { alert(e.message); }
  });
}

// ---------- Meals ----------

async function renderMeals() {
  const start = state.mealsWeekStart;
  const end = addDays(start, 6);
  const [meals, recipes] = await Promise.all([
    api.get(`/api/meals?start=${ymd(start)}&end=${ymd(end)}`),
    api.get('/api/recipes'),
  ]);
  const find = (ds, type) => meals.find(m => m.date === ds && m.meal_type === type);

  const heads = ['<div></div>'];
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    heads.push(`<div class="week-head ${ymd(d) === todayStr() ? 'today' : ''}">
      <div class="dow">${DOW[d.getDay()]}</div><div>${d.getDate()}</div></div>`);
  }

  const rows = MEAL_TYPES.map(type => {
    let cells = `<div class="week-row-label">${{ breakfast: '🥞', lunch: '🥪', dinner: '🍝', snack: '🍎' }[type]} ${type[0].toUpperCase() + type.slice(1)}</div>`;
    for (let i = 0; i < 7; i++) {
      const ds = ymd(addDays(start, i));
      const m = find(ds, type);
      cells += `<div class="meal-cell ${m ? '' : 'empty-slot'}" data-date="${ds}" data-type="${type}">${m ? esc(m.title) : '+'}</div>`;
    }
    return cells;
  }).join('');

  $('#main').innerHTML = `
    <div class="view-header">
      <div class="cal-controls">
        <button class="btn ghost small" id="wk-prev">‹</button>
        <div class="view-title" style="text-align:center">Meal Plan</div>
        <button class="btn ghost small" id="wk-next">›</button>
        <button class="btn ghost small" id="wk-today">This Week</button>
      </div>
      <div class="header-actions">
        <div class="view-sub">${MONTHS[start.getMonth()].slice(0, 3)} ${start.getDate()} – ${MONTHS[end.getMonth()].slice(0, 3)} ${end.getDate()}</div>
        <button class="btn ghost" id="meal-plans">📋 Meal Plans</button>
        <button class="btn ghost" id="recipe-box">📖 Recipe Box</button>
      </div>
    </div>
    <div class="grid-scroll" tabindex="0" role="region" aria-label="Weekly meal plan"><div class="week-grid">${heads.join('')}${rows}</div></div>`;

  $('#recipe-box').addEventListener('click', () => recipeBox(recipes));
  $('#meal-plans').addEventListener('click', async () => {
    try { mealPlansBox(await api.get('/api/meal-plans'), recipes); }
    catch (e) { alert(e.message); }
  });

  $('#wk-prev').addEventListener('click', () => { state.mealsWeekStart = addDays(start, -7); renderMeals(); });
  $('#wk-next').addEventListener('click', () => { state.mealsWeekStart = addDays(start, 7); renderMeals(); });
  $('#wk-today').addEventListener('click', () => { state.mealsWeekStart = startOfWeek(new Date()); renderMeals(); });

  $$('.meal-cell').forEach(cell => cell.addEventListener('click', () => {
    const { date, type } = cell.dataset;
    const existing = find(date, type);
    const d = fromYmd(date);
    const linked = existing?.recipe_id ? recipes.find(r => r.id === existing.recipe_id) : null;
    openModal(`
      <h2>${type[0].toUpperCase() + type.slice(1)} · ${DOW[d.getDay()]} ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}</h2>
      <div class="form-row"><label>What's cooking?</label>
        <input id="f-meal" list="recipe-list" value="${esc(existing?.title || '')}" placeholder="Spaghetti &amp; meatballs">
        <datalist id="recipe-list">${recipes.map(r => `<option value="${esc(r.title)}">`).join('')}</datalist>
        ${recipes.length ? '<div class="li-by" style="margin-top:6px">Start typing to pick from the recipe box — its ingredients can go straight to the grocery list.</div>' : ''}
      </div>
      <div id="f-save-recipe-row" class="form-row" style="display:none">
        <label><input type="checkbox" id="f-save-recipe" style="width:auto;min-height:0;margin-right:8px">Save as a recipe for next time</label>
        <textarea id="f-ingredients" rows="4" placeholder="Ingredients, one per line" style="display:none;margin-top:8px"></textarea>
      </div>
      ${linked ? `<button class="btn ghost small" id="f-to-grocery">🛒 Add "${esc(linked.title)}" ingredients to Groceries</button>` : ''}
      <div class="modal-actions">
        ${existing ? '<button class="btn danger" id="f-clear">Clear</button>' : ''}
        <span class="spacer"></span>
        <button class="btn ghost" id="f-cancel">Cancel</button>
        <button class="btn" id="f-save">Save</button>
      </div>`);
    $('#f-meal').focus();
    $('#f-cancel').addEventListener('click', closeModal);

    const matchRecipe = () => recipes.find(r => r.title.toLowerCase() === $('#f-meal').value.trim().toLowerCase());
    const updateSaveRow = () => {
      const title = $('#f-meal').value.trim();
      $('#f-save-recipe-row').style.display = (title && !matchRecipe()) ? '' : 'none';
    };
    $('#f-meal').addEventListener('input', updateSaveRow);
    updateSaveRow();
    $('#f-save-recipe').addEventListener('change', () => {
      $('#f-ingredients').style.display = $('#f-save-recipe').checked ? '' : 'none';
    });

    if (linked) $('#f-to-grocery').addEventListener('click', async () => {
      try {
        const r = await api.post(`/api/recipes/${linked.id}/to-grocery`, {});
        $('#f-to-grocery').textContent = `✓ Added ${r.added} item${r.added === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} already on the list)` : ''}`;
      } catch (e) { alert(e.message); }
    });

    const save = async (title) => {
      try {
        let recipeId = null;
        if (title.trim()) {
          const m = matchRecipe();
          if (m) recipeId = m.id;
          else if ($('#f-save-recipe').checked) {
            const ing = $('#f-ingredients').value.split('\n').map(s => s.trim()).filter(Boolean);
            const created = await api.post('/api/recipes', { title: title.trim(), ingredients: ing });
            recipeId = created.id;
          }
        }
        await api.put('/api/meals', { date, meal_type: type, title, recipe_id: recipeId });
        closeModal(); renderMeals();
      } catch (e) { alert(e.message); }
    };
    if (existing) $('#f-clear').addEventListener('click', () => save(''));
    $('#f-save').addEventListener('click', () => save($('#f-meal').value));
    $('#f-meal').addEventListener('keydown', e => { if (e.key === 'Enter') save($('#f-meal').value); });
  }));
}

// ---------- Meal plans ----------

function mealPlansBox(plans, recipes) {
  const rows = plans.length ? plans.map(p => `
    <div class="list-item">
      <span class="li-text"><b>${esc(p.icon)} ${esc(p.name)}</b>
        <div class="li-notes">${p.items.map(i => esc(i.title)).join(' · ') || 'empty'}</div></span>
      <button class="btn small" data-apply-plan="${p.id}">Apply</button>
      <button class="btn ghost small" data-edit-plan="${p.id}">Edit</button>
    </div>`).join('') : '<div class="empty">No meal plans yet.</div>';

  openModal(`
    <h2>📋 Meal Plans</h2>
    <p class="view-sub" style="margin-bottom:10px">Applying a plan fills this week's slots (Monday onward), replacing anything already there.</p>
    ${rows}
    <div class="modal-actions">
      <button class="btn ghost" id="m-close">Close</button>
      <button class="btn" id="m-add">+ New Plan</button>
    </div>`);
  $('#m-close').addEventListener('click', closeModal);
  $('#m-add').addEventListener('click', () => planForm(null, recipes));
  $$('#modal [data-edit-plan]').forEach(b => b.addEventListener('click', () =>
    planForm(plans.find(p => p.id === Number(b.dataset.editPlan)), recipes)));
  $$('#modal [data-apply-plan]').forEach(b => b.addEventListener('click', async () => {
    const p = plans.find(x => x.id === Number(b.dataset.applyPlan));
    if (!confirm(`Fill this week with "${p.name}"? Existing meals on those days are replaced.`)) return;
    try {
      const r = await api.post(`/api/meal-plans/${p.id}/apply`, { week_start: ymd(state.mealsWeekStart) });
      closeModal(); renderMeals();
      setTimeout(() => alert(`${r.applied}: filled ${r.filled.length} meal${r.filled.length === 1 ? '' : 's'} this week`), 50);
    } catch (e) { alert(e.message); }
  }));
}

const PLAN_LINE_RE = /^(breakfast|lunch|dinner|snack)\s*:\s*/i;

function planForm(plan, recipes) {
  const isEdit = !!plan;
  const linesText = (plan?.items || [])
    .map(i => (i.meal_type === 'dinner' ? '' : i.meal_type + ': ') + i.title).join('\n');
  openModal(`
    <h2>${isEdit ? 'Edit' : 'New'} Meal Plan</h2>
    <div class="form-row"><label>Name</label><input id="f-name" value="${esc(plan?.name || '')}" placeholder="Week E — Thai / SE Asia"></div>
    <div class="form-row"><label>Meals, one per line (in order)</label>
      <textarea id="f-items" rows="7" placeholder="Mild Thai Coconut Chicken Curry\nFamily Pad Thai\nlunch: Freezer Quesadillas">${esc(linesText)}</textarea>
      <div class="li-by" style="margin-top:6px">Lines are dinners unless prefixed ("lunch: …"). Titles that match the recipe box link automatically.</div>
    </div>
    <div class="modal-actions">
      ${isEdit ? '<button class="btn danger" id="f-delete">Delete</button>' : ''}
      <span class="spacer"></span>
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);
  $('#f-cancel').addEventListener('click', closeModal);
  if (isEdit) $('#f-delete').addEventListener('click', async () => {
    if (!confirm('Delete this meal plan? Planned weeks keep their meals.')) return;
    await api.del(`/api/meal-plans/${plan.id}`);
    closeModal(); renderMeals();
  });
  $('#f-save').addEventListener('click', async () => {
    const items = $('#f-items').value.split('\n').map(s => s.trim()).filter(Boolean).map(line => {
      const m = line.match(PLAN_LINE_RE);
      const title = line.replace(PLAN_LINE_RE, '').trim();
      const recipe = recipes.find(r => r.title.toLowerCase() === title.toLowerCase());
      return { title, meal_type: m ? m[1].toLowerCase() : 'dinner', recipe_id: recipe?.id || null };
    });
    const body = { name: $('#f-name').value, items };
    if (!body.name.trim()) { alert('Please enter a name'); return; }
    if (!items.length) { alert('Add at least one meal'); return; }
    try {
      if (isEdit) await api.put(`/api/meal-plans/${plan.id}`, body);
      else await api.post('/api/meal-plans', body);
      closeModal(); renderMeals();
    } catch (e) { alert(e.message); }
  });
}

// ---------- Recipe box ----------

function recipeBox(recipes) {
  const rows = recipes.length ? recipes.map(r => `
    <div class="list-item">
      <span class="li-text"><b>${esc(r.title)}</b>
        <span class="li-by">${(r.ingredients || []).length} ingredient${(r.ingredients || []).length === 1 ? '' : 's'}</span></span>
      <button class="btn ghost small" data-edit-recipe="${r.id}">Edit</button>
      <button class="li-del" data-del-recipe="${r.id}">🗑️</button>
    </div>`).join('') : '<div class="empty">No recipes yet — save one from any meal slot, or add one here.</div>';

  openModal(`
    <h2>📖 Recipe Box</h2>
    ${rows}
    <div class="modal-actions">
      <button class="btn ghost" id="m-close">Close</button>
      <button class="btn" id="m-add">+ New Recipe</button>
    </div>`);
  $('#m-close').addEventListener('click', closeModal);
  $('#m-add').addEventListener('click', () => recipeForm());
  $$('#modal [data-edit-recipe]').forEach(b => b.addEventListener('click', () =>
    recipeForm(recipes.find(r => r.id === Number(b.dataset.editRecipe)))));
  $$('#modal [data-del-recipe]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Delete this recipe? Planned meals keep their titles.')) return;
    await api.del(`/api/recipes/${b.dataset.delRecipe}`);
    closeModal(); renderMeals();
  }));
}

function recipeForm(r = {}) {
  const isEdit = !!r.id;
  openModal(`
    <h2>${isEdit ? 'Edit' : 'New'} Recipe</h2>
    <div class="form-row"><label>Name</label><input id="f-title" value="${esc(r.title || '')}" placeholder="Taco night"></div>
    <div class="form-row"><label>Ingredients (one per line)</label>
      <textarea id="f-ingredients" rows="6">${esc((r.ingredients || []).join('\n'))}</textarea></div>
    <div class="form-row"><label>Notes / method (optional)</label>
      <textarea id="f-notes" rows="8">${esc(r.notes || '')}</textarea></div>
    <div class="modal-actions">
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);
  $('#f-cancel').addEventListener('click', closeModal);
  $('#f-save').addEventListener('click', async () => {
    const body = {
      title: $('#f-title').value,
      ingredients: $('#f-ingredients').value.split('\n').map(s => s.trim()).filter(Boolean),
      notes: $('#f-notes').value || null,
    };
    if (!body.title.trim()) { alert('Please enter a name'); return; }
    try {
      if (isEdit) await api.put(`/api/recipes/${r.id}`, body);
      else await api.post('/api/recipes', body);
      closeModal(); renderMeals();
    } catch (e) { alert(e.message); }
  });
}

// ---------- Chores ----------

// Client-side twin of the server's chore recurrence check (local dates).
function choreApplies(c, d) {
  const freq = c.frequency || 'weekly';
  if (freq === 'monthly') {
    const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return d.getDate() === Math.min(c.month_day || 1, daysInMonth);
  }
  if (!c.days.includes(d.getDay())) return false;
  if (freq === 'biweekly' && c.anchor_date) {
    const weeks = Math.round((startOfWeek(d) - startOfWeek(fromYmd(c.anchor_date))) / (7 * 86400000));
    return ((weeks % 2) + 2) % 2 === 0;
  }
  return true;
}

const FREQ_LABEL = { weekly: '', biweekly: 'every other week', monthly: 'monthly' };

async function renderChores() {
  const start = state.choresWeekStart;
  const end = addDays(start, 6);
  const [chores, comp, rewardData, bonusPoints] = await Promise.all([
    api.get('/api/chores'),
    api.get(`/api/chores/completions?start=${ymd(start)}&end=${ymd(end)}`),
    api.get('/api/rewards'),
    api.get(`/api/bonus-points?start=${ymd(start)}&end=${ymd(end)}`),
  ]);
  const doneSet = new Set(comp.completions.map(c => `${c.chore_id}|${c.date}`));
  const starsByMember = Object.fromEntries(comp.stars.map(s => [s.member_id, s.points]));
  const bonusByKey = {};
  for (const b of bonusPoints) {
    const key = b.member_id ?? 'family';
    bonusByKey[key] = (bonusByKey[key] || 0) + b.points;
  }
  const weeklyFor = (memberId) => (starsByMember[memberId] || 0) + (bonusByKey[memberId] || 0);
  const weeklyFamily = (comp.family_chore_points || 0) + (bonusByKey.family || 0);

  const groups = [];
  for (const m of state.members) {
    const list = chores.filter(c => c.member_id === m.id);
    if (list.length) groups.push({ member: m, chores: list });
  }
  const unassigned = chores.filter(c => !c.member_id || !memberById(c.member_id));
  if (unassigned.length) groups.push({ member: null, chores: unassigned });

  const headRow = ['<div></div>'];
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    headRow.push(`<div class="week-head ${ymd(d) === todayStr() ? 'today' : ''}">
      <div class="dow">${DOW[d.getDay()]}</div><div>${d.getDate()}</div></div>`);
  }

  const blocks = groups.map(g => {
    const rows = g.chores.map(c => {
      let cells = `<div class="chore-row-title"><span class="ic">${esc(c.icon)}</span> ${esc(c.title)}
        ${FREQ_LABEL[c.frequency] ? `<span class="li-by">${FREQ_LABEL[c.frequency]}</span>` : ''}
        <button class="li-del" data-edit-chore="${c.id}" title="Edit">✏️</button></div>`;
      for (let i = 0; i < 7; i++) {
        const d = addDays(start, i);
        const ds = ymd(d);
        const applies = choreApplies(c, d);
        const done = doneSet.has(`${c.id}|${ds}`);
        cells += applies
          ? `<div class="chore-grid-cell ${done ? 'done' : ''}" data-chore="${c.id}" data-date="${ds}">${done ? '⭐' : ''}</div>`
          : '<div class="chore-grid-cell na"></div>';
      }
      return cells;
    }).join('');
    const head = g.member
      ? `<div class="chore-member-head"><span class="avatar">${esc(g.member.avatar)}</span>
           <span class="name" style="color:${g.member.color}">${esc(g.member.name)}</span>
           <span class="star-count">⭐ ${weeklyFor(g.member.id)} this week</span></div>`
      : `<div class="chore-member-head"><span class="avatar">🎉</span><span class="name">Family Bucket</span>
           <span class="star-count">⭐ ${weeklyFamily} this week</span></div>`;
    const label = g.member ? `${g.member.name}'s weekly chores` : 'Weekly family chores';
    return `<div class="chore-member-block">${head}
      <div class="grid-scroll" tabindex="0" role="region" aria-label="${esc(label)}"><div class="week-grid">${headRow.join('')}${rows}</div></div>
    </div>`;
  }).join('');

  const bonusListHtml = bonusPoints.length ? `
    <div class="view-sub" style="margin:14px 0 6px">🎉 Bonus points this week</div>
    <div class="card">${bonusPoints.map(b => `
      <div class="list-item">
        <span class="li-text">${b.member_id ? `${esc(memberById(b.member_id)?.avatar || '')} ${esc(memberById(b.member_id)?.name || 'Member')}` : '🎉 Family Bucket'}
          <strong>+${b.points}⭐</strong>${b.reason ? ` — ${esc(b.reason)}` : ''}</span>
        ${b.awarded_by ? `<span class="li-by">${esc(b.awarded_by)}</span>` : ''}
        <button class="li-del" data-del-bonus="${b.id}">✕</button>
      </div>`).join('')}</div>` : '';

  $('#main').innerHTML = `
    <div class="view-header">
      <div class="cal-controls">
        <button class="btn ghost small" id="wk-prev">‹</button>
        <div class="view-title" style="text-align:center">Chore Chart</div>
        <button class="btn ghost small" id="wk-next">›</button>
        <button class="btn ghost small" id="wk-today">This Week</button>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn ghost" id="add-bonus">+ Award Points</button>
        <button class="btn" id="add-chore">+ Add Chore</button>
      </div>
    </div>
    ${blocks || '<div class="empty" style="font-size:18px">No chores yet — tap "+ Add Chore" to set up your chart.</div>'}
    ${bonusListHtml}
    ${renderRewardsSection(rewardData)}`;

  $('#wk-prev').addEventListener('click', () => { state.choresWeekStart = addDays(start, -7); renderChores(); });
  $('#wk-next').addEventListener('click', () => { state.choresWeekStart = addDays(start, 7); renderChores(); });
  $('#wk-today').addEventListener('click', () => { state.choresWeekStart = startOfWeek(new Date()); renderChores(); });
  $('#add-chore').addEventListener('click', () => choreForm());
  $('#add-bonus').addEventListener('click', () => bonusForm());
  $$('[data-edit-chore]').forEach(b => b.addEventListener('click', () => {
    choreForm(chores.find(c => c.id === Number(b.dataset.editChore)));
  }));
  $$('.chore-grid-cell[data-chore]').forEach(cell => cell.addEventListener('click', async () => {
    await api.post(`/api/chores/${cell.dataset.chore}/toggle`, { date: cell.dataset.date });
    renderChores();
  }));
  $$('[data-del-bonus]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Remove this bonus award?')) return;
    try {
      await api.del(`/api/bonus-points/${b.dataset.delBonus}`);
      renderChores();
    } catch (e) { alert(e.message); }
  }));
  wireRewardsSection(rewardData);
}

function bonusForm() {
  openModal(`
    <h2>Award Bonus Points</h2>
    <div class="form-row"><label>Who</label><select id="f-member">${memberSelectOptions(null, '🎉 Family Bucket')}</select></div>
    <div class="form-row"><label>Points</label><input id="f-points" type="number" min="1" max="50" value="5"></div>
    <div class="form-row"><label>Reason (optional)</label><input id="f-reason" placeholder="Great sharing today!"></div>
    <div class="form-row"><label>Awarded by (optional)</label><input id="f-by" placeholder="Mom, Dad, etc."></div>
    <div class="modal-actions">
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Award</button>
    </div>`);
  $('#f-cancel').addEventListener('click', closeModal);
  $('#f-save').addEventListener('click', async () => {
    const pts = Number($('#f-points').value);
    if (!Number.isInteger(pts) || pts <= 0) { alert('Enter a positive number of points'); return; }
    try {
      await api.post('/api/bonus-points', {
        member_id: $('#f-member').value ? Number($('#f-member').value) : null,
        points: pts,
        reason: $('#f-reason').value || null,
        awarded_by: $('#f-by').value || null,
      });
      closeModal(); renderChores();
    } catch (e) { alert(e.message); }
  });
}

// ---------- Rewards (star store) ----------

function renderRewardsSection(rd) {
  const familyBal = rd.balances.find(x => x.member_id === null);
  const balanceChips = state.members.map(m => {
    const b = rd.balances.find(x => x.member_id === m.id);
    return `<span class="member-chip" style="color:${m.color}">${esc(m.avatar)} ${esc(m.name)}
      <b>⭐ ${b ? b.available : 0}</b></span>`;
  }).join('') + `<span class="member-chip">🎉 Family Bucket <b>⭐ ${familyBal ? familyBal.available : 0}</b></span>`;

  const cards = rd.rewards.length ? rd.rewards.map(r => `
    <div class="card reward-card">
      <div class="reward-icon">${esc(r.icon)}</div>
      <div class="reward-title">${esc(r.title)}</div>
      <div class="reward-cost">⭐ ${r.cost}</div>
      <div style="display:flex;gap:6px;justify-content:center">
        <button class="btn small" data-redeem="${r.id}">Redeem</button>
        <button class="btn ghost small" data-edit-reward="${r.id}">✏️</button>
      </div>
    </div>`).join('') : '<div class="empty">No rewards yet — add something to spend stars on!</div>';

  const recent = rd.recent.length ? `
    <div class="li-by" style="margin-top:10px">Recent: ${rd.recent.slice(0, 5).map(x => {
      const m = memberById(x.member_id);
      return `${m ? esc(m.avatar) : ''} ${esc(x.title)} (−${x.cost}⭐)`;
    }).join(' · ')}</div>` : '';

  return `
    <div class="view-header" style="margin-top:26px">
      <div>
        <div class="view-title" style="font-size:24px">🎁 Reward Store</div>
        <div class="view-sub">Stars earned from chores — spend them here (a parent approves by logging in)</div>
      </div>
      <button class="btn" id="add-reward">+ Add Reward</button>
    </div>
    <div class="member-filter" style="margin-bottom:14px">${balanceChips}</div>
    <div class="family-grid">${cards}</div>
    ${recent}`;
}

function wireRewardsSection(rd) {
  $('#add-reward')?.addEventListener('click', () => rewardForm());
  $$('[data-edit-reward]').forEach(b => b.addEventListener('click', () =>
    rewardForm(rd.rewards.find(r => r.id === Number(b.dataset.editReward)))));
  $$('[data-redeem]').forEach(b => b.addEventListener('click', () => {
    const reward = rd.rewards.find(r => r.id === Number(b.dataset.redeem));
    const familyBal = rd.balances.find(x => x.member_id === null);
    const familyAvail = familyBal ? familyBal.available : 0;
    openModal(`
      <h2>${esc(reward.icon)} Redeem: ${esc(reward.title)}</h2>
      <div class="form-row"><label>Who's spending ⭐ ${reward.cost}?</label>
        <div class="member-filter">${state.members.map(m => {
          const bal = rd.balances.find(x => x.member_id === m.id);
          const avail = bal ? bal.available : 0;
          return `<button class="member-chip" data-who="${m.id}" ${avail < reward.cost ? 'disabled style="opacity:.45"' : `style="color:${m.color}"`}>
            ${esc(m.avatar)} ${esc(m.name)} (⭐ ${avail})</button>`;
        }).join('')}
        <button class="member-chip" data-who="family" ${familyAvail < reward.cost ? 'disabled style="opacity:.45"' : ''}>
          🎉 Family Bucket (⭐ ${familyAvail})</button></div></div>
      <div class="modal-actions"><button class="btn ghost" id="f-cancel">Cancel</button></div>`);
    $('#f-cancel').addEventListener('click', closeModal);
    $$('#modal [data-who]:not([disabled])').forEach(chip => chip.addEventListener('click', async () => {
      try {
        const who = chip.dataset.who;
        await api.post(`/api/rewards/${reward.id}/redeem`, { member_id: who === 'family' ? null : Number(who) });
        closeModal(); renderChores();
      } catch (e) { alert(e.message); }
    }));
  }));
}

function rewardForm(r = {}) {
  const isEdit = !!r.id;
  const ICONS = ['🎁', '🍦', '📱', '🎬', '🧸', '🎮', '🍕', '💵', '🌙', '🎨'];
  openModal(`
    <h2>${isEdit ? 'Edit' : 'New'} Reward</h2>
    <div class="form-row"><label>Reward</label><input id="f-title" value="${esc(r.title || '')}" placeholder="Ice cream trip"></div>
    <div class="form-row"><label>Icon</label>
      <div class="emoji-picker">${ICONS.map(i =>
        `<button class="emoji-opt ${(r.icon || '🎁') === i ? 'on' : ''}" data-emoji="${i}">${i}</button>`).join('')}</div></div>
    <div class="form-row"><label>Cost (stars)</label><input id="f-cost" type="number" min="1" value="${r.cost || 10}"></div>
    <div class="modal-actions">
      ${isEdit ? '<button class="btn danger" id="f-delete">Delete</button>' : ''}
      <span class="spacer"></span>
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);
  $$('#modal .emoji-opt').forEach(b => b.addEventListener('click', () => {
    $$('#modal .emoji-opt').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
  }));
  $('#f-cancel').addEventListener('click', closeModal);
  if (isEdit) $('#f-delete').addEventListener('click', async () => {
    if (!confirm('Delete this reward? Past redemptions keep their history.')) return;
    await api.del(`/api/rewards/${r.id}`);
    closeModal(); renderChores();
  });
  $('#f-save').addEventListener('click', async () => {
    const body = {
      title: $('#f-title').value,
      icon: $('#modal .emoji-opt.on')?.dataset.emoji || '🎁',
      cost: Number($('#f-cost').value) || 10,
    };
    if (!body.title.trim()) { alert('Please enter a reward name'); return; }
    try {
      if (isEdit) await api.put(`/api/rewards/${r.id}`, body);
      else await api.post('/api/rewards', body);
      closeModal(); renderChores();
    } catch (e) { alert(e.message); }
  });
}

function choreForm(chore = {}) {
  const isEdit = !!chore.id;
  const days = chore.days || [0, 1, 2, 3, 4, 5, 6];
  openModal(`
    <h2>${isEdit ? 'Edit Chore' : 'New Chore'}</h2>
    <div class="form-row"><label>Chore</label><input id="f-title" value="${esc(chore.title || '')}" placeholder="Make bed"></div>
    <div class="form-row"><label>Icon</label>
      <div class="emoji-picker">${CHORE_ICONS.map(i =>
        `<button class="emoji-opt ${(chore.icon || '🧹') === i ? 'on' : ''}" data-emoji="${i}">${i}</button>`).join('')}</div>
    </div>
    <div class="form-row"><label>Assigned to</label><select id="f-member">${memberSelectOptions(chore.member_id, 'Anyone')}</select></div>
    <div class="form-row"><label>Repeats</label>
      <select id="f-freq">
        <option value="weekly" ${(chore.frequency || 'weekly') === 'weekly' ? 'selected' : ''}>Every week</option>
        <option value="biweekly" ${chore.frequency === 'biweekly' ? 'selected' : ''}>Every other week</option>
        <option value="monthly" ${chore.frequency === 'monthly' ? 'selected' : ''}>Monthly</option>
      </select>
    </div>
    <div class="form-row" id="row-days"><label>Days</label>
      <div class="day-picker">${DOW.map((d, i) =>
        `<button class="day-pick ${days.includes(i) ? 'on' : ''}" data-day="${i}">${d[0]}</button>`).join('')}</div>
    </div>
    <div class="form-row" id="row-anchor" style="display:none"><label>Starting</label>
      <select id="f-anchor">
        <option value="this">This week</option>
        <option value="next">Next week</option>
      </select>
    </div>
    <div class="form-row" id="row-mday" style="display:none"><label>Day of month</label>
      <input id="f-mday" type="number" min="1" max="31" value="${chore.month_day || new Date().getDate()}">
    </div>
    <div class="form-row"><label>Stars (points)</label><input id="f-points" type="number" min="1" max="10" value="${chore.points || 1}"></div>
    <div class="modal-actions">
      ${isEdit ? '<button class="btn danger" id="f-delete">Delete</button>' : ''}
      <span class="spacer"></span>
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);

  $$('#modal .emoji-opt').forEach(b => b.addEventListener('click', () => {
    $$('#modal .emoji-opt').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
  }));
  $$('#modal .day-pick').forEach(b => b.addEventListener('click', () => b.classList.toggle('on')));
  const syncFreqRows = () => {
    const f = $('#f-freq').value;
    $('#row-days').style.display = f === 'monthly' ? 'none' : '';
    $('#row-anchor').style.display = f === 'biweekly' ? '' : 'none';
    $('#row-mday').style.display = f === 'monthly' ? '' : 'none';
  };
  $('#f-freq').addEventListener('change', syncFreqRows);
  syncFreqRows();
  $('#f-cancel').addEventListener('click', closeModal);
  if (isEdit) $('#f-delete').addEventListener('click', async () => {
    if (!confirm('Delete this chore and its history?')) return;
    await api.del(`/api/chores/${chore.id}`);
    closeModal(); renderChores();
  });
  $('#f-save').addEventListener('click', async () => {
    const freq = $('#f-freq').value;
    const body = {
      title: $('#f-title').value,
      icon: $('#modal .emoji-opt.on')?.dataset.emoji || '🧹',
      member_id: $('#f-member').value ? Number($('#f-member').value) : null,
      days: $$('#modal .day-pick.on').map(b => Number(b.dataset.day)),
      points: Number($('#f-points').value) || 1,
      frequency: freq,
      month_day: Number($('#f-mday').value) || 1,
      // biweekly anchors to the week being viewed (or the next one)
      anchor_date: freq === 'biweekly'
        ? ymd(addDays(state.choresWeekStart, $('#f-anchor').value === 'next' ? 7 : 0))
        : null,
    };
    if (!body.title.trim()) { alert('Please enter a chore name'); return; }
    if (freq !== 'monthly' && !body.days.length) { alert('Pick at least one day'); return; }
    if (freq === 'monthly') body.days = [0, 1, 2, 3, 4, 5, 6];
    try {
      if (isEdit) await api.put(`/api/chores/${chore.id}`, body);
      else await api.post('/api/chores', body);
      closeModal(); renderChores();
    } catch (e) { alert(e.message); }
  });
}

// ---------- Reading ----------
// Each child's bookshelf. A parent scans ISBN barcodes with "Add books";
// the child (or a parent, or the wall tablet) taps "Finished!" to earn the
// book's stars. Finished books are totalled into star balances by the API.

const BOOK_DUE_SOON_DAYS = 3;          // library books due within this many days are flagged
const FINISHED_SHOWN = 8;              // finished books shown per child before "Show all"
const ZXING_URL = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js';
const ZXING_SRI = 'sha384-BzBxP10ZE72aitqj5UMmUsbKFliP/DZqA8Wq+BNNhlIJDGoEd1tpkMYXOg9+n6sB';
const readingUi = { showAll: new Set(), win: null };

// Covers come from an external host: if one fails to load, drop the <img> and
// the title text underneath shows instead.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.classList.contains('book-cover-img')) img.remove();
}, true);

// ISBN-13 (978/979 + check digit) or ISBN-10 (converted) -> 13 digits, else null.
// Same rules as the server (lib/books.js); non-book barcodes return null.
function isbnClean(input) {
  const s = String(input ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/^ISBN(?:1[03])?:?/, '');
  const check13 = (f) => {
    let t = 0;
    for (let i = 0; i < 12; i++) t += Number(f[i]) * (i % 2 ? 3 : 1);
    return String((10 - (t % 10)) % 10);
  };
  if (/^97[89]\d{10}$/.test(s)) return check13(s.slice(0, 12)) === s[12] ? s : null;
  if (/^\d{9}[\dX]$/.test(s)) {
    let t = 0;
    for (let i = 0; i < 10; i++) t += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
    if (t % 11 !== 0) return null;
    const base = '978' + s.slice(0, 9);
    return base + check13(base);
  }
  return null;
}

function bookCoverHtml(r, large) {
  const url = /^https:\/\//i.test(r.cover_url || '') ? r.cover_url : '';
  return `<div class="book-cover${large ? ' lg' : ''}"><span class="book-cover-text">${esc(r.title || 'Book')}</span>${
    url ? `<img class="book-cover-img" src="${esc(url)}" alt="Cover of ${esc(r.title || 'the book')}" width="${large ? 72 : 56}" height="${large ? 108 : 84}" loading="lazy" referrerpolicy="no-referrer">` : ''}</div>`;
}

function bookDaysLeft(r) {
  return Math.round((fromYmd(r.due_date) - fromYmd(todayStr())) / 86400000);
}

// Library books not yet handed back: red when overdue, orange within a few days.
function bookDueBadge(r) {
  if (r.source !== 'library') return '';
  if (r.returned_on) return '<span class="due-badge">✓ Returned</span>';
  if (!r.due_date) return '<span class="due-badge">📚 Library</span>';
  const n = bookDaysLeft(r);
  const d = fromYmd(r.due_date);
  const label = `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
  if (n < 0) return `<span class="due-badge overdue">⚠ Overdue · ${label}</span>`;
  if (n === 0) return '<span class="due-badge today">Due today</span>';
  if (n <= BOOK_DUE_SOON_DAYS) return `<span class="due-badge today">Due ${n === 1 ? 'tomorrow' : 'in ' + n + ' days'}</span>`;
  return `<span class="due-badge">📚 Due ${label}</span>`;
}

function bookRowHtml(r, isParent) {
  const finished = r.status === 'finished';
  const libOut = r.source === 'library' && !r.returned_on;
  const flag = libOut && r.due_date && bookDaysLeft(r) < 0 ? ' overdue' : libOut && r.due_date && bookDaysLeft(r) <= BOOK_DUE_SOON_DAYS ? ' soon' : '';
  const acts = [];
  if (!finished) acts.push(`<button class="btn book-finish" data-book-finish="${r.id}">Finished! 🎉</button>`);
  if (isParent) {
    if (finished) acts.push(`<button class="btn ghost small" data-book-unfinish="${r.id}">Undo finish</button>`);
    if (libOut) acts.push(`<button class="btn ghost small" data-book-return="${r.id}">Returned</button>`);
    acts.push(`<button class="btn ghost small" data-book-edit="${r.id}" aria-label="Edit ${esc(r.title)}">✏️</button>`);
  }
  return `<div class="book-row${flag}">
    ${bookCoverHtml(r)}
    <div class="book-info">
      <div class="book-title">${esc(r.title)}</div>
      ${r.author ? `<div class="book-author">${esc(r.author)}</div>` : ''}
      <div class="book-meta">${bookDueBadge(r)}<span class="book-pts">⭐ ${finished ? '+' : ''}${r.points}</span></div>
      ${acts.length ? `<div class="book-actions">${acts.join('')}</div>` : ''}
    </div>
  </div>`;
}

async function renderReading() {
  const isParent = !!auth.session?.parent;
  let rows = [], loadError = '';
  try { rows = await api.get('/api/reading-log'); } catch (e) { loadError = e.message; }

  const cards = state.members.map(m => {
    const mine = rows.filter(r => r.member_id === m.id);
    const reading = mine.filter(r => r.status === 'reading');
    const finished = mine.filter(r => r.status === 'finished').sort((a, b) => {
      const ao = a.source === 'library' && !a.returned_on ? 0 : 1, bo = b.source === 'library' && !b.returned_on ? 0 : 1;
      return ao - bo || (b.finished_on || '').localeCompare(a.finished_on || '') || b.id - a.id;
    });
    const stars = finished.reduce((t, r) => t + r.points, 0);
    const all = readingUi.showAll.has(m.id);
    const shown = all ? finished : finished.slice(0, FINISHED_SHOWN);
    return `<div class="card reading-card">
      <div class="chore-member-head"><span class="avatar">${esc(m.avatar)}</span>
        <span class="name" style="color:${esc(m.color)}">${esc(m.name)}</span>
        <span class="star-count">📖 ${finished.length} · ⭐ ${stars}</span></div>
      <div class="view-sub reading-sub">Reading now</div>
      ${reading.length ? reading.map(r => bookRowHtml(r, isParent)).join('') : '<div class="empty">No book on the shelf yet 📚</div>'}
      ${finished.length ? `<div class="view-sub reading-sub">Finished (${finished.length})</div>
        ${shown.map(r => bookRowHtml(r, isParent)).join('')}
        ${finished.length > FINISHED_SHOWN ? `<button class="btn ghost small" data-book-more="${m.id}">${all ? 'Show fewer' : `Show all ${finished.length}`}</button>` : ''}` : ''}
    </div>`;
  }).join('');

  $('#main').innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">Reading</div>
        <div class="view-sub">Finish a book, earn stars ⭐</div>
      </div>
      ${isParent ? '<button class="btn" id="add-books">📚 Add books</button>' : ''}
    </div>
    ${readingUi.win ? `<div class="routine-done-banner book-win" id="book-win">${readingUi.win}</div>` : ''}
    ${loadError ? `<div class="empty">Could not load the reading log: ${esc(loadError)}</div>` : ''}
    <div class="reading-grid">${cards || '<div class="empty">Add family members first.</div>'}</div>`;

  if (readingUi.win) {
    readingUi.win = null;
    setTimeout(() => $('#book-win')?.remove(), 7000);
  }

  $('#add-books')?.addEventListener('click', openAddBooks);
  $$('[data-book-finish]').forEach(btn => btn.addEventListener('click', async () => {
    const r = rows.find(x => x.id === Number(btn.dataset.bookFinish));
    btn.disabled = true;
    try {
      await api.post(`/api/reading-log/${r.id}/finish`, { date: todayStr() });
      const m = memberById(r.member_id);
      readingUi.win = `🎉 ${esc(m ? m.name : 'You')} finished ${esc(r.title)}! +${r.points} ⭐`;
    } catch (e) { alert(e.message); }
    renderReading();
  }));
  const act = (attr, fn) => $$(`[${attr}]`).forEach(btn => btn.addEventListener('click', async () => {
    const r = rows.find(x => x.id === Number(btn.getAttribute(attr)));
    try { await fn(r); renderReading(); } catch (e) { alert(e.message); }
  }));
  act('data-book-unfinish', (r) => confirm(`Undo "${r.title}"? Its ${r.points} stars come back off.`)
    ? api.post(`/api/reading-log/${r.id}/unfinish`, {}) : null);
  act('data-book-return', (r) => api.post(`/api/reading-log/${r.id}/return`, { date: todayStr() }));
  $$('[data-book-edit]').forEach(b => b.addEventListener('click', () =>
    bookEditForm(rows.find(x => x.id === Number(b.dataset.bookEdit)))));
  $$('[data-book-more]').forEach(b => b.addEventListener('click', () => {
    const id = Number(b.dataset.bookMore);
    readingUi.showAll.has(id) ? readingUi.showAll.delete(id) : readingUi.showAll.add(id);
    renderReading();
  }));
}

// Parent-only: change points / due date, undo a return, or delete the entry.
function bookEditForm(r) {
  const m = memberById(r.member_id);
  openModal(`
    <h2>✏️ ${esc(r.title)}</h2>
    <div class="view-sub" style="margin-bottom:12px">${m ? `${esc(m.avatar)} ${esc(m.name)}` : ''}</div>
    <div class="form-row"><label>Stars when finished</label>
      <input id="f-points" type="number" inputmode="numeric" min="0" max="100" value="${r.points}"></div>
    ${r.source === 'library' ? `<div class="form-row"><label>Due back</label>
      <input id="f-due" type="date" value="${esc(r.due_date || '')}"></div>` : ''}
    <div class="modal-actions">
      <button class="btn danger" id="f-delete">Delete</button>
      ${r.source === 'library' && r.returned_on ? '<button class="btn ghost" id="f-unreturn">Not returned</button>' : ''}
      <span class="spacer"></span>
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);
  $('#f-cancel').addEventListener('click', closeModal);
  $('#f-delete').addEventListener('click', async () => {
    if (!confirm(`Delete "${r.title}" from ${m ? m.name : 'the'} shelf?${r.status === 'finished' ? ' Its stars come off too.' : ''}`)) return;
    try { await api.del(`/api/reading-log/${r.id}`); closeModal(); renderReading(); } catch (e) { alert(e.message); }
  });
  $('#f-unreturn')?.addEventListener('click', async () => {
    try { await api.post(`/api/reading-log/${r.id}/return`, { returned: false }); closeModal(); renderReading(); }
    catch (e) { alert(e.message); }
  });
  $('#f-save').addEventListener('click', async () => {
    const points = Number($('#f-points').value);
    if (!Number.isInteger(points) || points < 0 || points > 100) { alert('Stars must be a whole number from 0 to 100'); return; }
    const body = { points };
    if ($('#f-due')) {
      if (!$('#f-due').value) { alert('Pick a due date'); return; }
      body.due_date = $('#f-due').value;
    }
    try { await api.put(`/api/reading-log/${r.id}`, body); closeModal(); renderReading(); }
    catch (e) { alert(e.message); }
  });
}

// ---------- Add books (ISBN scanner, parents) ----------
// The camera stays open between books so a whole stack goes in one pass.
// Detection: the browser's BarcodeDetector where it supports EAN-13 (Chrome on
// Android); otherwise the ZXing library is loaded from a CDN on demand (iPhones).
// Typing an ISBN always works, with or without a camera.

const scan = {
  gen: 0,            // bumped by stopScanner(): lets stale async steps notice they were cancelled
  stream: null, reader: null, timer: null,
  busy: false,       // a book is being looked up / confirmed: ignore the camera
  lastIsbn: '', lastAt: 0,
  added: [],         // books saved during this session
  card: null,
  zxingLoad: null,
};
const SCAN_REPEAT_MS = 8000;   // the same barcode is ignored this long after it was last handled

function stopScanner() {
  scan.gen++;
  clearTimeout(scan.timer); scan.timer = null;
  try { scan.reader?.reset(); } catch { /* already stopped */ }
  scan.reader = null;
  if (scan.stream) scan.stream.getTracks().forEach(t => t.stop());
  scan.stream = null;
  const v = $('#scan-video');
  if (v) v.srcObject = null;
}

// The camera must never run in the background.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && scan.stream) {
    stopScanner();
    if ($('#scan-cam')) setScanMsg('Camera paused. Tap here to turn it back on.', true);
  }
});
window.addEventListener('pagehide', stopScanner);

function setScanMsg(text, restart) {
  const el = $('#scan-msg');
  if (!el) return;
  el.textContent = text;
  el.onclick = restart ? () => { setScanMsg('Starting camera…'); startScanner(); } : null;
  el.style.cursor = restart ? 'pointer' : '';
}

function scanNoCamera(text) {
  $('#scan-cam')?.classList.add('off');
  setScanMsg(text);
}

function loadZxing() {
  if (window.ZXing) return Promise.resolve();
  if (!scan.zxingLoad) {
    scan.zxingLoad = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = ZXING_URL; s.integrity = ZXING_SRI; s.crossOrigin = 'anonymous';
      s.onload = resolve;
      s.onerror = () => { scan.zxingLoad = null; s.remove(); reject(new Error('barcode library did not load')); };
      document.head.appendChild(s);
    });
  }
  return scan.zxingLoad;
}

async function startScanner() {
  $('#scan-cam')?.classList.remove('off');
  const gen = ++scan.gen;
  const stale = () => gen !== scan.gen;
  if (!navigator.mediaDevices?.getUserMedia) {
    scanNoCamera('This browser cannot open the camera here (it needs a secure https page). Type the ISBN below instead.');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch (e) {
    if (stale()) return;
    scanNoCamera(
      e.name === 'NotAllowedError' || e.name === 'SecurityError'
        ? 'Camera permission was denied. Allow the camera for this site in your browser settings, or type the ISBN below.'
        : e.name === 'NotFoundError' || e.name === 'OverconstrainedError'
          ? 'No camera found on this device. Type the ISBN below instead.'
          : `The camera could not start (${e.name || 'error'}). Type the ISBN below instead.`);
    return;
  }
  if (stale()) { stream.getTracks().forEach(t => t.stop()); return; }   // closed while the permission prompt was up
  scan.stream = stream;
  const video = $('#scan-video');
  if (!video) { stopScanner(); return; }

  // Native detector, when it can read EAN-13 (book barcodes).
  let detector = null;
  if ('BarcodeDetector' in window) {
    try {
      const supported = await BarcodeDetector.getSupportedFormats();
      const formats = ['ean_13', 'ean_8', 'upc_a'].filter(f => supported.includes(f));
      if (formats.includes('ean_13')) detector = new BarcodeDetector({ formats });
    } catch { /* fall back to the library */ }
  }
  if (stale()) return;

  if (detector) {
    video.srcObject = stream;
    video.muted = true; video.setAttribute('playsinline', '');
    try { await video.play(); } catch { /* autoplay will start it */ }
    setScanMsg('Point the camera at the barcode on the back of the book');
    const tick = async () => {
      if (stale()) return;
      if (!scan.busy && video.readyState >= 2) {
        try {
          for (const c of await detector.detect(video)) { onScanCode(c.rawValue); if (scan.busy) break; }
        } catch { /* a bad frame; try the next one */ }
      }
      if (!stale()) scan.timer = setTimeout(tick, 200);
    };
    tick();
    return;
  }

  // Fallback (iPhone Safari has no BarcodeDetector).
  setScanMsg('Loading the barcode reader…');
  try { await loadZxing(); } catch {
    if (!stale()) { stopScanner(); scanNoCamera('The barcode reader could not be loaded (are you online?). Type the ISBN below instead.'); }
    return;
  }
  if (stale()) return;
  try {
    const hints = new Map();
    hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS,
      [ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8, ZXing.BarcodeFormat.UPC_A]);
    hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
    scan.reader = new ZXing.BrowserMultiFormatReader(hints, 250);
    // ZXing attaches the stream to the video element and starts it itself.
    await scan.reader.decodeFromStream(stream, video, (result) => {
      if (result && !stale()) onScanCode(result.getText());   // errors here just mean "no barcode in this frame"
    });
    if (!stale()) setScanMsg('Point the camera at the barcode on the back of the book');
  } catch {
    if (!stale()) { stopScanner(); scanNoCamera('The barcode reader failed to start. Type the ISBN below instead.'); }
  }
}

function onScanCode(raw) {
  if (scan.busy) return;
  const isbn = isbnClean(raw);
  if (!isbn) return;                                   // not a book barcode: ignore quietly
  const now = Date.now();
  if (isbn === scan.lastIsbn && now - scan.lastAt < SCAN_REPEAT_MS) return;   // same book still in view
  navigator.vibrate?.(60);
  handleIsbn(isbn);
}

function openAddBooks() {
  stopScanner();                       // openModal also does this; keep it explicit
  scan.busy = false; scan.lastIsbn = ''; scan.lastAt = 0; scan.added = []; scan.card = null;
  openModal(`
    <h2>📚 Add books</h2>
    <div class="scan-cam" id="scan-cam">
      <video id="scan-video" playsinline muted></video>
      <div class="scan-guide"></div>
      <div class="scan-msg" id="scan-msg">Starting camera…</div>
    </div>
    <div id="scan-panel"></div>
    <div id="scan-added"></div>
    <div class="modal-actions"><button class="btn" id="scan-done">Done</button></div>`);
  $('#scan-done').addEventListener('click', () => { closeModal(); if (state.view === 'reading') renderReading(); });
  showScanIdle();
  renderScanAdded();
  startScanner();
}

function showScanIdle(message) {
  const panel = $('#scan-panel');
  if (!panel) return;
  scan.card = null;
  panel.innerHTML = `
    ${message ? `<div class="scan-note" id="scan-note">${esc(message)}</div>` : ''}
    <div class="form-row"><label>Or type the ISBN</label>
      <div class="scan-type">
        <input id="scan-isbn" inputmode="numeric" placeholder="978…" aria-label="ISBN">
        <button class="btn" id="scan-go">Look up</button>
      </div></div>`;
  const go = () => {
    const raw = $('#scan-isbn').value;
    const isbn = isbnClean(raw);
    if (!isbn) { showScanIdle('That does not look like a book ISBN. Check the digits (13 digits starting 978 or 979, or a 10-digit ISBN).'); $('#scan-isbn').value = raw; return; }
    handleIsbn(isbn);
  };
  $('#scan-go').addEventListener('click', go);
  $('#scan-isbn').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  scan.busy = false;
}

function renderScanAdded() {
  const el = $('#scan-added');
  if (!el) return;
  el.innerHTML = scan.added.length ? `
    <div class="view-sub reading-sub">Added this session (${scan.added.length})</div>
    ${scan.added.map(a => `<div class="scan-added-row">✓ <b>${esc(a.title)}</b>
      <span class="li-by">${a.who.map(esc).join(', ')}${a.library ? ' · due ' + esc(a.due) : ''}</span></div>`).join('')}` : '';
}

async function handleIsbn(isbn) {
  scan.busy = true;
  scan.lastIsbn = isbn; scan.lastAt = Date.now();
  const panel = $('#scan-panel');
  if (!panel) return;
  panel.innerHTML = `<div class="scan-note">Looking up ${esc(isbn)}…</div>`;
  let res;
  try { res = await api.get(`/api/books/lookup?isbn=${isbn}`); }
  catch (e) {
    if ($('#scan-panel')) showScanIdle(`Lookup failed: ${e.message}`);
    scan.lastAt = Date.now();
    return;
  }
  if (!$('#scan-panel')) return;       // modal was closed meanwhile
  showBookCard(res);
}

function showBookCard(res) {
  const panel = $('#scan-panel');
  const book = res.book;
  const kids = state.members;          // members carry no kid/adult flag, so everyone is offered
  const picked = new Set();
  let library = false;
  const due = ymd(addDays(new Date(), 21));
  scan.card = res;
  panel.innerHTML = `
    <div class="book-card">
      <div class="book-row">
        ${bookCoverHtml(book, true)}
        <div class="book-info">
          ${res.found ? `<div class="book-title">${esc(book.title)}</div>
            ${book.author ? `<div class="book-author">${esc(book.author)}</div>` : ''}
            <div class="li-by">${book.pages ? book.pages + ' pages · ' : ''}ISBN ${esc(res.isbn)}</div>`
          : `<div class="scan-note" style="margin:0 0 8px">${res.lookup_failed
              ? 'Could not reach the book lookup right now.' : 'This book was not found.'} Type the title and author:</div>
            <div class="li-by">ISBN ${esc(res.isbn)}</div>`}
        </div>
      </div>
      ${res.found ? '' : `<div class="form-row"><label>Title</label><input id="scan-title" maxlength="300"></div>
        <div class="form-row"><label>Author (optional)</label><input id="scan-author" maxlength="300"></div>`}
      <div class="form-row"><label>Who is reading it? Tap one or more</label>
        <div class="member-filter">${kids.map(m => `<button class="member-chip who-btn" data-who="${m.id}" style="color:${esc(m.color)}"
          aria-pressed="false">${esc(m.avatar)} ${esc(m.name)}</button>`).join('')}</div></div>
      <div class="form-row">
        <button class="member-chip who-btn" id="scan-lib" aria-pressed="false" style="color:var(--ink)">📚 Library book</button>
        <div id="scan-due-row" style="display:none;margin-top:8px"><label>Due back</label>
          <input id="scan-due" type="date" value="${due}"></div></div>
      <div class="form-row"><label>Stars when finished</label>
        <input id="scan-points" type="number" inputmode="numeric" min="0" max="100" value="${res.suggested_points}"></div>
      <div id="scan-err" class="empty" style="display:none;color:#c85454"></div>
      <div class="modal-actions">
        <button class="btn ghost" id="scan-skip">Skip</button>
        <button class="btn" id="scan-save">Save</button>
      </div>
    </div>`;
  const fail = (m) => { const el = $('#scan-err'); el.textContent = m; el.style.display = 'block'; };
  $$('#scan-panel [data-who]').forEach(b => b.addEventListener('click', () => {
    const id = Number(b.dataset.who);
    picked.has(id) ? picked.delete(id) : picked.add(id);
    b.classList.toggle('on', picked.has(id));
    b.setAttribute('aria-pressed', picked.has(id));
  }));
  $('#scan-lib').addEventListener('click', () => {
    library = !library;
    $('#scan-lib').classList.toggle('on', library);
    $('#scan-lib').setAttribute('aria-pressed', library);
    $('#scan-due-row').style.display = library ? '' : 'none';
  });
  $('#scan-skip').addEventListener('click', () => { scan.lastAt = Date.now(); showScanIdle(); });
  $('#scan-save').addEventListener('click', async () => {
    const title = res.found ? book.title : $('#scan-title').value.trim();
    if (!title) return fail('Type the book title first.');
    if (!picked.size) return fail('Tap who is reading it.');
    const points = Number($('#scan-points').value);
    if (!Number.isInteger(points) || points < 0 || points > 100) return fail('Stars must be a whole number from 0 to 100.');
    if (library && !$('#scan-due').value) return fail('Pick the due date.');
    $('#scan-save').disabled = true;
    const gen = scan.gen;
    try {
      await api.post('/api/reading-log', {
        isbn: res.isbn, title,
        author: res.found ? book.author : $('#scan-author').value.trim(),
        cover_url: book.cover_url, pages: book.pages,
        member_ids: [...picked], source: library ? 'library' : 'owned',
        due_date: library ? $('#scan-due').value : null, points,
      });
    } catch (e) {
      if ($('#scan-err')) { $('#scan-save').disabled = false; fail(e.message); } else alert(e.message);
      return;
    }
    scan.added.unshift({
      title, who: [...picked].map(id => memberById(id)?.name || 'Child'),
      library, due: library ? $('#scan-due')?.value : '',
    });
    scan.lastAt = Date.now();          // the book is probably still in front of the camera
    if (!$('#scan-panel')) { if (state.view === 'reading') renderReading(); return; }
    renderScanAdded();
    showScanIdle();
  });
}

// "Books due soon" lines for the Today screen: unreturned library books due
// within BOOK_DUE_SOON_DAYS (or overdue). Quietly empty if the log is unavailable.
async function fetchBooksDue() {
  try { return await api.get(`/api/reading-log?due_by=${ymd(addDays(new Date(), BOOK_DUE_SOON_DAYS))}`); }
  catch { return []; }
}

// ---------- Routines ----------

async function renderRoutines() {
  const routines = await api.get(`/api/routines?date=${todayStr()}`);
  const weekday = new Date().getDay();

  const cards = routines.map(r => {
    const m = r.member_id ? memberById(r.member_id) : null;
    const todayApplies = r.days.includes(weekday);
    const doneCount = r.items.filter(i => i.done).length;
    return `<div class="card">
      <h3>${esc(r.icon)} ${esc(r.title)}${m ? ` · ${esc(m.avatar)} ${esc(m.name)}` : ''}
        <span style="margin-left:auto;display:flex;gap:8px;align-items:center">
          ${todayApplies ? `<span class="li-by">${doneCount}/${r.items.length} today</span>` : '<span class="li-by">not today</span>'}
          <button class="li-del" data-edit-routine="${r.id}">✏️</button>
        </span></h3>
      <div class="li-by" style="margin-bottom:8px">
        ${r.start_time ? `${fmtTime(r.start_time)}${r.end_time ? ' – ' + fmtTime(r.end_time) : ''}` : 'Any time'}
        · ${r.days.length === 7 ? 'Every day' : r.days.map(d => DOW[d]).join(', ')}</div>
      ${r.items.map(i => `
        <div class="chore-line ${i.done ? 'done' : ''}">
          <button class="chore-check ${i.done ? 'done' : ''}" data-ritem="${i.id}" ${todayApplies ? '' : 'disabled'}>${i.done ? '✓' : ''}</button>
          <span>${esc(i.icon)}</span><span class="chore-title">${esc(i.text)}</span>
        </div>`).join('') || '<div class="empty">No steps yet</div>'}
    </div>`;
  }).join('');

  $('#main').innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">Routines</div>
        <div class="view-sub">Morning and bedtime checklists — they pop up on the Today screen during their window</div>
      </div>
      <button class="btn" id="add-routine">+ Add Routine</button>
    </div>
    <div class="lists-grid">${cards || '<div class="empty" style="font-size:18px">No routines yet — try a Morning Routine: brush teeth, get dressed, pack backpack.</div>'}</div>`;

  $('#add-routine').addEventListener('click', () => routineForm());
  $$('[data-edit-routine]').forEach(b => b.addEventListener('click', () =>
    routineForm(routines.find(r => r.id === Number(b.dataset.editRoutine)))));
  $$('[data-ritem]:not([disabled])').forEach(btn => btn.addEventListener('click', async () => {
    await api.post(`/api/routine-items/${btn.dataset.ritem}/toggle`, { date: todayStr() });
    renderRoutines();
  }));
}

function routineForm(r = {}) {
  const isEdit = !!r.id;
  const days = r.days || [1, 2, 3, 4, 5];
  const ICONS = ['🌅', '🌙', '🎒', '🛁', '📚', '🏠'];
  openModal(`
    <h2>${isEdit ? 'Edit' : 'New'} Routine</h2>
    <div class="form-row"><label>Name</label><input id="f-title" value="${esc(r.title || '')}" placeholder="Morning routine"></div>
    <div class="form-row"><label>Icon</label>
      <div class="emoji-picker">${ICONS.map(i =>
        `<button class="emoji-opt ${(r.icon || '🌅') === i ? 'on' : ''}" data-emoji="${i}">${i}</button>`).join('')}</div></div>
    <div class="form-row"><label>Who</label><select id="f-member">${memberSelectOptions(r.member_id)}</select></div>
    <div class="form-cols">
      <div class="form-row"><label>Shows from</label><input id="f-start" type="time" value="${r.start_time || ''}"></div>
      <div class="form-row"><label>Until</label><input id="f-end" type="time" value="${r.end_time || ''}"></div>
    </div>
    <div class="form-row"><label>Days</label>
      <div class="day-picker">${DOW.map((d, i) =>
        `<button class="day-pick ${days.includes(i) ? 'on' : ''}" data-day="${i}">${d[0]}</button>`).join('')}</div></div>
    <div class="form-row"><label>Steps (one per line)</label>
      <textarea id="f-items" rows="6" placeholder="Brush teeth\nGet dressed\nPack backpack">${esc((r.items || []).map(i => i.text).join('\n'))}</textarea></div>
    <div class="modal-actions">
      ${isEdit ? '<button class="btn danger" id="f-delete">Delete</button>' : ''}
      <span class="spacer"></span>
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);
  $$('#modal .emoji-opt').forEach(b => b.addEventListener('click', () => {
    $$('#modal .emoji-opt').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
  }));
  $$('#modal .day-pick').forEach(b => b.addEventListener('click', () => b.classList.toggle('on')));
  $('#f-cancel').addEventListener('click', closeModal);
  if (isEdit) $('#f-delete').addEventListener('click', async () => {
    if (!confirm('Delete this routine and its history?')) return;
    await api.del(`/api/routines/${r.id}`);
    closeModal(); renderRoutines();
  });
  $('#f-save').addEventListener('click', async () => {
    const body = {
      title: $('#f-title').value,
      icon: $('#modal .emoji-opt.on')?.dataset.emoji || '🌅',
      member_id: $('#f-member').value ? Number($('#f-member').value) : null,
      start_time: $('#f-start').value || null,
      end_time: $('#f-end').value || null,
      days: $$('#modal .day-pick.on').map(b => Number(b.dataset.day)),
      items: $('#f-items').value.split('\n').map(s => s.trim()).filter(Boolean).map(text => ({ text })),
    };
    if (!body.title.trim()) { alert('Please enter a name'); return; }
    if (!body.days.length) { alert('Pick at least one day'); return; }
    try {
      if (isEdit) await api.put(`/api/routines/${r.id}`, body);
      else await api.post('/api/routines', body);
      closeModal(); renderRoutines();
    } catch (e) { alert(e.message); }
  });
}

// ---------- Lists ----------

// Due-date badge: red when overdue, highlighted today, muted otherwise.
function dueBadge(i) {
  if (!i.due_date) return '';
  const d = fromYmd(i.due_date);
  const today = todayStr();
  const label = `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
  if (i.done) return `<span class="due-badge">${label}</span>`;
  if (i.due_date < today) return `<span class="due-badge overdue">⚠ ${label}</span>`;
  if (i.due_date === today) return `<span class="due-badge today">Today</span>`;
  return `<span class="due-badge">${label}</span>`;
}

async function renderLists() {
  const lists = await api.get('/api/lists');
  const filter = state.listsFilter;

  // Person filter: only to-do lists apply (groceries are family-wide).
  const shown = filter === null ? lists : lists.filter(l => l.type === 'todo');

  const cards = shown.map(l => {
    const items = filter === null ? l.items : l.items.filter(i => i.member_id === filter);
    return `
    <div class="card">
      <h3>${l.type === 'grocery' ? '🛒' : '✅'} ${esc(l.name)}
        <span style="margin-left:auto;display:flex;gap:6px">
          ${items.some(i => i.done) ? `<button class="btn ghost small" data-clear="${l.id}">Clear done</button>` : ''}
          <button class="li-del" data-del-list="${l.id}">🗑️</button>
        </span></h3>
      ${items.map(i => {
        const m = i.member_id ? memberById(i.member_id) : null;
        return `
        <div class="list-item ${i.done ? 'done' : ''}">
          <button class="chore-check ${i.done ? 'done' : ''}" data-toggle="${i.id}" data-done="${i.done ? 1 : 0}">${i.done ? '✓' : ''}</button>
          ${i.image_url ? `<img class="task-thumb" src="${i.image_url}" data-view-image="${i.image_url}" loading="lazy">` : ''}
          <span class="li-text" data-edit-task="${i.id}">${esc(i.text) || (i.image_url ? '<span class="li-by">📷 photo note</span>' : '')}${i.notes ? `<div class="li-notes">${esc(i.notes)}</div>` : ''}</span>
          ${dueBadge(i)}
          ${m ? `<span class="assignee-chip" style="color:${m.color}" title="${esc(m.name)}">${esc(m.avatar)}</span>`
              : (i.added_by ? `<span class="li-by">${esc(i.added_by)}</span>` : '')}
          <button class="li-del" data-del-item="${i.id}">✕</button>
        </div>`;
      }).join('') || `<div class="empty">${filter !== null ? 'Nothing assigned here' : 'Empty — add something below'}</div>`}
      <div class="add-item-row">
        <input placeholder="${filter !== null ? `Add task for ${esc(memberById(filter)?.name || '')}…` : 'Add item…'}" data-input="${l.id}" autocomplete="off" autocorrect="off" name="new-item-${l.id}">
        <button class="btn ghost small" data-snap="${l.id}" title="Snap a photo instead of typing">📷</button>
        <button class="btn small" data-add="${l.id}">Add</button>
      </div>
    </div>`;
  }).join('');

  const chips = `
    <div class="member-filter" style="margin-bottom:14px">
      <button class="member-chip ${filter === null ? 'active' : ''}" data-lfilter="">👪 Everyone</button>
      ${state.members.map(m => `
        <button class="member-chip ${filter === m.id ? 'active' : ''}" data-lfilter="${m.id}"
          style="color:${m.color}">${esc(m.avatar)} ${esc(m.name)}</button>`).join('')}
    </div>`;

  $('#main').innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">Lists</div>
        <div class="view-sub">Rolling to-dos — assign tasks, add due dates, keep separate lists per project</div>
      </div>
      <div class="header-actions">
        <button class="btn ghost" id="add-list">+ New List</button>
        <button class="btn" id="add-task">+ New Task</button>
      </div>
    </div>
    ${chips}
    <div class="lists-grid">${cards || '<div class="empty" style="font-size:18px">No to-do lists yet — tap "+ New List".</div>'}</div>`;

  $$('[data-lfilter]').forEach(chip => chip.addEventListener('click', () => {
    const v = chip.dataset.lfilter;
    state.listsFilter = v === '' || Number(v) === state.listsFilter ? null : Number(v);
    renderLists();
  }));
  $('#add-task').addEventListener('click', () => taskForm(null, lists));
  $$('[data-edit-task]').forEach(el => el.addEventListener('click', () => {
    for (const l of lists) {
      const item = l.items.find(i => i.id === Number(el.dataset.editTask));
      if (item) return taskForm(item, lists);
    }
  }));

  const addItem = async (listId) => {
    const input = $(`[data-input="${listId}"]`);
    if (!input.value.trim()) return;
    // Quick-adds inherit the active person filter as the assignee.
    await api.post(`/api/lists/${listId}/items`, { text: input.value, member_id: filter });
    renderLists();
  };
  $$('[data-add]').forEach(b => b.addEventListener('click', () => addItem(b.dataset.add)));
  $$('[data-input]').forEach(inp => inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') addItem(inp.dataset.input);
  }));
  $$('[data-view-image]').forEach(img => img.addEventListener('click', () =>
    imageView(img.dataset.viewImage)));
  // 📷 quick capture: photo becomes the task, no typing required.
  $$('[data-snap]').forEach(b => b.addEventListener('click', () => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = 'image/*';
    picker.setAttribute('capture', 'environment');
    picker.addEventListener('change', async () => {
      if (!picker.files[0]) return;
      try {
        b.textContent = '…';
        const photo = await preparePhoto(picker.files[0]);
        const { url } = await api.post('/api/task-images', photo);
        await api.post(`/api/lists/${b.dataset.snap}/items`, {
          text: $(`[data-input="${b.dataset.snap}"]`).value,
          image_url: url,
          member_id: filter,
        });
        renderLists();
      } catch (e) { alert(e.message); b.textContent = '📷'; }
    });
    picker.click();
  }));
  $$('[data-toggle]').forEach(b => b.addEventListener('click', async () => {
    await api.put(`/api/list-items/${b.dataset.toggle}`, { done: b.dataset.done !== '1' });
    renderLists();
  }));
  $$('[data-del-item]').forEach(b => b.addEventListener('click', async () => {
    await api.del(`/api/list-items/${b.dataset.delItem}`);
    renderLists();
  }));
  $$('[data-clear]').forEach(b => b.addEventListener('click', async () => {
    await api.post(`/api/lists/${b.dataset.clear}/clear-done`);
    renderLists();
  }));
  $$('[data-del-list]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Delete this entire list?')) return;
    await api.del(`/api/lists/${b.dataset.delList}`);
    renderLists();
  }));
  $('#add-list').addEventListener('click', () => {
    openModal(`
      <h2>New List</h2>
      <div class="form-row"><label>Name</label><input id="f-name" placeholder="Costco run"></div>
      <div class="form-row"><label>Type</label>
        <select id="f-type"><option value="todo">To-do list</option><option value="grocery">Shopping list</option></select></div>
      <div class="modal-actions">
        <button class="btn ghost" id="f-cancel">Cancel</button>
        <button class="btn" id="f-save">Create</button>
      </div>`);
    $('#f-cancel').addEventListener('click', closeModal);
    $('#f-save').addEventListener('click', async () => {
      if (!$('#f-name').value.trim()) return;
      await api.post('/api/lists', { name: $('#f-name').value, type: $('#f-type').value });
      closeModal(); renderLists();
    });
  });
}

// Full task form: text, which list, assignee, optional due date.
function taskForm(item, lists) {
  const isEdit = !!item;
  const todoLists = lists.filter(l => l.type === 'todo');
  const options = (item ? lists : todoLists);
  const currentList = item ? item.list_id : (todoLists[0]?.id ?? lists[0]?.id);
  if (currentList === undefined) { alert('Create a list first'); return; }
  openModal(`
    <h2>${isEdit ? 'Edit' : 'New'} Task</h2>
    <div class="form-row"><label>Task</label><input id="f-text" value="${esc(item?.text || '')}" placeholder="Paint the deck" autocomplete="off"></div>
    <div class="form-row"><label>Details (optional)</label>
      <textarea id="f-notes" rows="3" placeholder="Sand first, use the leftover stain from the shed" autocomplete="off">${esc(item?.notes || '')}</textarea></div>
    <div class="form-row"><label>Photo (optional)</label>
      <div id="f-photo-area">
        ${item?.image_url
          ? `<img class="task-thumb-lg" src="${item.image_url}"> <button class="btn ghost small" id="f-photo-remove">Remove</button>`
          : `<button class="btn ghost small" id="f-photo-add">📷 Attach photo</button>`}
      </div>
    </div>
    <div class="form-row"><label>List</label>
      <select id="f-list">${options.map(l =>
        `<option value="${l.id}" ${l.id === currentList ? 'selected' : ''}>${l.type === 'grocery' ? '🛒' : '✅'} ${esc(l.name)}</option>`).join('')}</select></div>
    <div class="form-cols">
      <div class="form-row"><label>Assign to</label>
        <select id="f-member">${memberSelectOptions(item?.member_id ?? state.listsFilter, 'Anyone')}</select></div>
      <div class="form-row"><label>Due (optional)</label><input id="f-due" type="date" value="${item?.due_date || ''}"></div>
    </div>
    <div class="modal-actions">
      ${isEdit ? '<button class="btn danger" id="f-delete">Delete</button>' : ''}
      <span class="spacer"></span>
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);
  $('#f-text').focus();
  $('#f-cancel').addEventListener('click', closeModal);

  let imageUrl = item?.image_url || null;
  const wirePhotoArea = () => {
    $('#f-photo-remove')?.addEventListener('click', () => {
      imageUrl = null;
      $('#f-photo-area').innerHTML = `<button class="btn ghost small" id="f-photo-add">📷 Attach photo</button>`;
      wirePhotoArea();
    });
    $('#f-photo-add')?.addEventListener('click', () => {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = 'image/*';
      picker.addEventListener('change', async () => {
        if (!picker.files[0]) return;
        try {
          $('#f-photo-area').innerHTML = 'Uploading…';
          const photo = await preparePhoto(picker.files[0]);
          const r = await api.post('/api/task-images', photo);
          imageUrl = r.url;
          $('#f-photo-area').innerHTML =
            `<img class="task-thumb-lg" src="${imageUrl}"> <button class="btn ghost small" id="f-photo-remove">Remove</button>`;
          wirePhotoArea();
        } catch (e) {
          alert(e.message);
          $('#f-photo-area').innerHTML = `<button class="btn ghost small" id="f-photo-add">📷 Attach photo</button>`;
          wirePhotoArea();
        }
      });
      picker.click();
    });
  };
  wirePhotoArea();

  if (isEdit) $('#f-delete').addEventListener('click', async () => {
    if (!confirm('Delete this task?')) return;
    await api.del(`/api/list-items/${item.id}`);
    closeModal(); renderLists();
  });
  $('#f-save').addEventListener('click', async () => {
    const body = {
      text: $('#f-text').value,
      notes: $('#f-notes').value,
      image_url: imageUrl,
      member_id: $('#f-member').value ? Number($('#f-member').value) : null,
      due_date: $('#f-due').value || null,
      list_id: Number($('#f-list').value),
    };
    if (!body.text.trim() && !imageUrl) { alert('Enter a task or attach a photo'); return; }
    try {
      if (isEdit) await api.put(`/api/list-items/${item.id}`, body);
      else await api.post(`/api/lists/${body.list_id}/items`, body);
      closeModal(); renderLists();
    } catch (e) { alert(e.message); }
  });
}

// Full-screen-ish viewer for task photos.
function imageView(url) {
  openModal(`
    <img src="${url}" style="width:100%;border-radius:12px">
    <div class="modal-actions"><button class="btn" id="iv-close">Close</button></div>`);
  $('#iv-close').addEventListener('click', closeModal);
}

// ---------- Family ----------

// ---------- Apps (launcher) ----------
// Family-only links to the rest of the home server. The sites behind these
// links sit behind Cloudflare Access, so the first visit on a device asks for
// an emailed code. Add an entry here to add a tile.

const APPS = [
  { icon: '📹', name: 'Cameras', desc: 'Live view and the last 12 hours', url: 'https://cams.hensels.app', parentOnly: true },
  { icon: '🧭', name: 'Adventure Atlas', desc: 'Trips, flights and family events', url: '/atlas/', same: true },
  { icon: '📚', name: 'Books', desc: 'Ebook library', url: 'https://books.hensels.app' },
  { icon: '🎧', name: 'Audiobooks', desc: 'Audiobooks and podcasts', url: 'https://audio.hensels.app' },
  { icon: '🔧', name: 'Home inventory', desc: 'Appliances, serial numbers, manuals', url: null },
];

async function renderApps() {
  const tiles = APPS.filter(a => !a.parentOnly || auth.session?.parent).map(a => a.url
    ? `<a class="card app-tile" href="${esc(a.url)}"${a.same ? '' : ' target="_blank" rel="noopener"'}>
         <div class="app-icon">${a.icon}</div>
         <div class="app-name">${esc(a.name)}</div>
         <div class="li-by">${esc(a.desc)}</div>
       </a>`
    : `<div class="card app-tile soon">
         <div class="app-icon">${a.icon}</div>
         <div class="app-name">${esc(a.name)}</div>
         <div class="li-by">${esc(a.desc)}</div>
         <div class="app-soon">Coming soon</div>
       </div>`).join('');

  $('#main').innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">Apps</div>
        <div class="view-sub">Everything else the family uses</div>
      </div>
    </div>
    <div class="apps-grid">${tiles}${auth.session?.parent ? `
      <div class="card app-tile" id="change-pw" role="button" tabindex="0" style="cursor:pointer">
        <div class="app-icon">🔑</div>
        <div class="app-name">Change password</div>
        <div class="li-by">For your planner login</div>
      </div>` : ''}</div>`;
  $('#change-pw')?.addEventListener('click', () => promptNewPassword());
}

async function renderFamily() {
  let calendars = [];
  try { calendars = await api.get('/api/member-calendars'); } catch { /* not logged in */ }
  const calFor = (mid) => calendars.find(c => c.member_id === mid);

  const familyCal = calFor(null);
  const cards = state.members.map(m => `
    <div class="card member-card" data-member="${m.id}">
      <div class="avatar">${esc(m.avatar)}</div>
      <div class="name">${esc(m.name)}</div>
      <div class="swatch" style="background:${m.color}"></div>
      ${calFor(m.id) ? `<div class="li-by" style="margin-bottom:8px">📆 Google Calendar linked${calFor(m.id).last_error ? ' ⚠️' : ''}</div>` : ''}
      <button class="btn ghost small">Edit</button>
    </div>`).join('');

  $('#main').innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">Family</div>
        <div class="view-sub">Everyone gets a color for calendars and chores</div>
      </div>
      <div class="header-actions">
        <button class="btn ghost" id="photo-mgr">🖼️ Photos</button>
        <button class="btn ghost" id="family-cal">📆 Family Google Calendar${familyCal ? ' ✓' : ''}</button>
      </div>
    </div>
    <div class="family-grid">
      ${cards}
      <button class="card member-card-add" id="add-member">+ Add family member</button>
    </div>`;

  $('#add-member').addEventListener('click', () => memberForm());
  $('#photo-mgr').addEventListener('click', photoManager);
  $('#family-cal').addEventListener('click', () => calendarForm(null, familyCal));
  $$('[data-member]').forEach(card => card.addEventListener('click', () => {
    memberForm(state.members.find(m => m.id === Number(card.dataset.member)), calFor(Number(card.dataset.member)));
  }));
}

const GCAL_HELP = 'In Google Calendar: Settings → your calendar → "Integrate calendar" → copy the <b>Secret address in iCal format</b>. Events sync automatically every 10 minutes.';

async function saveCalendarUrl(memberId, url, previous) {
  const oldUrl = previous?.url || '';
  if (url.trim() === oldUrl.trim()) return;
  await api.put('/api/member-calendars', { member_id: memberId, url: url.trim() });
  api.post('/api/gcal-sync', {}).catch(() => {});
}

// Standalone editor for the whole-family calendar (member_id null).
function calendarForm(memberId, existing) {
  openModal(`
    <h2>📆 Family Google Calendar</h2>
    <div class="form-row"><label>Secret iCal address</label>
      <input id="f-gcal" value="${esc(existing?.url || '')}" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics"></div>
    <div class="view-sub" style="margin-bottom:10px">${GCAL_HELP}</div>
    ${existing?.last_error ? `<div class="empty" style="color:#c85454">Last sync failed: ${esc(existing.last_error)}</div>` : ''}
    <div class="modal-actions">
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);
  $('#f-cancel').addEventListener('click', closeModal);
  $('#f-save').addEventListener('click', async () => {
    try {
      await saveCalendarUrl(memberId, $('#f-gcal').value, existing);
      closeModal(); render();
    } catch (e) { alert(e.message); }
  });
}

function memberForm(m = {}, cal = null) {
  const isEdit = !!m.id;
  openModal(`
    <h2>${isEdit ? 'Edit' : 'Add'} Family Member</h2>
    <div class="form-row"><label>Name</label><input id="f-name" value="${esc(m.name || '')}" placeholder="First name"></div>
    <div class="form-row"><label>Avatar</label>
      <div class="emoji-picker">${AVATARS.map(a =>
        `<button class="emoji-opt ${(m.avatar || '😀') === a ? 'on' : ''}" data-emoji="${a}">${a}</button>`).join('')}</div>
    </div>
    <div class="form-row"><label>Color</label>
      <div class="color-picker">${COLORS.map(c =>
        `<button class="color-opt ${(m.color || COLORS[0]) === c ? 'on' : ''}" data-color="${c}" style="background:${c}"></button>`).join('')}</div>
    </div>
    ${isEdit ? `
    <div class="form-row"><label>📆 Google Calendar (secret iCal address)</label>
      <input id="f-gcal" value="${esc(cal?.url || '')}" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics">
      <div class="li-by" style="margin-top:6px">${GCAL_HELP}</div>
      ${cal?.last_error ? `<div class="li-by" style="color:#c85454;margin-top:4px">Last sync failed: ${esc(cal.last_error)}</div>` : ''}
    </div>` : ''}
    <div class="modal-actions">
      ${isEdit ? '<button class="btn danger" id="f-delete">Remove</button>' : ''}
      <span class="spacer"></span>
      <button class="btn ghost" id="f-cancel">Cancel</button>
      <button class="btn" id="f-save">Save</button>
    </div>`);

  $$('#modal .emoji-opt').forEach(b => b.addEventListener('click', () => {
    $$('#modal .emoji-opt').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
  }));
  $$('#modal .color-opt').forEach(b => b.addEventListener('click', () => {
    $$('#modal .color-opt').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
  }));
  $('#f-cancel').addEventListener('click', closeModal);
  if (isEdit) $('#f-delete').addEventListener('click', async () => {
    if (!confirm(`Remove ${m.name}? Their chores will be deleted; their events stay as family events.`)) return;
    await api.del(`/api/members/${m.id}`);
    closeModal(); render();
  });
  $('#f-save').addEventListener('click', async () => {
    const body = {
      name: $('#f-name').value,
      avatar: $('#modal .emoji-opt.on')?.dataset.emoji || '😀',
      color: $('#modal .color-opt.on')?.dataset.color || COLORS[0],
    };
    if (!body.name.trim()) { alert('Please enter a name'); return; }
    try {
      if (isEdit) {
        await api.put(`/api/members/${m.id}`, body);
        await saveCalendarUrl(m.id, $('#f-gcal')?.value ?? '', cal);
      } else {
        await api.post('/api/members', body);
      }
      closeModal(); render();
    } catch (e) { alert(e.message); }
  });
}

// ---------- photos & screensaver ----------

async function photoManager() {
  let photos = [];
  try { photos = await api.get('/api/photos'); } catch { /* ignore */ }
  openModal(`
    <h2>🖼️ Screensaver Photos</h2>
    <p class="view-sub" style="margin-bottom:12px">The tablet shows these full-screen after ${SCREENSAVER_IDLE_MIN} minutes idle. Tap anywhere to wake it.</p>
    <div class="photo-grid">
      ${photos.map(p => `<div class="photo-thumb"><img src="${p.url}" loading="lazy">
        <button class="li-del" data-del-photo="${esc(p.name)}">✕</button></div>`).join('')
      || '<div class="empty">No photos yet</div>'}
    </div>
    <div class="modal-actions">
      <input type="file" id="f-photo" accept="image/*" multiple style="display:none">
      <button class="btn ghost" id="m-close">Close</button>
      <button class="btn" id="m-upload">+ Upload Photos</button>
    </div>`);
  $('#m-close').addEventListener('click', closeModal);
  $('#m-upload').addEventListener('click', () => $('#f-photo').click());
  $('#f-photo').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    try {
      for (let i = 0; i < files.length; i++) {
        $('#m-upload').textContent = `Uploading ${i + 1}/${files.length}…`;
        const photo = await preparePhoto(files[i]);
        await api.post('/api/photos', photo);
      }
      photoCache = null;
      photoManager();
    } catch (err) { alert(err.message); $('#m-upload').textContent = '+ Upload Photos'; }
  });
  $$('#modal [data-del-photo]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Remove this photo?')) return;
    await api.del(`/api/photos/${encodeURIComponent(b.dataset.delPhoto)}`);
    photoCache = null;
    photoManager();
  }));
}

// Downscale on the client so multi-photo uploads from phones stay fast and
// under the API's size limit; falls back to the raw file if decoding fails.
async function preparePhoto(file) {
  const raw = () => new Promise((resolve, reject) => {
    const rd = new FileReader();
    rd.onload = () => resolve({ name: file.name, data: rd.result.split(',')[1], content_type: file.type });
    rd.onerror = reject;
    rd.readAsDataURL(file);
  });
  try {
    const bmp = await createImageBitmap(file);
    const MAX = 1600;
    const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return {
      name: file.name.replace(/\.[^.]+$/, '') + '.jpg',
      data: dataUrl.split(',')[1],
      content_type: 'image/jpeg',
    };
  } catch { return raw(); }
}

const SCREENSAVER_IDLE_MIN = 3;
const SLIDE_SECONDS = 9;
let photoCache = null;
let idleSince = Date.now();
let ssOrder = [];
let ssIndex = 0;
let ssCycleTimer = null;

['click', 'touchstart', 'keydown'].forEach(evt =>
  document.addEventListener(evt, () => {
    idleSince = Date.now();
    if (!$('#screensaver').classList.contains('hidden')) hideScreensaver();
  }, { capture: true, passive: true }));

async function maybeScreensaver() {
  if (Date.now() - idleSince < SCREENSAVER_IDLE_MIN * 60 * 1000) return;
  if (!$('#screensaver').classList.contains('hidden')) return;
  if (!$('#modal-backdrop').classList.contains('hidden')) return;
  if (photoCache === null) {
    try { photoCache = await api.get('/api/photos'); } catch { photoCache = []; }
  }
  if (!photoCache.length) return;

  // Shuffled slideshow with two stacked layers crossfading between slides.
  ssOrder = photoCache.map((_, i) => i).sort(() => Math.random() - 0.5);
  ssIndex = -1;
  $('#screensaver').innerHTML = `
    <img class="ss-img" id="ss-a"><img class="ss-img" id="ss-b">
    <div class="ss-clock" id="ss-clock"></div>`;
  $('#screensaver').classList.remove('hidden');
  advanceSlide();
  ssCycleTimer = setInterval(advanceSlide, SLIDE_SECONDS * 1000);
}

let ssFront = 'a';

function advanceSlide() {
  ssIndex = (ssIndex + 1) % ssOrder.length;
  if (ssIndex === 0 && ssOrder.length > 2) ssOrder.sort(() => Math.random() - 0.5);
  const url = photoCache[ssOrder[ssIndex]].url;

  const back = $(ssFront === 'a' ? '#ss-b' : '#ss-a');
  const front = $(ssFront === 'a' ? '#ss-a' : '#ss-b');
  const img = new Image();
  img.onload = () => {
    back.src = url;
    back.classList.add('showing');   // fades in over the old slide
    front.classList.remove('showing');
    ssFront = ssFront === 'a' ? 'b' : 'a';
  };
  img.src = url;

  const now = new Date();
  let h = now.getHours();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  $('#ss-clock').textContent = `${h}:${String(now.getMinutes()).padStart(2, '0')} ${ap}`;
}

function hideScreensaver() {
  $('#screensaver').classList.add('hidden');
  clearInterval(ssCycleTimer);
  render().catch(() => {});
}

setInterval(maybeScreensaver, 20000);

// ---------- wake lock ----------
// Ask the OS to keep the screen on while the planner is in the foreground
// (belt-and-suspenders alongside Fire OS's "Stay awake" developer setting).

let wakeLock = null;
async function keepAwake() {
  if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { /* not granted — the OS setting still covers the tablet */ }
}
document.addEventListener('visibilitychange', keepAwake);
keepAwake();

// ---------- family library single sign-on ----------

// books. and audio. send people here to log in, then expect them back.
function libraryNextUrl() {
  try {
    const u = new URL(new URLSearchParams(location.search).get('next') || '');
    const ok = u.protocol === 'https:' && ['books.hensels.app', 'audio.hensels.app', 'cams.hensels.app'].includes(u.hostname);
    return ok ? u : null;
  } catch { return null; }
}

// An Audiobookshelf sign-in in progress: /oidc/authorize?... (same-site path only).
function oidcNextPath() {
  const n = new URLSearchParams(location.search).get('next') || '';
  return /^\/oidc\/authorize\?/.test(n) ? n : null;
}

// Makes sure this browser has the library cookie. Returns true if it does.
async function startLibrarySession() {
  const send = () => fetch('/api/auth/sso', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (auth.session?.access_token || '') },
  });
  try {
    let res = await send();
    if (res.status === 401 && await auth.refresh()) res = await send();   // refresh also sets the cookie
    return res.ok && (await res.json()).cookie === true;
  } catch { return false; }
}

// ---------- boot ----------

(async () => {
  const resetToken = recoveryTokenFromUrl();
  if (resetToken) {
    // Opened from a password-reset email: set the new password first, then log in with it.
    const changed = await promptNewPassword(resetToken);
    if (changed) {
      auth.clear();
      await promptLogin({ required: true, notice: 'Password updated. Log in with your new password.' });
    }
  }
  if (!auth.session) await promptLogin({ required: true });
  // Keep the library cookie fresh, and send people back to the app they came from.
  const libraryOk = await startLibrarySession();
  const oidcNext = oidcNextPath();
  if (oidcNext && libraryOk) { location.replace(oidcNext); return; }
  const next = libraryNextUrl();
  if (next && libraryOk) {
    next.searchParams.set('_sso', '1');   // lets the gate tell "just logged in" from "never logged in"
    location.replace(next.href);
    return;
  }
  await render();
})().catch(err => {
  $('#main').innerHTML = `<div class="empty">Could not reach the server: ${esc(err.message)}</div>`;
});
