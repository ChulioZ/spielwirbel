/* Spielwirbel – connecting an AI app to the account (#1898): the consent screen
   an app's sign-in lands on (`/connect/<request>`), and the „Verbundene Apps"
   section of Konto. Part of the frontend; all files share one global script
   scope (load order: see index.html).

   The decision goes out as an ordinary Bearer-authenticated call, never as a
   form post, and the server answers with the address to open next: back through
   the authorization endpoint to the app (lib/routes/connected-apps.js).

   What the app calls itself is text a stranger chose. It is shown beside the
   address the answer goes to, which the stranger cannot choose freely, and a
   program on this very machine gets a line of its own, since for that one the
   address says nothing about who is asking. */

'use strict';

const connectPath = (uid) => '/connect/' + encodeURIComponent(uid);
const isConnectRoute = (p) => /^\/connect\/[^/]+\/*$/.test(p);

// Leaving the SPA for the address the server names. Its own function so a spec
// can watch it: jsdom has no navigation.
function leaveTo(url) { window.location.assign(url); }

async function showConnect(uid) {
  // Whether this call still owns the screen when the answer lands (showJoinLink's
  // reason): a stale answer must not paint an approval over another screen.
  const view = () => showConnect(uid);
  currentView = view;
  syncUrl(connectPath(uid));
  applyTabTitle();
  setContext('');
  app.innerHTML = '';

  if (!accountsActive()) return renderConnectMessage('connect.deadTitle', 'connect.deadBody');
  if (!isLoggedIn()) return renderConnectSignIn(uid);

  app.appendChild(h(`<div class="page-head"><p class="muted">${esc(t('connect.loading'))}</p></div>`));
  let request;
  try {
    request = await accountApi('GET', '/connected-apps/requests/' + encodeURIComponent(uid));
  } catch (e) {
    if (currentView === view) renderConnectRefused(e.message);
    return;
  }
  if (currentView === view) renderConnectConsent(uid, request);
}

// Both ways in park the request, so signing in here comes straight back to it.
function renderConnectSignIn(uid) {
  app.innerHTML = '';
  const root = h(`<div class="connect">
      <div class="page-head">
        <h1>${esc(t('connect.signInTitle'))}</h1>
        <p class="muted">${esc(t('connect.signInBody'))}</p>
      </div>
      <div class="toolbar connect__actions">
        <button type="button" class="btn btn--primary" id="connectLogin"><i class="ti ti-user" aria-hidden="true"></i> ${esc(t('join.signIn'))}</button>
        <button type="button" class="btn" id="connectRegister"><i class="ti ti-user-plus" aria-hidden="true"></i> ${esc(t('join.register'))}</button>
      </div>
      <p class="muted connect__note">${esc(t('connect.registerNote'))}</p>
    </div>`);
  const park = (to) => () => { pendingPath = connectPath(uid); routeTo(to); };
  root.querySelector('#connectLogin').addEventListener('click', park('/login'));
  root.querySelector('#connectRegister').addEventListener('click', park('/register'));
  app.appendChild(root);
}

const isThisMachine = (host) => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);

function renderConnectConsent(uid, request) {
  app.innerHTML = '';
  const name = request.clientName || t('connect.unnamed');
  const root = h(`<div class="connect">
      <div class="page-head">
        <h1>${esc(t('connect.title', { app: name }))}</h1>
        <p class="muted">${esc(t('connect.as', { name: request.username || '—' }))}</p>
      </div>
      <ul class="connect__scopes">
        <li class="connect__scope">
          <i class="ti ti-check" aria-hidden="true"></i>
          <span><strong>${esc(t('connect.read'))}</strong><span class="muted connect__hint">${esc(t('connect.readHint'))}</span></span>
        </li>
        <li>
          <label class="connect__scope">
            <input type="checkbox" id="connectWrite"${request.writeAsked ? ' checked' : ''}>
            <span><strong>${esc(t('connect.write'))}</strong><span class="muted connect__hint">${esc(t('connect.writeHint'))}</span></span>
          </label>
        </li>
      </ul>
      <p class="connect__note">${esc(isThisMachine(request.redirectHost)
    ? t('connect.local', { host: request.redirectHost }) : t('connect.host', { host: request.redirectHost }))}</p>
      <p class="muted connect__note">${esc(t('connect.privacy'))}</p>
      <div class="toolbar connect__actions">
        <button type="button" class="btn btn--primary" id="connectAllow"><i class="ti ti-check" aria-hidden="true"></i> ${esc(t('connect.allow'))}</button>
        <button type="button" class="btn" id="connectDeny">${esc(t('connect.deny'))}</button>
      </div>
    </div>`);
  const buttons = [root.querySelector('#connectAllow'), root.querySelector('#connectDeny')];
  const decide = (approve) => async () => {
    buttons.forEach((b) => { b.disabled = true; });
    try {
      const answer = await accountApi('POST', '/connected-apps/requests/' + encodeURIComponent(uid), {
        approve, write: approve && root.querySelector('#connectWrite').checked,
      });
      leaveTo(answer.redirectTo);
    } catch (e) {
      renderConnectRefused(e.message);
    }
  };
  buttons[0].addEventListener('click', decide(true));
  buttons[1].addEventListener('click', decide(false));
  app.appendChild(root);
}

function renderConnectRefused(code) {
  const map = {
    request_expired: ['connect.deadTitle', 'connect.deadBody'],
    demo_forbidden: ['join.demoTitle', 'connect.demoBody'],
    account_disabled: ['join.disabledTitle', 'connect.disabledBody'],
  };
  const [title, body] = map[code] || ['join.failedTitle', 'join.failedBody'];
  renderConnectMessage(title, body);
}

function renderConnectMessage(titleKey, bodyKey) {
  app.innerHTML = '';
  const root = h(`<div class="connect">
      <div class="page-head">
        <h1>${esc(t(titleKey))}</h1>
        <p class="muted">${esc(t(bodyKey))}</p>
      </div>
      <div class="toolbar connect__actions">
        <button type="button" class="btn" id="connectHome">${esc(t('join.home'))}</button>
      </div>
    </div>`);
  root.querySelector('#connectHome').addEventListener('click', () => routeTo('/'));
  app.appendChild(root);
}

/* The Konto section: every app with access, what it may do, and one button that
   ends it. Fetched here rather than ridden along on /me, for the passkey list's
   reason — no other screen needs it. */
