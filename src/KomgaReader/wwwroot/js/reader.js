// Lettore di fumetti: pagina singola, doppia pagina, webtoon; LTR/RTL; zoom; miniature;
// sincronizzazione dell'avanzamento con Komga.
import { tr, labels } from './i18n.js';
import { api, img } from './api.js';
import { call } from './host.js';
import { prefs, savePrefs } from './state.js';
import { esc, icon, toast, seriesTitle, bookTitle, bookNumber, plural, downloadBook } from './ui.js';
import { EpubReader } from './epub.js';

const MODES = ['single', 'double', 'webtoon'];
const FITS = ['screen', 'width', 'height', 'original'];
const MODE_LABEL = labels({ single: 'Pagina singola', double: 'Doppia pagina', webtoon: 'Webtoon · scorrimento continuo' });
const MODE_ICON = { single: 'file', double: 'columns', webtoon: 'scroll' };
const FIT_LABEL = labels({ screen: 'Adatta allo schermo', width: 'Adatta alla larghezza', height: 'Adatta all\'altezza', original: 'Dimensione originale' });
const SERIES_KEYS = ['mode', 'dir', 'fit', 'coverAlone', 'webtoonWidth', 'webtoonGap'];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---- Effetto «libro» per il cambio pagina: le pagine si sfogliano in 3D attorno alla rilegatura.
const pageBox = (im, box) => {
  const r = im.getBoundingClientRect();
  return { src: im.currentSrc || im.src, x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
};
const unionOf = (list) => {
  const x = Math.min(...list.map((p) => p.x));
  const y = Math.min(...list.map((p) => p.y));
  return { x, y, w: Math.max(...list.map((p) => p.x + p.w)) - x, h: Math.max(...list.map((p) => p.y + p.h)) - y };
};
const flipImg = (p) => {
  const im = document.createElement('img');
  im.className = 'r-fp';
  im.alt = '';
  im.draggable = false;
  im.src = p.src;
  im.style.cssText = `left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px`;
  return im;
};
// Un foglio con due facce: davanti la pagina che si volta, dietro quella che compare (o la stessa, in controluce).
function flipLeaf(r, hinge, frontPages, backPages, mirrorBack) {
  const leaf = document.createElement('div');
  leaf.className = 'r-leaf';
  leaf.dataset.hinge = hinge;
  leaf.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;transform-origin:${hinge} center`;
  const face = (pages, cls, mirror) => {
    const f = document.createElement('div');
    f.className = `r-face ${cls}`;
    const inner = document.createElement('div');
    inner.className = mirror ? 'r-mir' : 'r-flat';
    for (const p of pages) inner.appendChild(flipImg({ ...p, x: p.x - r.x, y: p.y - r.y }));
    const shade = document.createElement('i');
    shade.className = 'r-shade';
    f.append(inner, shade);
    return f;
  };
  const front = face(frontPages, 'front', false);
  const back = face(backPages, 'back', mirrorBack);
  leaf.append(front, back);
  return { leaf, frontShade: front.lastChild, backShade: back.lastChild };
}
// Ombra proiettata dal foglio sulla pagina sotto: parte dalla rilegatura e svanisce verso il bordo.
function flipCast(r, towards) {
  const el = document.createElement('i');
  el.className = 'r-cast';
  el.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;background:linear-gradient(${towards}, rgba(0,0,0,.6), rgba(0,0,0,0) 62%)`;
  return el;
}

export class Reader {
  constructor(root, opts) {
    this.root = root;
    this.opts = opts;
    this.bookId = opts.bookId;
    this.readlistId = opts.readlistId;
    this.incognito = !!opts.incognito;
    this.zoom = 1;
    this.dims = new Map();
    this.decoded = new Map();
    this.loadToken = 0;
    this.showToken = 0;
    this.group = [1];
    this.page = 1;
    this.count = 0;
    this.fullscreen = false;
    this.enteredFullscreen = false;
    this.closed = false;
    this.listeners = [];
  }

  // ==================================================================== Ciclo di vita
  async open() {
    this.renderShell();
    this.bindEvents();
    this.pokeUi(3000);
    call('getState').then((s) => this.onFullscreen(!!s?.fullscreen)).catch(() => {});
    await this.loadBook(this.bookId, this.opts.startPage);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    // Prima si staccano gli eventi, così un nuovo lettore aperto nel frattempo non riceve tasti doppi.
    this.listeners.forEach(([t, ev, fn, o]) => t.removeEventListener(ev, fn, o));
    this.listeners = [];
    this.io?.disconnect();
    this.resizeObs?.disconnect();
    clearTimeout(this.hideTimer);
    const el = this.el;
    await this.flush().catch(() => {});
    clearTimeout(this.saveTimer);
    this.epub?.destroy();
    if (this.enteredFullscreen && this.fullscreen) call('setFullscreen', { value: false });
    // Rimuove solo il proprio elemento: un nuovo lettore potrebbe essere già stato creato nello stesso contenitore.
    el?.remove();
  }

  requestExit() { this.opts.onExit(); }

  on(target, ev, fn, opts) {
    target.addEventListener(ev, fn, opts);
    this.listeners.push([target, ev, fn, opts]);
  }

  // ==================================================================== Caricamento libro
  async loadBook(id, startPage = null) {
    await this.flush().catch(() => {});
    const token = ++this.loadToken;
    this.bookId = id;
    this.hideOverlay();
    this.setLoading(true);
    this.epub?.destroy();
    this.epub = null;
    this.el.classList.remove('is-epub');
    try {
      const book = await api.book(id);
      if (token !== this.loadToken) return;
      const isTextEpub = book.media?.mediaProfile === 'EPUB' && !book.media?.epubDivinaCompatible;
      const [pages, series] = await Promise.all([
        isTextEpub || book.media?.status !== 'READY' ? [] : api.bookPages(id),
        api.seriesOne(book.seriesId).catch(() => null),
      ]);
      if (token !== this.loadToken || this.closed) return;

      this.book = book;
      this.series = series;
      this.neighbors = null;
      this.dims.clear();
      this.decoded.clear();
      this.zoom = 1;
      this.dirty = false;
      this.savedPage = book.readProgress?.page ?? 0;
      this.completed = !!book.readProgress?.completed;
      this.updateTitles();
      call('setTitle', { title: `${seriesTitle(series) || book.seriesTitle} — ${bookTitle(book)}` });
      this.fetchNeighbors();

      if (book.media?.status !== 'READY') {
        this.setLoading(false);
        this.showMessage('alert', tr('Libro non leggibile'), book.media?.status === 'UNSUPPORTED'
          ? tr('Komga non supporta il formato di questo file.')
          : book.media?.status === 'ERROR' ? tr('Komga non è riuscito ad analizzare il file. {0}', [book.media?.comment || ''])
            : tr('Il libro non è ancora stato analizzato dal server. Riprova tra poco.'));
        return;
      }

      if (isTextEpub) {
        this.setLoading(false);
        this.el.classList.add('is-epub');
        this.epub = new EpubReader(this, book);
        await this.epub.open();
        return;
      }

      this.pages = [...pages].sort((a, b) => a.number - b.number);
      this.count = this.pages.length;
      if (!this.count) throw new Error(tr('Il libro non contiene pagine.'));
      for (const p of this.pages) if (p.width && p.height) this.dims.set(p.number, { w: p.width, h: p.height });

      this.settings = this.computeSettings();
      const rp = book.readProgress;
      let start = startPage ?? (rp && !rp.completed ? rp.page : 1);
      start = clamp(start, 1, this.count);

      this.applySettingsToDom();
      this.renderPanel();
      this.renderThumbs();
      this.el.querySelector('.r-total').textContent = this.count;
      const slider = this.el.querySelector('.r-slider');
      slider.max = this.count;
      this.buildStage(start);
      if (this.incognito) this.hint(tr('Lettura anonima: l\'avanzamento non verrà salvato su Komga'));
    } catch (err) {
      if (token !== this.loadToken) return;
      this.setLoading(false);
      this.showMessage('alert', tr('Impossibile aprire il libro'), err.message || String(err));
    }
  }

  computeSettings() {
    const s = { ...prefs.reader };
    const per = prefs.perSeries[this.book.seriesId];
    if (per) {
      Object.assign(s, per);
    } else if (s.respectSeriesDirection) {
      switch (this.series?.metadata?.readingDirection) {
        case 'RIGHT_TO_LEFT': s.dir = 'rtl'; if (s.mode === 'webtoon') s.mode = 'single'; break;
        case 'LEFT_TO_RIGHT': s.dir = 'ltr'; break;
        case 'WEBTOON': s.mode = 'webtoon'; s.webtoonGap = false; break;
        case 'VERTICAL': s.mode = 'webtoon'; s.webtoonGap = true; break;
        default: break;
      }
    }
    return s;
  }

  persistSeriesSettings() {
    const per = {};
    for (const k of SERIES_KEYS) per[k] = this.settings[k];
    prefs.perSeries[this.book.seriesId] = per;
    savePrefs();
  }

  // ==================================================================== Struttura
  renderShell() {
    this.root.innerHTML = `
    <div class="reader" tabindex="-1">
      <div class="r-stage"></div>
      <div class="r-loading"><div class="spinner"></div></div>
      <header class="r-top r-ui">
        <button class="r-btn" data-r="exit" title="${tr('Chiudi (Esc)')}">${icon('back')}</button>
        <div class="r-titles"><b class="r-series"></b><span class="r-book"></span></div>
        <div class="r-grow"></div>
        <span class="r-chip r-incog" ${this.incognito ? '' : 'hidden'} title="${tr('Lettura anonima: l\'avanzamento non viene salvato su Komga')}">${icon('incognito')}<span class="r-chip-text">${tr('Anonima')}</span></span>
        <button class="r-btn" data-r="prevBook" title="${tr('Libro precedente ( [ )')}" disabled>${icon('skipPrev')}</button>
        <button class="r-btn" data-r="nextBook" title="${tr('Libro successivo ( ] )')}" disabled>${icon('skipNext')}</button>
        <span class="r-sep"></span>
        <button class="r-btn r-comic" data-r="cycleMode" title="${tr('Modalità di lettura (D)')}"><span class="r-mode-ico">${icon('file')}</span></button>
        <button class="r-btn r-comic" data-r="thumbs" title="${tr('Miniature (T)')}">${icon('grid')}</button>
        <button class="r-btn" data-r="settings" title="${tr('Impostazioni di lettura')}">${icon('settings')}</button>
        <button class="r-btn" data-r="help" title="${tr('Scorciatoie (?)')}">${icon('keyboard')}</button>
        <button class="r-btn" data-r="fullscreen" title="${tr('Schermo intero (F)')}"><span class="r-fs-ico">${icon('maximize')}</span></button>
      </header>
      <footer class="r-bottom r-ui">
        <div class="r-thumbs" hidden></div>
        <div class="r-bar">
          <button class="r-btn sm" data-r="left" title="${tr('Pagina a sinistra')}">${icon('left')}</button>
          <span class="r-pagelabel">1</span>
          <input type="range" class="r-slider" min="1" max="1" value="1" step="1">
          <span class="r-total">1</span>
          <button class="r-btn sm" data-r="right" title="${tr('Pagina a destra')}">${icon('right')}</button>
        </div>
      </footer>
      <aside class="r-panel" hidden></aside>
      <div class="r-hint"></div>
      <div class="r-overlay" hidden></div>
    </div>`;
    this.el = this.root.querySelector('.reader');
    this.stage = this.el.querySelector('.r-stage');
    this.el.focus();
  }

  updateTitles() {
    const b = this.book;
    this.el.querySelector('.r-series').textContent = seriesTitle(this.series) || b.seriesTitle || '';
    const num = bookNumber(b);
    this.el.querySelector('.r-book').textContent = `${num && !b.oneshot ? `#${num} · ` : ''}${bookTitle(b)}`;
  }

  applySettingsToDom() {
    const s = this.settings;
    this.el.dataset.mode = s.mode;
    this.el.dataset.dir = s.dir;
    this.el.dataset.fit = s.fit;
    this.el.dataset.bg = s.bg;
    this.el.classList.toggle('anim', s.pageEffect !== 'none' && prefs.animations);
    this.el.dataset.turn = s.pageEffect;
    this.el.querySelector('.r-mode-ico').innerHTML = icon(MODE_ICON[s.mode]);
    const slider = this.el.querySelector('.r-slider');
    slider.style.direction = s.dir === 'rtl' && s.mode !== 'webtoon' ? 'rtl' : 'ltr';
    const thumbs = this.el.querySelector('.r-thumbs');
    thumbs.style.direction = slider.style.direction;
  }

  // ==================================================================== Stage
  buildStage(start) {
    this.io?.disconnect();
    this.io = null;
    this.stage.scrollTop = 0;
    this.stage.scrollLeft = 0;
    if (this.settings.mode === 'webtoon') this.buildWebtoon(start);
    else this.buildPaged(start);
  }

  buildPaged(start) {
    this.stage.innerHTML = '<div class="r-spread"></div>';
    this.spreadEl = this.stage.firstElementChild;
    if (this.settings.mode === 'double') this.buildSpreads();
    this.show(this.groupFor(start)[0], { initial: true });
  }

  buildSpreads() {
    const wide = (p) => { const d = this.dims.get(p); return d && d.w > d.h * 1.05; };
    const out = [];
    let i = 1;
    if (this.settings.coverAlone && this.count > 0) { out.push([1]); i = 2; }
    while (i <= this.count) {
      if (wide(i) || i === this.count || wide(i + 1)) { out.push([i]); i += 1; }
      else { out.push([i, i + 1]); i += 2; }
    }
    this.spreads = out;
    this.spreadOf = new Map();
    out.forEach((g, k) => g.forEach((p) => this.spreadOf.set(p, k)));
  }

  groupFor(n) {
    n = clamp(n, 1, this.count);
    if (this.settings.mode !== 'double') return [n];
    return this.spreads[this.spreadOf.get(n)];
  }

  pageUrl(n) { return img.page(this.book.id, this.pages[n - 1]); }

  decode(n) {
    if (this.decoded.has(n)) return this.decoded.get(n);
    const im = new Image();
    im.decoding = 'async';
    im.src = this.pageUrl(n);
    const p = im.decode().then(() => {
      this.dims.set(n, { w: im.naturalWidth, h: im.naturalHeight });
      return { ok: true, im };
    }).catch(() => {
      this.decoded.delete(n);
      return { ok: false };
    });
    this.decoded.set(n, p);
    // Limita la memoria: tieni solo le pagine vicine.
    if (this.decoded.size > 40) {
      for (const k of this.decoded.keys()) {
        if (Math.abs(k - n) > 12) this.decoded.delete(k);
        if (this.decoded.size <= 30) break;
      }
    }
    return p;
  }

  async show(n, { dir = 0, initial = false, retried = false } = {}) {
    const group = this.groupFor(n);
    const token = ++this.showToken;
    this.endTurn();
    this.group = group;
    this.page = group[0];
    if (!initial) this.dirty = true;
    this.updatePageUi();
    this.hideOverlay();
    const loadingTimer = setTimeout(() => this.setLoading(true), 160);
    const results = await Promise.all(group.map((p) => this.decode(p)));
    clearTimeout(loadingTimer);
    if (token !== this.showToken || this.closed) return;
    this.setLoading(false);

    // In doppia pagina, se si scopre che una pagina è larga ricalcola le coppie.
    if (this.settings.mode === 'double' && !retried && group.length === 2 && group.some((p) => { const d = this.dims.get(p); return d && d.w > d.h * 1.05; })) {
      this.buildSpreads();
      this.show(n, { dir, initial, retried: true });
      return;
    }

    const before = dir && !initial ? this.snapshotPages() : null;
    this.spreadEl.innerHTML = group.map((p, i) => (results[i].ok
      ? `<img class="r-page" src="${this.pageUrl(p)}" alt="${tr('Pagina {0}', [p])}" draggable="false">`
      : `<div class="r-page-error">${icon('alert')}<b>${tr('Pagina {0} non disponibile', [p])}</b><button class="btn sm" data-retry="${p}">${tr('Riprova')}</button></div>`)).join('');
    this.spreadEl.querySelectorAll('[data-retry]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      this.decoded.delete(+b.dataset.retry);
      this.show(this.page);
    }));
    this.layout();

    // Posizione di scorrimento: dall'alto, o dal lato corretto per i manga.
    this.stage.scrollTop = 0;
    this.stage.scrollLeft = this.settings.dir === 'rtl' ? this.stage.scrollWidth : 0;

    if (dir && this.el.classList.contains('anim')) {
      this.spreadEl.classList.remove('turn-next', 'turn-prev');
      if (this.settings.pageEffect === 'book') {
        this.playBookTurn(before, dir);
      } else {
        void this.spreadEl.offsetWidth;
        this.spreadEl.classList.add(dir > 0 ? 'turn-next' : 'turn-prev');
      }
    }
    this.preload();
    this.scheduleSave();
    if (group[group.length - 1] >= this.count - 2) this.fetchNeighbors();
  }

  preload() {
    const ahead = this.settings.preload || 4;
    const last = this.group[this.group.length - 1];
    for (let i = 1; i <= ahead; i++) if (last + i <= this.count) this.decode(last + i);
    if (this.group[0] > 1) this.decode(this.group[0] - 1);
    if (this.settings.mode === 'double' && this.group[0] > 2) this.decode(this.group[0] - 2);
  }

  layout() {
    if (!this.book || this.epub) return;
    this.endTurn();
    if (this.settings.mode === 'webtoon') {
      this.el.style.setProperty('--wtw', `${this.settings.webtoonWidth * this.zoom}`);
      return;
    }
    const imgs = [...this.spreadEl.querySelectorAll('.r-page')];
    if (!imgs.length) return;
    const W = this.stage.clientWidth;
    const H = this.stage.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const dims = this.group.map((p) => this.dims.get(p) || { w: 1000, h: 1500 });
    const ratios = dims.map((d) => d.w / d.h);
    const sum = ratios.reduce((a, b) => a + b, 0);
    if (this.settings.fit === 'original') {
      imgs.forEach((im, i) => {
        im.style.width = `${(dims[i].w / dpr) * this.zoom}px`;
        im.style.height = `${(dims[i].h / dpr) * this.zoom}px`;
      });
      return;
    }
    let h;
    if (this.settings.fit === 'width') h = W / sum;
    else if (this.settings.fit === 'height') h = H;
    else h = Math.min(H, W / sum);
    h *= this.zoom;
    imgs.forEach((im, i) => {
      im.style.height = `${Math.floor(h)}px`;
      im.style.width = `${Math.floor(h * ratios[i])}px`;
    });
  }

  // ==================================================================== Effetto libro
  stageScrolls() {
    const s = this.stage;
    return s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1;
  }

  /** Posizione delle pagine visibili, da fotografare prima che vengano sostituite. */
  snapshotPages() {
    if (this.settings.pageEffect !== 'book' || !this.el.classList.contains('anim') || this.isWebtoon) return null;
    if (Math.abs(this.zoom - 1) > 0.001 || this.stageScrolls() || !this.spreadEl) return null;
    if (this.spreadEl.querySelector('.r-page-error')) return null;
    const box = this.el.getBoundingClientRect();
    const pages = [...this.spreadEl.querySelectorAll('.r-page')].map((im) => pageBox(im, box));
    if (!pages.length || pages.some((p) => p.w < 8 || p.h < 8)) return null;
    return pages.sort((a, b) => a.x - b.x);
  }

  /**
   * Sfoglia come un libro. Con due pagine affiancate (doppia pagina) il foglio è la pagina dal lato
   * da cui si volta: davanti ha quella che lascia, dietro quella che arriva. Negli altri casi
   * (pagina singola, copertina, tavola doppia) si volta l'intera pagina attorno alla rilegatura.
   */
  playBookTurn(old, dir) {
    if (!old || this.stageScrolls() || !this.spreadEl) return;
    const imgs = [...this.spreadEl.querySelectorAll('.r-page')];
    if (!imgs.length || this.spreadEl.querySelector('.r-page-error')) return;
    const box = this.el.getBoundingClientRect();
    const neu = imgs.map((im) => pageBox(im, box)).sort((a, b) => a.x - b.x);
    const rtl = this.settings.dir === 'rtl';
    const fwd = dir > 0;
    const root = document.createElement('div');
    root.className = 'r-flip';
    root.style.perspective = `${Math.round(Math.max(box.width * 2.8, 2200))}px`;
    const stills = (list) => list.forEach((p) => root.appendChild(flipImg(p)));
    const anims = [];
    const duration = 640;
    const easing = 'cubic-bezier(.45, .05, .3, 1)';
    const fade = (el, keyframes) => anims.push(el.animate(keyframes, { duration, easing, fill: 'both' }));
    const angle = (hinge) => (hinge === 'left' ? -180 : 180);
    let leafParts;
    let a0 = 0;
    let a1 = 180;       // modulo dell'angolo, da 0 (piatto) a 180 (voltato)
    let hinge;

    if (old.length === 2 && neu.length === 2) {
      // Libro vero: la pagina sul lato da cui si volta diventa il foglio.
      const lf = fwd !== rtl ? 1 : 0;
      const other = 1 - lf;
      hinge = lf === 1 ? 'left' : 'right';
      const lp = old[lf];
      stills([old[other], neu[lf]]);
      const castUnder = flipCast(neu[lf], hinge === 'left' ? 'to right' : 'to left');
      const castOther = flipCast(old[other], hinge === 'left' ? 'to left' : 'to right');
      root.append(castUnder, castOther);
      fade(castUnder, [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }]);
      fade(castOther, [{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }]);
      leafParts = flipLeaf(lp, hinge, [lp], [{ ...neu[other], x: lp.x, y: lp.y, w: lp.w, h: lp.h }], false);
    } else {
      hinge = rtl ? 'right' : 'left';
      const leafPages = fwd ? old : neu;
      const under = fwd ? neu : old;
      if (!fwd) { a0 = 180; a1 = 0; }
      stills(under);
      const cast = flipCast(unionOf(under), hinge === 'left' ? 'to right' : 'to left');
      root.append(cast);
      fade(cast, fwd
        ? [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }]
        : [{ opacity: 0 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }]);
      leafParts = flipLeaf(unionOf(leafPages), hinge, leafPages, leafPages, true);
    }

    const { leaf, frontShade, backShade } = leafParts;
    root.appendChild(leaf);
    const rot = (m) => ({ transform: `rotateY(${m === 0 ? 0 : angle(hinge) * (m / 180)}deg)` });
    anims.push(leaf.animate([rot(a0), rot(a1)], { duration, easing, fill: 'both' }));
    const shadeFront = (m) => ({ opacity: 0.85 * (m / 180) });
    const shadeBack = (m) => ({ opacity: 0.85 * (1 - m / 180) });
    fade(frontShade, [shadeFront(a0), shadeFront(a1)]);
    fade(backShade, [shadeBack(a0), shadeBack(a1)]);

    this.spreadEl.style.visibility = 'hidden';
    this.el.appendChild(root);
    this.turnEl = root;
    this.turnAnims = anims;
    Promise.all(anims.map((a) => a.finished)).then(() => { if (this.turnEl === root) this.endTurn(); }).catch(() => {});
  }

  /** Chiude subito l'animazione in corso e mostra la pagina vera. */
  endTurn() {
    if (!this.turnEl) return;
    this.turnAnims?.forEach((a) => { try { a.cancel(); } catch { /* già finita */ } });
    this.turnEl.remove();
    this.turnEl = null;
    this.turnAnims = null;
    if (this.spreadEl) this.spreadEl.style.visibility = '';
  }

  // ==================================================================== Webtoon
  buildWebtoon(start) {
    this.setLoading(false);
    const id = this.book.id;
    const gap = this.settings.webtoonGap ? ' gap' : '';
    this.el.style.setProperty('--wtw', `${this.settings.webtoonWidth * this.zoom}`);
    this.stage.innerHTML = `<div class="r-strip${gap}">${this.pages.map((p) => {
      const d = this.dims.get(p.number);
      const style = d ? `style="aspect-ratio:${d.w} / ${d.h}"` : '';
      return `<div class="r-wt${d ? '' : ' pending'}" data-n="${p.number}" ${style}><img data-src="${img.page(id, p)}" alt="" draggable="false"></div>`;
    }).join('')}<div class="r-wt-end"></div></div>`;
    this.wtEls = [...this.stage.querySelectorAll('.r-wt')];
    this.wtEls.forEach((w) => {
      const im = w.firstElementChild;
      im.addEventListener('load', () => {
        w.classList.remove('pending');
        w.style.aspectRatio = `${im.naturalWidth} / ${im.naturalHeight}`;
        this.dims.set(+w.dataset.n, { w: im.naturalWidth, h: im.naturalHeight });
      });
      im.addEventListener('error', () => w.classList.add('failed'));
    });
    const margin = `${Math.max(1, this.settings.preload) * 60}% 0px`;
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const im = e.target.firstElementChild;
        if (!im.src) im.src = im.dataset.src;
        this.io.unobserve(e.target);
      }
    }, { root: this.stage, rootMargin: margin });
    this.wtEls.forEach((w) => this.io.observe(w));
    this.renderWebtoonEnd();
    requestAnimationFrame(() => {
      this.goToWebtoon(start, true);
      this.page = start;
      this.group = [start];
      this.updatePageUi();
    });
  }

  renderWebtoonEnd() {
    const end = this.stage.querySelector('.r-wt-end');
    if (!end) return;
    const n = this.neighbors?.next;
    end.innerHTML = `
      <div class="eyebrow">${tr('Fine di {0}', [esc(bookTitle(this.book))])}</div>
      ${n ? `<button class="btn primary lg" data-wt-next>${icon('skipNext')}${tr('Continua con')} ${esc(n.metadata?.number && !n.oneshot ? `#${n.metadata.number} · ` : '')}${esc(bookTitle(n))}</button>`
        : `<p>${this.neighbors ? tr('Hai raggiunto la fine della serie.') : ''}</p>`}
      <button class="btn" data-wt-exit>${icon('back')}${tr('Torna indietro')}</button>`;
    end.querySelector('[data-wt-next]')?.addEventListener('click', () => this.openNeighbor('next'));
    end.querySelector('[data-wt-exit]').addEventListener('click', () => this.requestExit());
  }

  goToWebtoon(n, instant = false) {
    const el = this.wtEls?.[clamp(n, 1, this.count) - 1];
    if (!el) return;
    this.stage.scrollTo({ top: el.offsetTop, behavior: instant ? 'auto' : 'smooth' });
  }

  onWebtoonScroll() {
    if (!this.wtEls?.length) return;
    const st = this.stage;
    let current;
    if (st.scrollTop + st.clientHeight >= st.scrollHeight - st.querySelector('.r-wt-end').offsetHeight - 4) {
      current = this.count;
    } else {
      const y = st.scrollTop + st.clientHeight * 0.3;
      let lo = 0;
      let hi = this.wtEls.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (this.wtEls[mid].offsetTop <= y) lo = mid; else hi = mid - 1;
      }
      current = lo + 1;
    }
    if (current !== this.page) {
      this.page = current;
      this.group = [current];
      this.dirty = true;
      this.updatePageUi();
      this.scheduleSave();
      if (current >= this.count - 2) this.fetchNeighbors();
    }
  }

  // ==================================================================== Navigazione
  get isWebtoon() { return this.settings?.mode === 'webtoon'; }

  goTo(n) {
    if (this.epub) { this.epub.goChapter(n - 1); return; }
    if (!this.count) return;
    n = clamp(n, 1, this.count);
    if (this.isWebtoon) { this.goToWebtoon(n); return; }
    const dir = n > this.page ? 1 : n < this.page ? -1 : 0;
    this.show(this.groupFor(n)[0], { dir });
  }

  next() {
    if (this.epub) { this.epub.next(); return; }
    if (this.overlayKind === 'end') { this.openNeighbor('next'); return; }
    if (this.overlayKind) { this.hideOverlay(); return; }
    if (this.isWebtoon) { this.scrollByScreen(0.9); return; }
    const last = this.group[this.group.length - 1];
    if (last >= this.count) { this.showBoundary('end'); return; }
    this.show(last + 1, { dir: 1 });
  }

  prev() {
    if (this.epub) { this.epub.prev(); return; }
    if (this.overlayKind) { this.hideOverlay(); return; }
    if (this.isWebtoon) { this.scrollByScreen(-0.9); return; }
    const first = this.group[0];
    if (first <= 1) { this.showBoundary('start'); return; }
    this.show(this.groupFor(first - 1)[0], { dir: -1 });
  }

  left() { if (this.settings?.dir === 'rtl' && !this.isWebtoon) this.next(); else this.prev(); }
  right() { if (this.settings?.dir === 'rtl' && !this.isWebtoon) this.prev(); else this.next(); }

  scrollByScreen(f) {
    this.stage.scrollBy({ top: this.stage.clientHeight * f, behavior: 'smooth' });
  }

  canScroll(delta) {
    const s = this.stage;
    if (s.scrollHeight <= s.clientHeight + 2) return false;
    return delta > 0 ? s.scrollTop + s.clientHeight < s.scrollHeight - 2 : s.scrollTop > 1;
  }

  // ==================================================================== Libri vicini
  async fetchNeighbors() {
    if (this.neighbors || this.neighborsLoading || !this.book) return this.neighbors;
    this.neighborsLoading = true;
    const id = this.book.id;
    const rl = this.readlistId;
    try {
      const [next, prev] = await Promise.all([
        (rl ? api.readlistNext(rl, id) : api.bookNext(id)).catch(() => null),
        (rl ? api.readlistPrevious(rl, id) : api.bookPrevious(id)).catch(() => null),
      ]);
      if (this.book?.id !== id) return null;
      this.neighbors = { next, prev };
      this.el.querySelector('[data-r="nextBook"]').disabled = !next;
      this.el.querySelector('[data-r="prevBook"]').disabled = !prev;
      if (next) this.el.querySelector('[data-r="nextBook"]').title = tr('Libro successivo: {0} ( ] )', [bookTitle(next)]);
      if (prev) this.el.querySelector('[data-r="prevBook"]').title = tr('Libro precedente: {0} ( [ )', [bookTitle(prev)]);
      if (this.isWebtoon) this.renderWebtoonEnd();
      if (this.overlayKind) this.showBoundary(this.overlayKind);
      return this.neighbors;
    } finally {
      this.neighborsLoading = false;
    }
  }

  async openNeighbor(which) {
    const n = (await this.fetchNeighbors())?.[which];
    if (!n) {
      this.hint(which === 'next' ? tr('Non ci sono altri libri') : tr('Questo è il primo libro'));
      return;
    }
    await this.flush().catch(() => {});
    this.opts.onBookChange(n.id, this.readlistId);
    await this.loadBook(n.id, null);
  }

  // ==================================================================== Fine / inizio libro
  showBoundary(kind) {
    this.overlayKind = kind;
    const n = this.neighbors?.[kind === 'end' ? 'next' : 'prev'];
    const ov = this.el.querySelector('.r-overlay');
    if (kind === 'end') {
      this.dirty = true;
      this.saveProgress();
    }
    const card = (b) => `
      <div class="r-next" data-open="${kind === 'end' ? 'next' : 'prev'}">
        <img src="${img.book(b)}" alt="">
        <div><small>${kind === 'end' ? tr('Prossimo') : tr('Precedente')}</small><b>${esc(bookTitle(b))}</b><span>${esc(b.seriesTitle || '')}${b.metadata?.number && !b.oneshot ? ` · #${esc(b.metadata.number)}` : ''} · ${plural(b.media?.pagesCount || 0, 'pagina', 'pagine')}</span></div>
        ${icon('right')}
      </div>`;
    ov.innerHTML = `
      <div class="r-end-card">
        ${kind === 'end'
          ? `<div class="r-end-ico">${icon('check')}</div><h3>${tr('Hai finito {0}', [esc(bookTitle(this.book))])}</h3><p>${n ? tr('Pronto per il prossimo?') : (this.neighbors ? (this.readlistId ? tr('Hai completato la lista di lettura!') : tr('Hai raggiunto la fine della serie!')) : tr('Cerco il libro successivo…'))}</p>`
          : `<div class="r-end-ico muted">${icon('book')}</div><h3>${tr('Sei alla prima pagina')}</h3><p>${n ? tr('Vuoi aprire il libro precedente?') : ''}</p>`}
        ${n ? card(n) : ''}
        <div class="r-end-actions">
          ${n ? `<button class="btn primary lg" data-open="${kind === 'end' ? 'next' : 'prev'}">${icon(kind === 'end' ? 'skipNext' : 'skipPrev')}${kind === 'end' ? tr('Leggi il prossimo') : tr('Apri il precedente')}</button>` : ''}
          <button class="btn lg" data-ov="stay">${tr('Resta qui')}</button>
          <button class="btn lg ghost" data-ov="exit">${icon('back')}${tr('Esci@@lettore')}</button>
        </div>
        ${kind === 'end' && n ? `<small class="r-end-tip">${tr('Premi di nuovo {0} o Invio per continuare', [this.settings?.dir === 'rtl' && !this.isWebtoon ? '←' : '→'])}</small>` : ''}
      </div>`;
    ov.hidden = false;
    ov.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); this.openNeighbor(b.dataset.open); }));
    ov.querySelector('[data-ov="stay"]').addEventListener('click', (e) => { e.stopPropagation(); this.hideOverlay(); });
    ov.querySelector('[data-ov="exit"]').addEventListener('click', (e) => { e.stopPropagation(); this.requestExit(); });
    ov.onclick = (e) => { if (e.target === ov) this.hideOverlay(); };
  }

  showMessage(iconName, title, text) {
    this.overlayKind = 'message';
    const ov = this.el.querySelector('.r-overlay');
    ov.innerHTML = `
      <div class="r-end-card">
        <div class="r-end-ico muted">${icon(iconName)}</div>
        <h3>${esc(title)}</h3><p>${esc(text)}</p>
        <div class="r-end-actions">
          ${this.book ? `<button class="btn" data-m="dl">${icon('download')}${tr('Scarica il file')}</button>` : ''}
          <button class="btn primary" data-m="exit">${icon('back')}${tr('Torna indietro')}</button>
        </div>
      </div>`;
    ov.hidden = false;
    ov.querySelector('[data-m="exit"]').addEventListener('click', () => this.requestExit());
    ov.querySelector('[data-m="dl"]')?.addEventListener('click', () => downloadBook(this.book));
    ov.onclick = null;
  }

  hideOverlay() {
    if (this.overlayKind === 'message') return;
    this.overlayKind = null;
    const ov = this.el?.querySelector('.r-overlay');
    if (ov) { ov.hidden = true; ov.innerHTML = ''; }
  }

  // ==================================================================== Avanzamento
  progressPage() {
    if (this.isWebtoon) return this.page;
    return this.group[this.group.length - 1];
  }

  scheduleSave() {
    if (this.incognito || !this.dirty || this.epub) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveProgress(), 900);
  }

  async saveProgress() {
    clearTimeout(this.saveTimer);
    if (this.incognito || !this.book || !this.dirty || !this.count || this.epub) return;
    const page = clamp(this.progressPage(), 1, this.count);
    const done = page >= this.count;
    if (page === this.savedPage && (!done || this.completed)) return;
    const id = this.book.id;
    try {
      await api.setProgress(id, page);
      if (this.book?.id === id) {
        this.savedPage = page;
        if (done) this.completed = true;
      }
    } catch (err) {
      if (!this.saveWarned) {
        this.saveWarned = true;
        toast({ type: 'error', title: tr('Avanzamento non salvato'), sub: err.message });
      }
    }
  }

  flush() {
    if (this.epub) return this.epub.flush();
    return this.saveProgress();
  }

  // ==================================================================== Interfaccia
  updatePageUi() {
    const label = this.group.length > 1 ? `${this.group[0]}–${this.group[this.group.length - 1]}` : `${this.page}`;
    this.el.querySelector('.r-pagelabel').textContent = label;
    const slider = this.el.querySelector('.r-slider');
    slider.value = this.page;
    const pct = this.count > 1 ? ((this.progressPage() - 1) / (this.count - 1)) * 100 : 100;
    slider.style.setProperty('--pct', `${pct}%`);
    const thumbs = this.el.querySelector('.r-thumbs');
    if (!thumbs.hidden) {
      thumbs.querySelectorAll('.r-thumb.on').forEach((t) => t.classList.remove('on'));
      this.group.forEach((p) => thumbs.querySelector(`[data-p="${p}"]`)?.classList.add('on'));
      thumbs.querySelector(`[data-p="${this.page}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  }

  renderThumbs() {
    const thumbs = this.el.querySelector('.r-thumbs');
    thumbs.innerHTML = this.pages.map((p) => `<button class="r-thumb" data-p="${p.number}"><img loading="lazy" src="${img.pageThumb(this.book.id, p.number)}" alt=""><span>${p.number}</span></button>`).join('');
  }

  toggleThumbs(force) {
    const thumbs = this.el.querySelector('.r-thumbs');
    thumbs.hidden = force !== undefined ? !force : !thumbs.hidden;
    this.el.querySelector('[data-r="thumbs"]').classList.toggle('on', !thumbs.hidden);
    if (!thumbs.hidden) {
      this.pokeUi();
      this.updatePageUi();
      const cur = thumbs.querySelector(`[data-p="${this.page}"]`);
      cur?.scrollIntoView({ inline: 'center', block: 'nearest' });
    }
  }

  setLoading(on) { this.el?.querySelector('.r-loading')?.classList.toggle('on', on); }

  hint(text) {
    const h = this.el.querySelector('.r-hint');
    h.textContent = text;
    h.classList.add('show');
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => h.classList.remove('show'), 1400);
  }

  showUi() {
    this.el.classList.remove('ui-hidden', 'cursor-hidden');
  }

  hideUi() {
    const panelOpen = !this.el.querySelector('.r-panel').hidden || !this.el.querySelector('.r-thumbs').hidden;
    if (panelOpen || this.hoveringUi) return;
    this.el.classList.add('ui-hidden', 'cursor-hidden');
  }

  pokeUi(ms = 2600) {
    this.showUi();
    clearTimeout(this.hideTimer);
    if (this.settings?.autoHideUi ?? prefs.reader.autoHideUi) this.hideTimer = setTimeout(() => this.hideUi(), ms);
  }

  toggleUi() {
    if (this.el.classList.contains('ui-hidden')) this.pokeUi(4000);
    else {
      clearTimeout(this.hideTimer);
      this.el.querySelector('.r-panel').hidden = true;
      this.el.querySelector('.r-top [data-r="settings"]').classList.remove('on');
      this.toggleThumbs(false);
      this.el.classList.add('ui-hidden');
    }
  }

  onFullscreen(v) {
    this.fullscreen = v;
    const ico = this.el?.querySelector('.r-fs-ico');
    if (ico) ico.innerHTML = icon(v ? 'minimize' : 'maximize');
  }

  toggleFullscreen() {
    const want = !this.fullscreen;
    if (want) this.enteredFullscreen = true;
    call('setFullscreen', { value: want });
  }

  // ==================================================================== Impostazioni
  setSetting(key, value, { silent = false } = {}) {
    const s = this.settings;
    if (s[key] === value) return;
    const keepPage = this.page;
    s[key] = value;
    if (key === 'bg' || key === 'pageEffect' || key === 'clickZones' || key === 'autoHideUi') {
      prefs.reader[key] = value;
      savePrefs();
    } else {
      this.persistSeriesSettings();
    }
    this.applySettingsToDom();
    if (key === 'mode' || key === 'webtoonGap' || (key === 'coverAlone' && s.mode === 'double')) {
      this.zoom = 1;
      this.buildStage(keepPage);
    } else if (key === 'dir' && !this.isWebtoon) {
      this.show(this.page);
    } else {
      this.layout();
    }
    if (!silent) {
      const labels = { mode: MODE_LABEL[value], fit: FIT_LABEL[value], dir: value === 'rtl' ? tr('Destra → sinistra (manga)') : tr('Sinistra → destra') };
      if (labels[key]) this.hint(labels[key]);
    }
    this.renderPanel();
  }

  setZoom(z) {
    this.zoom = clamp(Math.round(z * 100) / 100, 0.3, 5);
    this.layout();
    this.hint(tr('Zoom {0}%', [Math.round(this.zoom * 100)]));
  }

  renderPanel() {
    const panel = this.el.querySelector('.r-panel');
    if (this.epub) { this.epub.renderPanel(panel); return; }
    const s = this.settings;
    const seg = (key, opts) => `<div class="segmented" data-key="${key}">${opts.map(([v, l, ic]) => `<button data-v="${v}" class="${String(s[key]) === String(v) ? 'on' : ''}">${ic ? icon(ic) : ''}${l}</button>`).join('')}</div>`;
    const tog = (key, label) => `<label class="r-row"><span>${label}</span><span class="toggle"><input type="checkbox" data-tog="${key}" ${s[key] ? 'checked' : ''}><span></span></span></label>`;
    panel.innerHTML = `
      <div class="r-panel-head"><b>${tr('Impostazioni di lettura')}</b><button class="r-btn sm" data-r="settings">${icon('close')}</button></div>
      <h4>${tr('Modalità')}</h4>${seg('mode', [['single', tr('Singola'), 'file'], ['double', tr('Doppia'), 'columns'], ['webtoon', 'Webtoon', 'scroll']])}
      ${s.mode !== 'webtoon' ? `<h4>${tr('Direzione')}</h4>${seg('dir', [['ltr', tr('Sinistra → destra')], ['rtl', tr('Destra → sinistra')]])}
      <h4>${tr('Adattamento')}</h4>${seg('fit', [['screen', tr('Schermo')], ['width', tr('Larghezza')], ['height', tr('Altezza')], ['original', '1:1']])}` : `
      <h4>${tr('Larghezza')} <span class="r-val">${s.webtoonWidth}%</span></h4><input type="range" class="range" style="width:100%" min="30" max="100" step="5" value="${s.webtoonWidth}" data-range="webtoonWidth">
      ${tog('webtoonGap', tr('Spazio tra le pagine'))}`}
      ${s.mode === 'double' ? tog('coverAlone', tr('Copertina da sola')) : ''}
      <h4>${tr('Sfondo')}</h4>${seg('bg', [['black', tr('Nero')], ['gray', tr('Grigio')], ['white', tr('Bianco')], ['theme', tr('Tema')]])}
      ${s.mode !== 'webtoon' ? `<h4>${tr('Effetto cambio pagina')}</h4>${seg('pageEffect', [['none', tr('Nessuno')], ['slide', tr('Scorrimento')], ['book', tr('Libro')]])}` : ''}
      <h4>${tr('Zoom')} <span class="r-val">${Math.round(this.zoom * 100)}%</span></h4>
      <div class="r-zoom"><button class="btn sm" data-z="-1">${icon('zoomOut')}</button><button class="btn sm" data-z="0">${tr('Reimposta')}</button><button class="btn sm" data-z="1">${icon('zoomIn')}</button></div>
      <h4>${tr('Altro')}</h4>
      ${tog('clickZones', tr('Clic sui lati per sfogliare'))}
      ${tog('autoHideUi', tr('Nascondi i controlli automaticamente'))}
      <label class="r-row"><span>${tr('Lettura anonima')}</span><span class="toggle"><input type="checkbox" data-incog ${this.incognito ? 'checked' : ''}><span></span></span></label>
      <div class="r-panel-foot">
        <button class="btn sm" data-default>${icon('check')}${tr('Usa come predefinite')}</button>
        ${prefs.perSeries[this.book?.seriesId] ? `<button class="btn sm ghost" data-reset>${icon('refresh')}${tr('Ripristina')}</button>` : ''}
      </div>
      <small class="r-note">${tr('Modalità, direzione e adattamento vengono ricordati per questa serie.')}</small>`;
    panel.querySelectorAll('[data-key]').forEach((g) => g.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (b) this.setSetting(g.dataset.key, b.dataset.v);
    }));
    panel.querySelectorAll('[data-tog]').forEach((t) => t.addEventListener('change', () => this.setSetting(t.dataset.tog, t.checked, { silent: true })));
    panel.querySelectorAll('[data-range]').forEach((t) => {
      t.addEventListener('input', () => {
        this.settings[t.dataset.range] = +t.value;
        t.previousElementSibling.querySelector('.r-val').textContent = `${t.value}%`;
        this.layout();
      });
      t.addEventListener('change', () => this.persistSeriesSettings());
    });
    panel.querySelectorAll('[data-z]').forEach((b) => b.addEventListener('click', () => {
      const z = +b.dataset.z;
      this.setZoom(z === 0 ? 1 : this.zoom * (z > 0 ? 1.15 : 1 / 1.15));
      this.renderPanel();
    }));
    panel.querySelector('[data-incog]').addEventListener('change', (e) => {
      this.incognito = e.target.checked;
      this.el.querySelector('.r-incog').hidden = !this.incognito;
      if (!this.incognito) { this.dirty = true; this.scheduleSave(); }
      this.hint(this.incognito ? tr('Lettura anonima: l\'avanzamento non verrà salvato') : tr('L\'avanzamento verrà salvato su Komga{0}', [prefs.anonymous ? ' ' + tr('(solo in questa lettura)') : '']));
    });
    panel.querySelector('[data-default]').addEventListener('click', () => {
      for (const k of SERIES_KEYS) prefs.reader[k] = this.settings[k];
      savePrefs();
      this.hint(tr('Impostazioni salvate come predefinite'));
    });
    panel.querySelector('[data-reset]')?.addEventListener('click', () => {
      delete prefs.perSeries[this.book.seriesId];
      savePrefs();
      const keep = this.page;
      this.settings = this.computeSettings();
      this.applySettingsToDom();
      this.buildStage(keep);
      this.renderPanel();
      this.hint(tr('Impostazioni della serie ripristinate'));
    });
  }

  showHelp() {
    this.overlayKind = 'help';
    const ov = this.el.querySelector('.r-overlay');
    const k = (keys, what) => `<div class="keys">${keys.map((x) => `<span class="kbd">${x}</span>`).join('')}</div><div>${what}</div>`;
    ov.innerHTML = `
      <div class="r-end-card" style="text-align:left;width:min(560px,92%)">
        <h3 style="margin-bottom:16px">${tr('Scorciatoie da tastiera')}</h3>
        <div class="shortcuts">
          ${k(['→', '←'], tr('Pagina successiva / precedente'))}
          ${k([tr('Spazio'), `${tr('Maiusc')}+${tr('Spazio')}`], tr('Avanti / indietro (scorre se la pagina è lunga)'))}
          ${k([tr('PagGiù'), 'PagSu'], tr('Pagina successiva / precedente'))}
          ${k(['↑', '↓'], tr('Scorri la pagina'))}
          ${k(['Home', tr('Fine')], tr('Prima / ultima pagina'))}
          ${k(['[', ']'], tr('Libro precedente / successivo'))}
          ${k(['D'], tr('Cambia modalità'))}
          ${k(['R'], tr('Inverti direzione'))}
          ${k(['W'], tr('Cambia adattamento'))}
          ${k(['+', '−', '0'], tr('Zoom (anche Ctrl + rotellina)'))}
          ${k(['T'], tr('Miniature'))}
          ${k(['M'], tr('Mostra / nascondi controlli'))}
          ${k(['F', 'F11'], tr('Schermo intero'))}
          ${k(['Esc'], tr('Chiudi'))}
        </div>
        <div class="r-end-actions" style="justify-content:flex-end"><button class="btn primary" data-ov="stay">${tr('Ho capito')}</button></div>
      </div>`;
    ov.hidden = false;
    ov.querySelector('[data-ov="stay"]').addEventListener('click', () => this.hideOverlay());
    ov.onclick = (e) => { if (e.target === ov) this.hideOverlay(); };
  }

  // ==================================================================== Eventi
  bindEvents() {
    const el = this.el;

    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-r]');
      if (!b) return;
      e.stopPropagation();
      const a = b.dataset.r;
      const actions = {
        exit: () => this.requestExit(),
        prevBook: () => this.openNeighbor('prev'),
        nextBook: () => this.openNeighbor('next'),
        cycleMode: () => this.setSetting('mode', MODES[(MODES.indexOf(this.settings.mode) + 1) % MODES.length]),
        thumbs: () => this.toggleThumbs(),
        settings: () => {
          const p = el.querySelector('.r-panel');
          p.hidden = !p.hidden;
          el.querySelector('[data-r="settings"]').classList.toggle('on', !p.hidden);
          if (!p.hidden) { this.renderPanel(); this.showUi(); clearTimeout(this.hideTimer); } else this.pokeUi();
        },
        help: () => this.showHelp(),
        fullscreen: () => this.toggleFullscreen(),
        left: () => this.left(),
        right: () => this.right(),
      };
      actions[a]?.();
    });

    el.querySelector('.r-thumbs').addEventListener('click', (e) => {
      const t = e.target.closest('[data-p]');
      if (t) this.goTo(+t.dataset.p);
    });

    const slider = el.querySelector('.r-slider');
    slider.addEventListener('input', () => {
      el.querySelector('.r-pagelabel').textContent = slider.value;
      slider.style.setProperty('--pct', `${((slider.value - 1) / Math.max(1, this.count - 1)) * 100}%`);
    });
    slider.addEventListener('change', () => { this.goTo(+slider.value); slider.blur(); el.focus(); });

    // Clic sulla pagina: zone laterali per sfogliare, centro per i controlli
    let down = null;
    this.stage.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY, sl: this.stage.scrollLeft, st: this.stage.scrollTop, moved: false };
      if (this.epub) return;
      const canPan = this.stage.scrollHeight > this.stage.clientHeight + 2 || this.stage.scrollWidth > this.stage.clientWidth + 2;
      if (canPan) el.classList.add('panning');
    });
    this.on(window, 'mousemove', (e) => {
      if (!down || this.epub) return;
      const dx = e.clientX - down.x;
      const dy = e.clientY - down.y;
      if (Math.abs(dx) + Math.abs(dy) > 5) down.moved = true;
      if (down.moved && el.classList.contains('panning')) {
        this.stage.scrollLeft = down.sl - dx;
        this.stage.scrollTop = down.st - dy;
      }
    });
    this.on(window, 'mouseup', () => { setTimeout(() => { down = null; }, 0); el.classList.remove('panning'); });
    // Touch: scorrimento orizzontale per sfogliare, due dita per lo zoom
    let touch = null;
    this.stage.addEventListener('touchstart', (e) => {
      if (this.epub) return;
      if (e.touches.length === 2) {
        const [a, b] = e.touches;
        touch = { pinch: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, zoom: this.zoom };
      } else if (e.touches.length === 1 && !touch?.pinch) {
        const t = e.touches[0];
        touch = { x: t.clientX, y: t.clientY, t: performance.now(), sl: this.stage.scrollLeft };
      }
    }, { passive: true });
    this.stage.addEventListener('touchmove', (e) => {
      if (!touch?.pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const [a, b] = e.touches;
      this.pinchZoom = touch.zoom * (Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / touch.pinch);
      if (!this.pinchRaf) this.pinchRaf = requestAnimationFrame(() => { this.pinchRaf = 0; this.setZoom(this.pinchZoom); });
    }, { passive: false });
    this.stage.addEventListener('touchend', (e) => {
      if (!touch) return;
      if (touch.pinch) { if (!e.touches.length) touch = null; return; }
      const t = e.changedTouches[0];
      const dx = t.clientX - touch.x;
      const dy = t.clientY - touch.y;
      const quick = performance.now() - touch.t < 700;
      const panned = Math.abs(this.stage.scrollLeft - touch.sl) > 2; // pagina ingrandita spostata col dito
      touch = null;
      if (this.isWebtoon || !this.count || !quick || panned) return;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        this.swipedAt = performance.now();
        if (dx < 0) this.right(); else this.left();
      }
    }, { passive: true });

    this.stage.addEventListener('click', (e) => {
      if (down?.moved) return;
      if (performance.now() - (this.swipedAt || 0) < 450) return;
      if (e.target.closest('button, a')) return;
      if (this.epub) { this.toggleUi(); return; }
      if (this.isWebtoon || !this.settings.clickZones) { this.toggleUi(); return; }
      const x = e.clientX / window.innerWidth;
      if (x < 0.3) this.left();
      else if (x > 0.7) this.right();
      else this.toggleUi();
    });

    // Rotellina: scorre la pagina e, arrivati al bordo, gira pagina
    let acc = 0;
    let lastTurn = 0;
    this.stage.addEventListener('wheel', (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        this.setZoom(this.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
        return;
      }
      if (this.isWebtoon || this.epub || !this.count) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (this.canScroll(e.deltaY)) { acc = 0; return; }
      e.preventDefault();
      const now = performance.now();
      if (now - lastTurn < 300) return;
      acc += e.deltaY;
      if (Math.abs(acc) >= 50) {
        if (acc > 0) this.next(); else this.prev();
        acc = 0;
        lastTurn = now;
      }
    }, { passive: false });

    this.stage.addEventListener('scroll', () => {
      if (!this.isWebtoon || this.epub) return;
      if (this.scrollRaf) return;
      this.scrollRaf = requestAnimationFrame(() => { this.scrollRaf = 0; this.onWebtoonScroll(); });
    }, { passive: true });

    // Comparsa dei controlli col movimento del mouse
    el.addEventListener('mousemove', (e) => {
      el.classList.remove('cursor-hidden');
      clearTimeout(this.cursorTimer);
      this.cursorTimer = setTimeout(() => { if (el.classList.contains('ui-hidden')) el.classList.add('cursor-hidden'); }, 1800);
      if (e.clientY < 90 || e.clientY > window.innerHeight - 130) this.pokeUi();
    });
    el.querySelectorAll('.r-ui, .r-panel').forEach((u) => {
      u.addEventListener('mouseenter', () => { this.hoveringUi = true; clearTimeout(this.hideTimer); });
      u.addEventListener('mouseleave', () => { this.hoveringUi = false; this.pokeUi(); });
    });

    this.resizeObs = new ResizeObserver(() => this.layout());
    this.resizeObs.observe(this.stage);

    this.on(window, 'keydown', (e) => this.onKey(e), true);
  }

  onKey(e) {
    if (this.closed) return;
    if (e.target.matches?.('input[type="text"], input:not([type]), textarea, select')) return;
    if (this.epub && this.epub.onKey(e)) { e.preventDefault(); e.stopPropagation(); return; }
    const k = e.key;
    const overflowNext = () => { if (this.canScroll(1)) this.scrollByScreen(0.85); else this.next(); };
    const overflowPrev = () => { if (this.canScroll(-1)) this.scrollByScreen(-0.85); else this.prev(); };
    let handled = true;
    switch (k) {
      case 'ArrowRight': if (this.isWebtoon) this.goTo(this.page + 1); else this.right(); break;
      case 'ArrowLeft': if (this.isWebtoon) this.goTo(this.page - 1); else this.left(); break;
      case 'ArrowDown':
        if (this.isWebtoon || this.canScroll(1)) this.stage.scrollBy({ top: this.stage.clientHeight * 0.2, behavior: 'smooth' });
        else this.next();
        break;
      case 'ArrowUp':
        if (this.isWebtoon || this.canScroll(-1)) this.stage.scrollBy({ top: -this.stage.clientHeight * 0.2, behavior: 'smooth' });
        else this.prev();
        break;
      case ' ':
        if (this.isWebtoon) this.scrollByScreen(e.shiftKey ? -0.9 : 0.9);
        else if (e.shiftKey) overflowPrev(); else overflowNext();
        break;
      case 'PageDown': if (this.isWebtoon) this.scrollByScreen(0.9); else this.next(); break;
      case 'PageUp': if (this.isWebtoon) this.scrollByScreen(-0.9); else this.prev(); break;
      case 'Home': this.goTo(1); break;
      case 'End': this.goTo(this.count); break;
      case 'Enter': if (this.overlayKind === 'end') this.openNeighbor('next'); else handled = false; break;
      case 'f': case 'F': case 'F11': this.toggleFullscreen(); break;
      case 'Escape':
        if (this.overlayKind && this.overlayKind !== 'message') this.hideOverlay();
        else if (!this.el.querySelector('.r-panel').hidden) this.el.querySelector('[data-r="settings"]').click();
        else if (!this.el.querySelector('.r-thumbs').hidden) this.toggleThumbs(false);
        else if (this.fullscreen) call('setFullscreen', { value: false });
        else this.requestExit();
        break;
      case 'Backspace': this.requestExit(); break;
      case 'd': case 'D': if (this.settings) this.setSetting('mode', MODES[(MODES.indexOf(this.settings.mode) + 1) % MODES.length]); break;
      case 'r': case 'R': if (this.settings && !this.isWebtoon) this.setSetting('dir', this.settings.dir === 'rtl' ? 'ltr' : 'rtl'); break;
      case 'w': case 'W': if (this.settings && !this.isWebtoon) this.setSetting('fit', FITS[(FITS.indexOf(this.settings.fit) + 1) % FITS.length]); break;
      case 't': case 'T': if (this.count) this.toggleThumbs(); break;
      case 'm': case 'M': this.toggleUi(); break;
      case '+': case '=': this.setZoom(this.zoom * 1.15); break;
      case '-': case '_': this.setZoom(this.zoom / 1.15); break;
      case '0': this.setZoom(1); break;
      case '[': this.openNeighbor('prev'); break;
      case ']': this.openNeighbor('next'); break;
      case '?': case 'h': case 'H': this.showHelp(); break;
      default: handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
}
