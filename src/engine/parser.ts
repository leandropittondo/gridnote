import { type Ref, MAX_COLS, MAX_ROWS, parseRef, refText } from "./refs.ts";

export type TokType = "num" | "str" | "ref" | "name" | "func" | "op" | "err" | "ws" | "(" | ")" | "{" | "}" | "," | ";" | "bad";
export interface Tok { t: TokType; s: string; i: number }

const SHEET = String.raw`(?:(?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?`;
const CELL = String.raw`\$?[A-Za-z]{1,3}\$?\d+`;
const COL = String.raw`\$?[A-Za-z]{1,3}`;
const REF = new RegExp(`${SHEET}(?:${CELL}:${COL}|${CELL}(?::${CELL})?|${COL}:${COL}|\\$?\\d+:\\$?\\d+)(?![\\p{L}\\p{N}_(.!])`, "uy");
const RULES: [TokType, RegExp][] = [
  ["ws", /\s+/y],
  ["str", /"(?:[^"]|"")*"/y],
  ["err", /#(?:REF!|N\/A|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!|SPILL!|CIRC!|CALC!)/iy],
  ["ref", REF],
  ["num", /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y],
  ["func", /[\p{L}_][\p{L}\p{N}_.]*(?=\s*\()/uy],
  ["name", /[\p{L}_][\p{L}\p{N}_.]*/uy],
  ["op", /<=|>=|<>|[-+*/^&=<>%:#@]/y],
];

/** Splits a formula, leading "=" included, into tokens that join back to the same text. */
export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  if (src[0] === "=") out.push({ t: "op", s: "=", i: i++ });
  outer: while (i < src.length) {
    if ("(){},;".includes(src[i])) {
      out.push({ t: src[i] as TokType, s: src[i], i: i++ });
      continue;
    }
    for (const [t, re] of RULES) {
      re.lastIndex = i;
      const m = re.exec(src);
      if (!m) continue;
      out.push({ t, s: m[0], i });
      i += m[0].length;
      continue outer;
    }
    out.push({ t: "bad", s: src[i], i: i++ });
  }
  return out;
}

export type Node =
  | { t: "num"; v: number } | { t: "str"; v: string } | { t: "bool"; v: boolean } | { t: "err"; v: string }
  | { t: "ref"; ref: Ref } | { t: "range"; a: Node; b: Node } | { t: "spill"; a: Node }
  | { t: "name"; v: string } | { t: "call"; name: string; args: Node[] } | { t: "apply"; fn: Node; args: Node[] }
  | { t: "bin"; op: string; a: Node; b: Node } | { t: "neg"; a: Node } | { t: "pos"; a: Node } | { t: "pct"; a: Node }
  | { t: "arr"; rows: Node[][] } | { t: "empty" };

const cache = new Map<string, Node | null>();

/** Returns null when the formula is malformed. */
export function parse(src: string): Node | null {
  let node = cache.get(src);
  if (node === undefined) {
    try { node = new Parser(tokenize(src).slice(1).filter((t) => t.t !== "ws")).all(); } catch { node = null; }
    if (cache.size > 50_000) cache.clear();
    cache.set(src, node);
  }
  return node;
}

const LEVELS = [["=", "<>", "<", ">", "<=", ">="], ["&"], ["+", "-"], ["*", "/"], ["^"]];

class Parser {
  private p = 0;
  constructor(private toks: Tok[]) {}
  private peek = () => this.toks[this.p];
  private isOp = (...s: string[]) => this.peek()?.t === "op" && s.includes(this.peek().s);
  private take(t: TokType) {
    const k = this.toks[this.p++];
    if (k?.t !== t) throw new Error("syntax");
    return k;
  }
  all(): Node {
    const n = this.binary(0);
    if (this.p < this.toks.length) throw new Error("syntax");
    return n;
  }
  private binary(level: number): Node {
    if (level === LEVELS.length) return this.unary();
    let a = this.binary(level + 1);
    while (this.isOp(...LEVELS[level])) {
      const op = this.toks[this.p++].s;
      a = { t: "bin", op, a, b: this.binary(level + 1) };
    }
    return a;
  }
  // As in Excel, a leading minus binds tighter than ^, so -2^2 is 4.
  private unary(): Node {
    if (this.isOp("-")) { this.p++; return { t: "neg", a: this.unary() }; }
    if (this.isOp("+")) { this.p++; return { t: "pos", a: this.unary() }; }
    if (this.isOp("@")) { this.p++; return this.unary(); }
    let a = this.range();
    while (this.isOp("%")) { this.p++; a = { t: "pct", a }; }
    return a;
  }
  private range(): Node {
    let a = this.postfix();
    while (this.isOp(":")) { this.p++; a = { t: "range", a, b: this.postfix() }; }
    return a;
  }
  private postfix(): Node {
    let a = this.primary();
    for (;;) {
      if (this.isOp("#")) { this.p++; a = { t: "spill", a }; }
      else if (this.peek()?.t === "(") a = { t: "apply", fn: a, args: this.args() };
      else return a;
    }
  }
  private args(): Node[] {
    this.take("(");
    const out: Node[] = [];
    if (this.peek()?.t === ")") { this.p++; return out; }
    for (;;) {
      const t = this.peek()?.t;
      out.push(t === "," || t === ";" || t === ")" ? { t: "empty" } : this.binary(0));
      const next = this.toks[this.p++]?.t;
      if (next === ")") return out;
      if (next !== "," && next !== ";") throw new Error("syntax");
    }
  }
  private primary(): Node {
    const k = this.toks[this.p++];
    switch (k?.t) {
      case "num": return { t: "num", v: +k.s };
      case "str": return { t: "str", v: k.s.slice(1, -1).replace(/""/g, '"') };
      case "err": return { t: "err", v: k.s.toUpperCase() };
      case "ref": {
        const ref = parseRef(k.s);
        // Excel files write whole columns as A1:A1048576.
        if (!ref.single && ref.r2 !== null && ref.r2 >= MAX_ROWS) ref.r2 = null;
        if (!ref.single && ref.c2 !== null && ref.c2 >= MAX_COLS) ref.c2 = null;
        const out = (n: number | null, max: number) => n !== null && (n < 0 || n >= max);
        if (out(ref.r1, MAX_ROWS) || out(ref.r2, MAX_ROWS) || out(ref.c1, MAX_COLS) || out(ref.c2, MAX_COLS)) return { t: "err", v: "#REF!" };
        return { t: "ref", ref };
      }
      case "name": {
        const u = k.s.toUpperCase();
        return u === "TRUE" || u === "FALSE" ? { t: "bool", v: u === "TRUE" } : { t: "name", v: u };
      }
      case "func": return { t: "call", name: k.s.toUpperCase().replace(/^_XLFN\.(_XLWS\.)?|^_XLPM\./, ""), args: this.args() };
      case "(": { const n = this.binary(0); this.take(")"); return n; }
      case "{": {
        const rows: Node[][] = [[]];
        for (;;) {
          rows[rows.length - 1].push(this.unary());
          const s = this.toks[this.p++]?.t;
          if (s === "}") break;
          if (s === ";") rows.push([]);
          else if (s !== ",") throw new Error("syntax");
        }
        if (rows.some((r) => r.length !== rows[0].length)) throw new Error("syntax");
        return { t: "arr", rows };
      }
      default: throw new Error("syntax");
    }
  }
}

export function walk(n: Node, f: (n: Node) => void): void {
  f(n);
  switch (n.t) {
    case "bin": case "range": walk(n.a, f); walk(n.b, f); break;
    case "neg": case "pos": case "pct": case "spill": walk(n.a, f); break;
    case "call": n.args.forEach((a) => walk(a, f)); break;
    case "apply": walk(n.fn, f); n.args.forEach((a) => walk(a, f)); break;
    case "arr": n.rows.flat().forEach((a) => walk(a, f)); break;
  }
}

/** Rewrites each reference in a formula. Returning null turns it into #REF!. */
export function mapRefs(src: string, f: (ref: Ref) => Ref | null): string {
  return tokenize(src).map((k) => {
    if (k.t !== "ref") return k.s;
    const before = parseRef(k.s);
    const after = f({ ...before });
    if (!after) return "#REF!";
    const text = refText(after);
    return text === refText(before) ? k.s : text;
  }).join("");
}

/** What a formula becomes when copied dr rows down and dc columns right. */
export function shiftFormula(src: string, dr: number, dc: number): string {
  if (!dr && !dc) return src;
  return mapRefs(src, (ref) => {
    const mv = (n: number | null, abs: boolean, d: number) => (n === null || abs ? n : n + d);
    ref.r1 = mv(ref.r1, ref.ar1, dr); ref.r2 = mv(ref.r2, ref.ar2, dr);
    ref.c1 = mv(ref.c1, ref.ac1, dc); ref.c2 = mv(ref.c2, ref.ac2, dc);
    const bad = (n: number | null, max: number) => n !== null && (n < 0 || n >= max);
    return bad(ref.r1, MAX_ROWS) || bad(ref.r2, MAX_ROWS) || bad(ref.c1, MAX_COLS) || bad(ref.c2, MAX_COLS) ? null : ref;
  });
}

/** Adjusts for n rows or columns inserted at `at` (n > 0) or deleted from `at` (n < 0). */
export function restructure(src: string, applies: (sheet?: string) => boolean, axis: "r" | "c", at: number, n: number): string {
  return mapRefs(src, (ref) => {
    if (!applies(ref.sheet)) return ref;
    const [k1, k2] = axis === "r" ? (["r1", "r2"] as const) : (["c1", "c2"] as const);
    let a = ref[k1], b = ref[k2];
    if (n > 0) {
      if (a !== null && a >= at) a += n;
      if (b !== null && b >= at) b += n;
    } else {
      const end = at - n;
      if (a !== null && b !== null && a >= at && b < end) return null;
      if (a !== null) a = a >= end ? a + n : Math.min(a, at);
      if (b !== null) b = b >= end ? b + n : b >= at ? at - 1 : b;
    }
    ref[k1] = a; ref[k2] = b;
    return ref;
  });
}
