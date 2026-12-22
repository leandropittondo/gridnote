import type { Ref } from "./refs.ts";

export class Err {
  constructor(public code: string) {}
  toString() { return this.code; }
}
export const NA = new Err("#N/A"), VALUE = new Err("#VALUE!"), REF = new Err("#REF!"), DIV0 = new Err("#DIV/0!"),
  NUM = new Err("#NUM!"), NAME = new Err("#NAME?"), SPILL = new Err("#SPILL!"), CIRC = new Err("#CIRC!"), CALC = new Err("#CALC!");
const BY_CODE = new Map([NA, VALUE, REF, DIV0, NUM, NAME, SPILL, CIRC, CALC].map((e) => [e.code, e]));
export const errOf = (code: string) => BY_CODE.get(code) ?? VALUE;

export type Scalar = number | string | boolean | null | Err;
export type Matrix = Scalar[][];
export class Lambda {
  constructor(public arity: number, public call: (args: V[]) => V) {}
}
/** A live reference: lets ROW, OFFSET, COUNTBLANK and friends see where values come from. */
export abstract class Area {
  abstract r1: number; abstract c1: number; abstract r2: number; abstract c2: number;
  abstract mat(): Matrix;
  abstract each(f: (v: Scalar) => void): void;
}
export type V = Scalar | Matrix | Area | Lambda | undefined;

export type { Ref };

export interface Fmt {
  b?: 1; i?: 1; u?: 1; s?: 1; w?: 1;
  al?: "l" | "c" | "r";
  fg?: string; bg?: string;
  nf?: "number" | "currency" | "percent" | "date" | "datetime" | "time" | "text" | "check";
  dp?: number; cur?: string;
}
export interface Cell { v?: number | string | boolean; f?: string; s?: Fmt }
export const hasContent = (c?: Cell) => !!c && (c.v !== undefined || c.f !== undefined);
