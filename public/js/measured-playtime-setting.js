/* Spielwirbel – the round's „Spieldauer aus euren Sessions" setting (#1876).

   A per-round toggle, off by default. With it on, every game the round has
   timed at least DURATION_MEDIAN_MIN_SESSIONS times takes its measured median
   as its playing time everywhere — the filter, the draw, the hub chips, both
   voting screens, the Regal and the export (gamePlaytime in draw-pool.js,
   through roundPlaytimeIndex in session-duration.js). It replaced #1874's
   per-game „Übernehmen": a group that trusts its own measurements trusts them
   for the whole shelf.

   Its own file rather than more of views-round-settings.js, which sits at its
   700-line budget (.claude/rules/token-friendly-source-files.md). The shape is
   draw-boost-setting.js's, on purpose.

   Part of the frontend's shared global scope; every sibling name is read at
   call time (.claude/rules/frontend-script-load-order.md). */

'use strict';

function renderMeasuredPlaytimeSection(round) {
  const frag = document.createDocumentFragment();
  frag.appendChild(h(`<h2 class="rs-section__h" id="measuredPlaytimeHeading">${esc(t('measuredPlaytime.title'))}</h2>`));
  const row = h(`<label class="ds-row konto-notify__row measured-playtime__row">
      <div class="ds-row__main"><span>${esc(t('measuredPlaytime.label'))}</span>
        <span class="field__hint muted">${esc(t('measuredPlaytime.note'))}</span></div>
      <div class="ds-row__meta"><input type="checkbox" class="provider-row__box" /></div>
    </label>`);
  const box = row.querySelector('input');
  box.checked = round.measuredPlaytime === true;
  box.addEventListener('change', async () => {
    const on = box.checked;
    box.disabled = true;
    try {
      await api('PATCH', `/api/rounds/${round.id}/measured-playtime`, { on });
      // Keep the held round and its SWR entry in step, so the next render does
      // not paint the old state from cache (the draw boost's reason).
      if (on) round.measuredPlaytime = true;
      else delete round.measuredPlaytime;
      swrStore.set('round:' + round.id, round);
      toast(t(on ? 'measuredPlaytime.toast.on' : 'measuredPlaytime.toast.off'));
    } catch (e) {
      box.checked = !on;
      toast(e.message, { tone: 'error' });
    } finally {
      box.disabled = false;
    }
  });
  const list = h('<div class="ds-list" aria-labelledby="measuredPlaytimeHeading"></div>');
  list.appendChild(row);
  frag.appendChild(list);
  return frag;
}
