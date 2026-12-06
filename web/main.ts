import type { Library, Pen } from '../worker/validate';
import { calibrationFrom, calibrationSheet, MAX_SHEET_PENS, PATCHES, sheetSvg, WIDE_TIP_MM, withCalibration, type Reading, type SheetPen } from './sheet';

/** The last sheet downloaded, kept in this browser until it has been plotted and read. */
interface Made { paper: string; speed: string; date: string; pens: SheetPen[] }
const MADE_KEY = 'pen-store-sheet';

let pens: Pen[] = [];

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
/** An element with text children set as text, never as HTML: names come from files. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const say = (message: string) => { $('status').textContent = message; };
const swatch = (color: string) => { const s = el('span', { className: 'swatch' }); s.style.background = color; return s; };
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

class SignedOut extends Error {}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(path, { ...init, redirect: 'manual' });
  if (res.type === 'opaqueredirect' || res.status === 401) throw new SignedOut('You are signed out.');
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `The store answered ${res.status}.`);
  return res;
}
const json = (method: string, body: unknown, headers: Record<string, string> = {}): RequestInit =>
  ({ method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

function report(error: unknown) {
  if (error instanceof SignedOut) $('signin').hidden = false;
  say(error instanceof Error ? error.message : String(error));
}

async function load() {
  pens = ((await (await api('/api/pens')).json()) as Library).pens;
  $('app').hidden = false;
  render();
}

function download(name: string, type: string, content: string) {
  const a = el('a', { href: URL.createObjectURL(new Blob([content], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function penCard(pen: Pen): HTMLLIElement {
  const remove = el('button', { type: 'button', textContent: 'Delete' });
  remove.onclick = async () => {
    if (!confirm(`Delete "${pen.name}" and its calibrations?`)) return;
    try {
      await api(`/api/pens/${pen.id}`, { method: 'DELETE', headers: { 'if-match': `"${pen.rev}"` } });
      await load();
      say(`Deleted ${pen.name}.`);
    } catch (e) { report(e); }
  };
  const head = el('div', { className: 'head' }, swatch(pen.color), el('b', {}, pen.name), el('span', {}, `${pen.kind}, ${pen.tipMm} mm`), remove);
  const cals = pen.calibrations ?? [];
  if (!cals.length) return el('li', {}, head, el('div', {}, 'Not calibrated.'));
  const row = (tag: 'th' | 'td', cells: string[]) => el('tr', {}, ...cells.map((c) => el(tag, {}, c)));
  const show = (n: number | undefined) => (n === undefined ? '–' : String(n));
  return el('li', {}, head, el('div', { className: 'scroll' }, el('table', {},
    el('thead', {}, row('th', ['Paper', 'Line, mm', 'Spread, mm', 'Transparency', 'Speed', 'Date'])),
    el('tbody', {}, ...cals.map((c) => row('td', [c.paper, show(c.lineMm), show(c.gainMm), show(c.transparency), c.speed ?? '–', c.date]))))));
}

function render() {
  $('pens').replaceChildren(...(pens.length ? pens.map(penCard) : [el('li', {}, 'No pens yet. Add one below, or import a library file.')]));
  if (!pens.length) $<HTMLDetailsElement>('add-box').open = true;
  const ticked = new Set([...$('choose').querySelectorAll<HTMLInputElement>('input:checked')].map((i) => i.value));
  $('choose').replaceChildren(...pens.map((p) =>
    el('label', {}, el('input', { type: 'checkbox', value: p.id, checked: ticked.has(p.id) }), ' ', swatch(p.color), ` ${p.name}`)));
  const papers = new Set(pens.flatMap((p) => (p.calibrations ?? []).map((c) => c.paper)));
  $('papers').replaceChildren(...[...papers].map((value) => el('option', { value })));
}

const made = (): Made | null => {
  try { return JSON.parse(localStorage.getItem(MADE_KEY) ?? 'null') as Made | null; } catch { return null; }
};

function renderReadings() {
  const m = made();
  $('read').hidden = !m;
  if (!m) return;
  $('sheet-about').textContent = `Sheet made ${m.date} on ${m.paper}. Saving replaces each pen's calibration for that paper.`;
  const select = (name: string, label: string, options: [string, string][]) =>
    el('label', {}, `${label} `, el('select', { name }, el('option', { value: '' }, '—'), ...options.map(([value, text]) => el('option', { value }, text))));
  const numbers = (none: string): [string, string][] => [...Array.from({ length: PATCHES }, (_, i): [string, string] => [String(i + 1), String(i + 1)]), ['0', none]];
  $('rows').replaceChildren(...m.pens.map((p, i) => el('fieldset', {},
    el('legend', {}, `${i + 1}. ${p.name} (${p.tipMm} mm)`),
    el('div', { className: 'row' },
      select(`width-${p.id}`, 'Width', numbers('None closed (not saved)')),
      select(`touch-${p.id}`, 'Dots', numbers('None touch')),
      p.overprint ? select(`cover-${p.id}`, 'Over black', [['same', 'The same'], ['darker', 'A little darker'], ['gone', 'Vanishes']]) : el('span', {}, 'Drew the black bars')))));
}

$<HTMLFormElement>('add').onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  const data = new FormData(form);
  const id = 'p_' + [...crypto.getRandomValues(new Uint8Array(10))].map((b) => (b % 36).toString(36)).join('');
  const pen = { id, name: String(data.get('name')).trim(), kind: String(data.get('kind')), tipMm: Number(data.get('tipMm')), color: String(data.get('color')).toLowerCase() };
  try {
    await api(`/api/pens/${id}`, json('PUT', pen, { 'if-none-match': '*' }));
    form.reset();
    await load();
    say(`Added ${pen.name}.`);
  } catch (e) { report(e); }
};

$('export').onclick = async () => {
  try { download('pen-library.json', 'application/json', await (await api('/api/pens')).text()); } catch (e) { report(e); }
};

$<HTMLInputElement>('import').onchange = async (event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const res = await api('/api/pens/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: await file.text() });
    const out = (await res.json()) as { added: number; skipped: { name: string }[] };
    await load();
    say(`Added ${out.added}.` + (out.skipped.length ? ` Skipped, already there: ${out.skipped.map((s) => s.name).join(', ')}.` : ''));
  } catch (e) { report(e); }
  input.value = '';
};

$<HTMLFormElement>('make').onsubmit = (event) => {
  event.preventDefault();
  const data = new FormData(event.target as HTMLFormElement);
  const ids = [...$('choose').querySelectorAll<HTMLInputElement>('input:checked')].map((i) => i.value);
  const chosen = pens.filter((p) => ids.includes(p.id));
  if (!chosen.length || chosen.length > MAX_SHEET_PENS) return say(`Choose 1 to ${MAX_SHEET_PENS} pens.`);
  const paper = String(data.get('paper')).trim();
  const sheet = calibrationSheet(chosen, paper);
  const record: Made = { paper, speed: String(data.get('speed')), date: today(), pens: sheet.pens };
  download(`pen-calibration-${record.date}.svg`, 'image/svg+xml', sheetSvg(sheet));
  let kept = true;
  try { localStorage.setItem(MADE_KEY, JSON.stringify(record)); } catch { kept = false; }
  renderReadings();
  const wide = chosen.filter((p) => p.tipMm > WIDE_TIP_MM).map((p) => p.name);
  say(['Sheet downloaded. Plot layer 1 first.',
    wide.length ? `The line patches are hard to read for tips over ${WIDE_TIP_MM} mm: ${wide.join(', ')}.` : '',
    kept ? '' : 'This browser would not keep the sheet, so its readings cannot be entered.'].filter(Boolean).join(' '));
};

$<HTMLFormElement>('readings').onsubmit = async (event) => {
  event.preventDefault();
  const m = made();
  if (!m) return;
  const data = new FormData(event.target as HTMLFormElement);
  const num = (key: string) => { const v = data.get(key); return v ? Number(v) : null; };
  const saved: string[] = [], failed: string[] = [];
  try {
    await load(); // the latest revisions
    for (const sp of m.pens) {
      const reading: Reading = { width: num(`width-${sp.id}`), touch: num(`touch-${sp.id}`), cover: (data.get(`cover-${sp.id}`) || null) as Reading['cover'] };
      const cal = calibrationFrom(sp, reading, m.paper, m.date, m.speed);
      if (!cal) continue;
      const pen = pens.find((p) => p.id === sp.id);
      if (!pen) { failed.push(`${sp.name}: no longer in the library`); continue; }
      try {
        await api(`/api/pens/${pen.id}`, json('PUT', withCalibration(pen, cal), { 'if-match': `"${pen.rev}"` }));
        saved.push(pen.name);
      } catch (e) {
        if (e instanceof SignedOut) throw e;
        failed.push(`${pen.name}: ${(e as Error).message}`);
      }
    }
    await load();
    say(!saved.length && !failed.length ? 'Nothing to save yet.' : [saved.length ? `Saved: ${saved.join(', ')}.` : '', ...failed].filter(Boolean).join(' '));
  } catch (e) { report(e); }
};

renderReadings();
load().then(() => say(''), report);