function buildConnectedAppsSection() {
  const wrap = h(`<div class="konto-notify">
      <p class="muted konto-notify__intro">${esc(t('konto.apps.intro'))}</p>
      <div class="ds-list konto-passkeys konto-apps"></div>
      <p class="konto-error" role="alert"></p>
    </div>`);
  const list = wrap.querySelector('.konto-apps');
  const err = wrap.querySelector('.konto-error');
  const failed = (ex) => { if (ex.message !== 'auth') setKontoError(err, t('auth.error.network')); };

  const render = (apps) => {
    list.innerHTML = '';
    if (!apps.length) list.appendChild(h(`<p class="muted">${esc(t('konto.apps.empty'))}</p>`));
    apps.forEach((a) => list.appendChild(renderConnectedApp(a, async () => {
      err.textContent = '';
      try {
        await accountApi('DELETE', '/connected-apps/' + encodeURIComponent(a.id));
        render(apps.filter((x) => x !== a));
        toast(t('konto.apps.removed'));
      } catch (ex) { failed(ex); }
    })));
  };

  accountApi('GET', '/connected-apps').then(render).catch(failed);
  return wrap;
}

function renderConnectedApp(a, revoke) {
  const name = a.clientName || t('connect.unnamed');
  const meta = [
    t(a.scopes.includes('write') ? 'konto.apps.write' : 'konto.apps.read'),
    t('konto.apps.added', { date: fmtDate(a.createdAt) }),
    a.lastUsedAt ? t('konto.apps.lastUsed', { date: fmtDate(a.lastUsedAt) }) : t('konto.apps.neverUsed'),
  ].join(' · ');
  const row = h(`<div class="ds-row ds-row--static">
      <div class="ds-row__main">
        <span class="konto-passkey__name">${esc(name)}</span>
        <span class="konto-passkey__meta muted">${esc(meta)}</span>
      </div>
      <div class="ds-row__meta">
        <button class="link-btn konto-passkey__del" type="button">${esc(t('konto.apps.remove'))}</button>
      </div>
    </div>`);
  row.querySelector('button').addEventListener('click', async () => {
    if (await confirmDialog({
      body: t('konto.apps.removeConfirm', { app: name }), confirmLabel: t('konto.apps.remove'), icon: 'ti-unlink',
    })) revoke();
  });
  return row;
}
