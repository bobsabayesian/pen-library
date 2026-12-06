// The calibration sheet and how to read it, ported from moire-money-moire-problems (src/calibration/). Keep the patch
// spacings and dot gaps the same as there, so a sheet reads alike in both.
import type { Calibration, Pen } from '../worker/validate';
import { layoutText } from './strokefont';

type Line = [number, number][];

export const PATCHES = 10;
/** Line spacing of the width patches, as a multiple of the tip: from open to overlapping. */
export const SPACING_RATIOS = [1.6, 1.45, 1.3, 1.2, 1.1, 1.0, 0.9, 0.8, 0.7, 0.6];
/** Gap between the two dots of each pair, mm. */
export const DOT_GAPS_MM = [0.6, 0.5, 0.4, 0.3, 0.25, 0.2, 0.15, 0.1, 0.05, 0];
/** As many pen blocks as fit on A4. */
export const MAX_SHEET_PENS = 5;
export const SHEET_W = 210;
export const SHEET_H = 297;
/** Above this tip the 6 mm line patches hold too few lines to judge. */
export const WIDE_TIP_MM = 1.5;

const MARGIN = 10, CELL = 17, PATCH_W = 14, BLOCK_H = 52;

/** moire's starting fill spacing for each kind, as a multiple of the tip. */
const FILL: Record<string, number> = { technical: 1.1, fineliner: 1.15, gel: 1.2, marker: 1.0, custom: 1.1 };
const fillFactor = (pen: Pen): number => {
  const own = (pen.apps?.moire as { fillFactor?: unknown } | undefined)?.fillFactor;
  return typeof own === 'number' && own >= 0.5 && own <= 5 ? own : (FILL[pen.kind] ?? 1.1);
};

/** What is needed to read a sheet later: kept by the page between plotting and reading. */
export interface SheetPen { id: string; name: string; tipMm: number; overprint: boolean }
export interface SheetLayer { color: string; widthMm: number; lines: Line[] }
export interface Sheet { pens: SheetPen[]; layers: SheetLayer[] }

const luma = (hex: string) => 0.299 * parseInt(hex.slice(1, 3), 16) + 0.587 * parseInt(hex.slice(3, 5), 16) + 0.114 * parseInt(hex.slice(5, 7), 16);

/** Text as strokes, lower left corner at (x, y), lowercase `xh` mm tall; letters past `maxX` are left off. */
function text(s: string, x: number, y: number, xh: number, maxX = SHEET_W - MARGIN): Line[] {
  const k = xh / 4;
  const out: Line[] = [];
  for (const g of layoutText(s).glyphs) {
    if (x + (g.x + 4) * k > maxX) break;
    for (const st of g.strokes) out.push(st.map(([px, py]): [number, number] => [x + (g.x + px) * k, y - py * k]));
  }
  return out;
}

/** Parallel lines across a box, `spacing` apart, drawn back and forth. */
function hatch(x: number, y: number, w: number, h: number, spacing: number, tip: number): Line[] {
  const out: Line[] = [];
  const inset = tip / 2;
  const n = Math.max(1, Math.floor((h - tip) / spacing) + 1);
  for (let i = 0; i < n; i++) {
    const yy = y + inset + i * spacing;
    out.push(i % 2 ? [[x + w - inset, yy], [x + inset, yy]] : [[x + inset, yy], [x + w - inset, yy]]);
  }
  return out;
}

/** A solid dot: a ring at the edge, then a spiral in to the centre. */
function dot(cx: number, cy: number, r: number, tip: number, pitch: number): Line {
  const outer = r - tip / 2;
  if (outer <= tip * 0.1) return [[cx - 0.01, cy], [cx + 0.01, cy]];
  const TOL = 0.05;
  const perTurn = (rho: number) => (rho > TOL ? Math.min(36, Math.max(6, Math.ceil(Math.PI / Math.acos(1 - TOL / rho)))) : 6);
  const at = (rho: number, t: number): [number, number] => [cx + rho * Math.cos(t * 2 * Math.PI), cy + rho * Math.sin(t * 2 * Math.PI)];
  const n = perTurn(outer);
  const pts: Line = Array.from({ length: n }, (_, k) => at(outer, k / n));
  for (let t = 0; t < outer / pitch; ) {
    const rho = Math.max(0, outer - pitch * t);
    pts.push(at(rho, t));
    t += 1 / perTurn(rho);
  }
  pts.push([cx, cy]);
  return pts;
}

/**
 * One layer per pen, the darkest first (it also draws the black bars). Each pen gets ten line patches, ten dot pairs
 * and, except the first, a solid patch half over a black bar.
 */
