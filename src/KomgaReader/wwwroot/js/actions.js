// Azioni comuni su libri e serie (menu contestuali, segna come letto, lettura rapida).
import { tr, setLanguage } from './i18n.js';
import { api } from './api.js';
import { call } from './host.js';
import { prefs, savePrefs } from './state.js';
import { komfEnabled, openIdentifyDialog, autoIdentifySeries, resetSeriesMetadata } from './komf.js';
import {
  openMenu, toast, toastError, confirmDialog, downloadBook, downloadSeries, seriesTitle, bookTitle, objCache,
} from './ui.js';

export const go = (hash) => { location.hash = hash; };
export const refreshView = () => window.dispatchEvent(new CustomEvent('kr:refresh'));

/**
 * Lettura anonima per tutti i libri: l'avanzamento non viene inviato a Komga (niente pagina salvata, niente
 * «letto» a fine libro), quindi non cambia nemmeno sull'interfaccia web e sugli altri dispositivi.
 */
export function setAnonymous(on) {
  prefs.anonymous = !!on;
  savePrefs();
  window.dispatchEvent(new CustomEvent('kr:anon-changed'));
  toast({
    iconName: 'incognito',
    title: on ? tr('Lettura anonima attiva') : tr('Lettura anonima disattivata'),
    sub: on ? tr('L\'avanzamento non viene salvato su Komga e i libri non vengono segnati come letti.') : tr('L\'avanzamento torna a sincronizzarsi con Komga.'),
    timeout: 6000,
  });
}

/** Cambia la lingua dell'interfaccia ('auto' segue quella del sistema); l'app e la pagina di accesso si ridisegnano. */
export function changeLanguage(pref) {
  prefs.lang = pref;
  setLanguage(pref);
  savePrefs();
  window.dispatchEvent(new CustomEvent('kr:lang-changed'));
}

export function readBook(id, { page, rl, incognito } = {}) {
  const q = new URLSearchParams();
  if (page) q.set('page', page);
  if (rl) q.set('rl', rl);
  if (incognito) q.set('incognito', '1');
  const s = q.toString();
  go(`#/read/${id}${s ? `?${s}` : ''}`);
}

/** Sceglie il libro da cui riprendere una serie: in corso, poi il primo non letto, altrimenti il primo. */
export function pickBookToRead(books) {
  return books.find((b) => b.readProgress && !b.readProgress.completed)
    || books.find((b) => !b.readProgress?.completed)
    || books[0];
}

export async function readSeries(seriesId) {
  try {
    const page = await api.seriesBooks(seriesId, { unpaged: true, sort: 'metadata.numberSort,asc' });
    const target = pickBookToRead(page.content || []);
    if (!target) {
      toast({ title: tr('Questa serie non contiene libri') });
      return;
    }
    readBook(target.id);
  } catch (err) {
    toastError(err);
  }
}

export async function markBook(b, read) {
  try {
    if (read) await api.markBookRead(b.id);
    else await api.markBookUnread(b.id);
    toast({ type: 'ok', title: read ? tr('Segnato come letto') : tr('Segnato come non letto'), sub: bookTitle(b) });
    refreshView();
  } catch (err) {
    toastError(err);
  }
}

export async function markSeries(s, read) {
  const ok = await confirmDialog({
    title: read ? tr('Segnare tutta la serie come letta?') : tr('Segnare tutta la serie come non letta?'),
    message: read
      ? tr('Tutti i libri di “{0}” verranno segnati come letti.', [seriesTitle(s)])
      : tr('L\'avanzamento di lettura di tutti i libri di “{0}” verrà azzerato.', [seriesTitle(s)]),
    confirmLabel: read ? tr('Segna come letta') : tr('Azzera avanzamento'),
    danger: !read,
  });
  if (!ok) return;
  try {
    if (read) await api.markSeriesRead(s.id);
    else await api.markSeriesUnread(s.id);
    toast({ type: 'ok', title: read ? tr('Serie segnata come letta') : tr('Avanzamento azzerato'), sub: seriesTitle(s) });
    refreshView();
  } catch (err) {
    toastError(err);
  }
}

