import { describe, expect, it } from 'vitest';
import { calibrationFrom, calibrationSheet, SHEET_H, SHEET_W, sheetSvg, withCalibration } from '../web/sheet';
import { penError, type Pen } from '../worker/validate';

const pen = (n: number, color: string, tipMm = 0.4): Pen => ({ id: `p_${String(n).padStart(10, '0')}`, name: `Pen ${n}`, kind: 'fineliner', tipMm, color });
const five = [pen(1, '#ff0000'), pen(2, '#111111', 0.1), pen(3, '#00ff00', 1), pen(4, '#0000ff', 3), pen(5, '#ffff00')];

describe('the calibration sheet', () => {
  const sheet = calibrationSheet(five, 'Bristol');
  it('puts the darkest pen first, with no cover test of its own', () => {
    expect(sheet.pens.map((p) => p.id)[0]).toBe(five[1]!.id);
    expect(sheet.pens.map((p) => p.overprint)).toEqual([false, true, true, true, true]);
  });
  it('keeps five pens on A4', () => {
    for (const l of sheet.layers) for (const line of l.lines) for (const [x, y] of line) {
      expect(x >= 0 && x <= SHEET_W && y >= 0 && y <= SHEET_H).toBe(true);
    }
    expect((sheetSvg(sheet).match(/inkscape:groupmode="layer"/g) ?? []).length).toBe(5);
    expect(sheetSvg(sheet)).not.toContain('NaN');
  });
  it('refuses none or more than five', () => {
    expect(() => calibrationSheet([], 'Bristol')).toThrow();
    expect(() => calibrationSheet([...five, pen(6, '#222222')], 'Bristol')).toThrow();
  });
});

describe('readings', () => {
  const sp = { id: 'p_0000000001', name: 'Pen 1', tipMm: 0.4, overprint: true };
  const cal = (r: Parameters<typeof calibrationFrom>[1], o = sp) => calibrationFrom(o, r, 'Bristol', '2026-12-06', '');
  it('turns readings into a calibration the store accepts', () => {
    const c = cal({ width: 5, touch: 8, cover: 'gone' })!;
    expect(c).toEqual({ paper: 'Bristol', date: '2026-12-06', lineMm: 0.44, gainMm: 0.063, transparency: 0.9 });
    expect(penError(withCalibration(pen(1, '#111111'), c))).toBeNull();
  });
  it('stores no line width when no patch closed, and nothing when nothing was read', () => {
    expect(cal({ width: 0, touch: null, cover: null })).toBeNull();
    expect(cal({ width: null, touch: null, cover: 'same' }, { ...sp, overprint: false })).toBeNull();
    expect(cal({ width: 0, touch: 0, cover: null })).toEqual({ paper: 'Bristol', date: '2026-12-06', gainMm: 0 });
  });
  it('replaces the same paper, ignoring case, and keeps the rest', () => {
    const had = { ...pen(1, '#111111'), apps: { moire: { fillFactor: 1.2 } }, calibrations: [{ paper: 'bristol', date: '2026-01-01', lineMm: 0.5 }, { paper: 'Kraft', date: '2026-01-01', lineMm: 0.6 }] };
    const out = withCalibration(had, { paper: 'Bristol', date: '2026-12-06', gainMm: 0.1 });
    expect(out.calibrations!.map((c) => c.paper)).toEqual(['Kraft', 'Bristol']);
    expect(out.apps).toEqual(had.apps);
  });
});