export function calibrationSheet(chosen: Pen[], paper: string): Sheet {
  if (!chosen.length || chosen.length > MAX_SHEET_PENS) throw new Error(`Choose 1 to ${MAX_SHEET_PENS} pens.`);
  const base = chosen.reduce((a, b) => (luma(b.color) < luma(a.color) ? b : a));
  const order = [base, ...chosen.filter((p) => p !== base)];
  const layers = order.map((p) => ({ color: p.color, widthMm: p.tipMm, lines: [] as Line[] }));

  order.forEach((pen, slot) => {
    const tip = pen.tipMm;
    const mine = layers[slot]!.lines;
    const top = MARGIN + slot * BLOCK_H;
    const dotMm = Math.min(6, Math.max(2.4, 4 * tip));
    mine.push(...text(`${slot + 1}. ${pen.name} - ${paper}`, MARGIN, top + 5, 2));

    SPACING_RATIOS.forEach((r, k) => {
      const x = MARGIN + k * CELL;
      mine.push(...hatch(x, top + 8, PATCH_W, 6, tip * r, tip));
      mine.push(...text(String(k + 1), x + PATCH_W / 2 - 0.9, top + 19, 1.6));
    });

    const dy = top + 25 + dotMm / 2;
    DOT_GAPS_MM.forEach((gap, k) => {
      const cx = MARGIN + k * CELL + PATCH_W / 2;
      const off = (dotMm + gap) / 2;
      for (const x of [cx - off, cx + off]) mine.push(dot(x, dy, dotMm / 2, tip, tip * fillFactor(pen)));
      mine.push(...text(String(k + 1), cx - 0.9, dy + dotMm / 2 + 5, 1.6));
    });

    if (slot > 0) {
      const oy = top + 40;
      layers[0]!.lines.push(...hatch(MARGIN, oy, 20, 8, base.tipMm * fillFactor(base), base.tipMm));
      mine.push(...hatch(MARGIN + 10, oy - 1, 30, 10, tip * fillFactor(pen), tip));
    }
  });
  return { pens: order.map((p, i) => ({ id: p.id, name: p.name, tipMm: p.tipMm, overprint: i > 0 })), layers };
}

const f = (n: number) => +n.toFixed(3);

/** One Inkscape layer per pen, in mm, in the order to plot them. */
export function sheetSvg(sheet: Sheet): string {
  const layers = sheet.layers.map((l, i) => {
    const d = l.lines.map((line) => line.map(([x, y], j) => `${j ? 'L' : 'M'}${f(x)} ${f(y)}`).join('')).join('');
    return `<g id="pen-${i + 1}" inkscape:groupmode="layer" inkscape:label="Pen ${i + 1} ${l.color} ${f(l.widthMm)}mm"><path d="${d}" fill="none" stroke="${l.color}" stroke-width="${f(l.widthMm)}" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${SHEET_W}mm" height="${SHEET_H}mm" viewBox="0 0 ${SHEET_W} ${SHEET_H}">\n${layers.join('\n')}\n</svg>`;
}

/** What was read off the sheet for one pen; null where not read. width and touch: 1 to 10, or 0 for none. */
export interface Reading { width: number | null; touch: number | null; cover: 'same' | 'darker' | 'gone' | null }
export const COVER_TRANSPARENCY = { same: 0.1, darker: 0.5, gone: 0.9 } as const;

const round = (n: number) => Math.round(n * 1000) / 1000;

/** How far the ink spreads on each side, mm, from the first dot pair to touch. */
export function spreadFromPair(pair: number): number {
  if (pair < 1) return 0;
  const k = Math.min(PATCHES, pair) - 1;
  const touched = DOT_GAPS_MM[k]!;
  return (touched + (k > 0 ? DOT_GAPS_MM[k - 1]! : touched)) / 4;
}

/**
 * The calibration to store, or null if nothing was measured. "None closed" stores no line width: unlike moire, which
 * estimates one, lineMm here only ever holds a measurement.
 */
export function calibrationFrom(pen: SheetPen, r: Reading, paper: string, date: string, speed: string): Calibration | null {
  const out: Calibration = { paper: paper.trim(), date };
  if (speed.trim()) out.speed = speed.trim();
  if (r.width !== null && r.width >= 1) out.lineMm = Math.min(20, Math.max(0.05, round(pen.tipMm * SPACING_RATIOS[Math.min(PATCHES, r.width) - 1]!)));
  if (r.touch !== null) out.gainMm = round(spreadFromPair(r.touch));
  if (r.cover !== null && pen.overprint) out.transparency = COVER_TRANSPARENCY[r.cover];
  return out.lineMm === undefined && out.gainMm === undefined && out.transparency === undefined ? null : out;
}

/** The pen with this calibration; one for the same paper (ignoring case) is replaced. */
export function withCalibration(pen: Pen, cal: Calibration): Pen {
  const others = (pen.calibrations ?? []).filter((c) => c.paper.toLowerCase() !== cal.paper.toLowerCase());
  return { ...pen, calibrations: [...others, cal] };
}
