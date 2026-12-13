// Lingue dell'interfaccia: italiano (testi nel codice), inglese e spagnolo.
//
// Le chiavi sono i testi in italiano così come compaiono nel codice: tr('Impostazioni') restituisce il
// testo nella lingua corrente e, se manca la traduzione (o la lingua è l'italiano), la chiave stessa.
// I segnaposto {0}, {1}… vengono sostituiti dagli argomenti: tr('Pagina {0} di {1}', [3, 20]).
// Una chiave può avere un "contesto" dopo @@, che serve solo a distinguere traduzioni diverse dello
// stesso testo italiano e non viene mai mostrato: 'serie@@1' (una serie) e 'serie' (più serie).
import en from './i18n/en.js';
import es from './i18n/es.js';

export const LANGUAGES = [['it', 'Italiano'], ['en', 'English'], ['es', 'Español']];
const DICTS = { en, es };
const LOCALES = { it: 'it-IT', en: 'en', es: 'es' };

let current = 'it';

// Lingua da usare per una preferenza: 'auto' (o sconosciuta) segue quella del sistema,
// con l'inglese per tutte le lingue non supportate.
export function resolveLanguage(pref) {
  if (pref && LOCALES[pref]) return pref;
  const list = navigator.languages?.length ? navigator.languages : [navigator.language || 'en'];
  for (const l of list) {
    const code = String(l).toLowerCase().slice(0, 2);
    if (LOCALES[code]) return code;
  }
  return 'en';
}

export function setLanguage(pref) {
  current = resolveLanguage(pref);
  document.documentElement.lang = current;
  // Testo mostrato dal CSS (reader.css) quando una pagina del webtoon non si carica.
  document.documentElement.style.setProperty('--t-page-missing', JSON.stringify(tr('Pagina non disponibile')));
  return current;
}

export const language = () => current;
export const locale = () => LOCALES[current];

const plain = (key) => {
  const i = key.indexOf('@@');
  return i < 0 ? key : key.slice(0, i);
};

const fill = (s, args) => (args ? s.replace(/\{(\d+)\}/g, (_, i) => args[i] ?? '') : s);

export function tr(key, args) {
  const s = DICTS[current]?.[key];
  if (s === undefined && DICTS[current]) globalThis.__krMissing?.add(key); // solo per i test: elenca i testi senza traduzione
  return fill(s === undefined ? plain(key) : s, args);
}

// Tabella di testi per codice (stati, ruoli…): ogni voce si traduce quando viene letta, quindi segue la lingua
// scelta anche se la tabella è stata creata prima. labels({ ENDED: 'Conclusa' }).ENDED → 'Conclusa' / 'Ended'…
export function labels(map) {
  const out = {};
  for (const [k, key] of Object.entries(map)) Object.defineProperty(out, k, { get: () => tr(key), enumerable: true });
  return out;
}

// Messaggi che arrivano dalla parte nativa (Windows, Linux, Android) o dal proxy: sono sempre in italiano,
// anche con parti variabili («Il server ha risposto con errore {0}…»). Si cercano nel dizionario come
// testo esatto o come modello con segnaposto; se non si trovano restano così come sono.
let patterns = null;
// I modelli con più testo fisso vanno provati prima: «Errore imprevisto: {0}» prima di «Errore {0}».
const literalLength = (k) => k.replace(/\{\d+\}/g, '').length;
const compile = (dict) => Object.keys(dict)
  .filter((k) => /\{\d+\}/.test(k))
  .sort((a, b) => literalLength(b) - literalLength(a))
  .map((k) => {
    const order = [];
    const re = k.split(/(\{\d+\})/).map((part) => {
      const m = /^\{(\d+)\}$/.exec(part);
      if (m) { order.push(Number(m[1])); return '([\\s\\S]*?)'; }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('');
    return { key: k, re: new RegExp(`^${re}$`), order };
  });

export function trn(message) {
  if (typeof message !== 'string' || !message || current === 'it') return message;
  const dict = DICTS[current];
  if (dict?.[message] !== undefined) return dict[message];
  patterns ??= Object.fromEntries(Object.entries(DICTS).map(([lang, d]) => [lang, compile(d)]));
  for (const p of patterns[current] || []) {
    const m = p.re.exec(message);
    if (!m) continue;
    const args = [];
    p.order.forEach((n, i) => { args[n] = m[i + 1]; });
    return fill(dict[p.key], args);
  }
  return message;
}

setLanguage('auto');