export function openBookMenu(anchor, b, { rl } = {}) {
  const rp = b.readProgress;
  const inProgress = rp && !rp.completed;
  openMenu(anchor, [
    { title: bookTitle(b) },
    { icon: 'play', label: inProgress ? tr('Continua (pagina {0})', [rp.page]) : tr('Leggi'), onClick: () => readBook(b.id, { rl }) },
    ...(rp ? [{ icon: 'refresh', label: tr('Leggi dall\'inizio'), onClick: () => readBook(b.id, { page: 1, rl }) }] : []),
    ...(prefs.anonymous ? [] : [{ icon: 'incognito', label: tr('Leggi in modo anonimo'), onClick: () => readBook(b.id, { rl, incognito: true }) }]),
    '-',
    rp?.completed
      ? { icon: 'eyeOff', label: tr('Segna come non letto'), onClick: () => markBook(b, false) }
      : { icon: 'check', label: tr('Segna come letto'), onClick: () => markBook(b, true) },
    ...(rp && !rp.completed ? [{ icon: 'eyeOff', label: tr('Azzera avanzamento'), onClick: () => markBook(b, false) }] : []),
    '-',
    { icon: 'info', label: tr('Dettagli libro'), onClick: () => go(`#/book/${b.id}`) },
    { icon: 'library', label: tr('Vai alla serie'), onClick: () => go(`#/series/${b.seriesId}`) },
    { icon: 'download', label: tr('Scarica file'), onClick: () => downloadBook(b) },
  ]);
}

export function openSeriesMenu(anchor, s) {
  const allRead = s.booksCount > 0 && s.booksReadCount >= s.booksCount;
  const anyRead = (s.booksReadCount || 0) + (s.booksInProgressCount || 0) > 0;
  openMenu(anchor, [
    { title: seriesTitle(s) },
    { icon: 'play', label: anyRead && !allRead ? tr('Continua a leggere') : tr('Leggi'), onClick: () => readSeries(s.id) },
    { icon: 'info', label: tr('Apri la serie'), onClick: () => go(`#/series/${s.id}`) },
    '-',
    ...(!allRead ? [{ icon: 'check', label: tr('Segna serie come letta'), onClick: () => markSeries(s, true) }] : []),
    ...(anyRead ? [{ icon: 'eyeOff', label: tr('Segna serie come non letta'), onClick: () => markSeries(s, false) }] : []),
    '-',
    { icon: 'download', label: tr('Scarica serie (.zip)'), onClick: () => downloadSeries(s) },
    ...(komfEnabled() ? [
      '-',
      { title: tr('Metadati · Komf') },
      { icon: 'search', label: tr('Identifica…'), onClick: () => openIdentifyDialog(s) },
      { icon: 'wand', label: tr('Identificazione automatica'), onClick: () => autoIdentifySeries(s) },
      { icon: 'undo', label: tr('Reimposta metadati…'), danger: true, onClick: () => resetSeriesMetadata(s) },
    ] : []),
  ]);
}

// Gestione centralizzata dei pulsanti con data-action
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const { action, id, rl } = el.dataset;
  const handlers = {
    'read-book': () => readBook(id, { rl }),
    'read-series': () => readSeries(id),
    'book-menu': () => { const b = objCache.get(id); if (b) openBookMenu(el, b, { rl }); },
    'series-menu': () => { const s = objCache.get(id); if (s) openSeriesMenu(el, s); },
    refresh: () => refreshView(),
    'open-server': () => call('openServer'),
  };
  if (!handlers[action]) return;
  e.preventDefault();
  e.stopPropagation();
  handlers[action]();
});

// Tasto destro sulle card: stesso menu del pulsante "altre azioni"
document.addEventListener('contextmenu', (e) => {
  const card = e.target.closest('.card, .list-row');
  const btn = card?.querySelector('[data-action="book-menu"], [data-action="series-menu"]');
  e.preventDefault();
  if (!btn) return;
  const b = objCache.get(btn.dataset.id);
  if (!b) return;
  const at = { x: e.clientX, y: e.clientY };
  if (btn.dataset.action === 'book-menu') openBookMenu(at, b, { rl: btn.dataset.rl });
  else openSeriesMenu(at, b);
});
