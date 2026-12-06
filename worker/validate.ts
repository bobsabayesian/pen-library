import { Validator, type Schema } from '@cfworker/json-schema';
import schema from '../schema/pen-v1.schema.json';

export interface Calibration { paper: string; date: string; speed?: string; lineMm?: number; gainMm?: number; transparency?: number }
export interface Pen {
  id: string;
  name: string;
  kind: string;
  tipMm: number;
  color: string;
  calibrations?: Calibration[];
  apps?: Record<string, object>;
  rev?: number;
  updatedAt?: string;
}
export interface Library { format: 'pen-library'; version: 1; pens: Pen[] }

/** The published schema is the one used to check what comes in, so the two cannot drift apart. */
const validator = new Validator(schema as unknown as Schema, '2020-12', false);

export const emptyLibrary = (): Library => ({ format: 'pen-library', version: 1, pens: [] });

/** What is wrong with a library file, or null if nothing is. */
export function libraryError(value: unknown): string | null {
  const result = validator.validate(value);
  if (!result.valid) {
    const last = result.errors[result.errors.length - 1];
    return last ? `${last.instanceLocation}: ${last.error}` : 'not a pen library';
  }
  // a rule the schema cannot state
  for (const pen of (value as Library).pens) {
    const papers = (pen.calibrations ?? []).map((c) => c.paper.toLowerCase());
    if (new Set(papers).size !== papers.length) return `${pen.id}: two calibrations for one paper`;
  }
  return null;
}

export const penError = (pen: unknown): string | null => libraryError({ ...emptyLibrary(), pens: [pen] });
