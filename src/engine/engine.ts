import { type Node, parse, walk } from "./parser.ts";
import { MAX_COLS, MAX_ROWS, type Ref, colOf, keyOf, rowOf } from "./refs.ts";
import { Area, CALC, CIRC, type Cell, DIV0, Err, type Fmt, Lambda, type Matrix, NAME, REF, SPILL, type Scalar, type V, VALUE, errOf, hasContent } from "./values.ts";
import { type Ctx, FUNCS, bool, broadcast, compare, mat, num, one, power, str } from "./functions.ts";

export interface SheetData { id: string; readonly name: string; cells: Map<number, Cell> }

/** Thrown to unwind a deep chain of references: the cell named is computed first, then the work resumes. */
class Defer { constructor(public s: State, public r: number, public c: number) {} }
const DEPTH = 120;

/** Everything computed for one sheet since the last change. */
class State {
  vals = new Map<number, Scalar>();
  arrays = new Map<number, Matrix>();
  /** Every array result, including the blocked ones that show #SPILL! instead. */
  wanted = new Map<number, Matrix>();
  busy = new Set<number>();
  /** Cells covered by an array result, and the formula cell each comes from. */
  spill = new Map<number, number>();
  /** Array formulas with something in the way. */
  blocked = new Set<number>();
  maxR = 0;
  maxC = 0;
  constructor(public sheet: SheetData) {
    for (const [k, cell] of sheet.cells) if (hasContent(cell)) this.grow(rowOf(k), colOf(k));
  }
  grow(r: number, c: number) {
    if (r > this.maxR) this.maxR = r;
    if (c > this.maxC) this.maxC = c;
  }
}

class Range extends Area {
  constructor(private e: Engine, public s: State, public r1: number, public c1: number, public r2: number, public c2: number) { super(); }
  mat(): Matrix { return this.e.matrix(this.s, this.r1, this.c1, this.r2, this.c2); }
  each(f: (v: Scalar) => void) {
    // Blanks never matter here, so stop where the sheet's content stops.
    const r2 = Math.min(this.r2, this.s.maxR), c2 = Math.min(this.c2, this.s.maxC);
    if (r2 < this.r1 || c2 < this.c1) return;
    for (const row of this.e.matrix(this.s, this.r1, this.c1, r2, c2)) for (const v of row) if (v !== null) f(v);
  }
}

export class Engine {
  private states = new Map<string, State>();
  private byName = new Map<string, SheetData>();
  private prepared = new Set<State>();
  private ranges = new Map<string, Matrix>();
  private depth = 0;

  constructor(private sheets: () => Iterable<SheetData>) {}

  /** Forgets every result. Values are worked out again when next asked for. */
  invalidate() {
    this.states.clear();
    this.byName.clear();
    this.prepared.clear();
    this.ranges.clear();
  }

  value(sheet: SheetData, r: number, c: number): Scalar {
    const s = this.ready(sheet);
    return this.settle(s, r, c);
  }
  /** The formula cell whose array covers this one, if any. */
  spillSource(sheet: SheetData, r: number, c: number): number | undefined {
    return this.ready(sheet).spill.get(keyOf(r, c));
  }
  spilled(sheet: SheetData): Iterable<number> { return this.ready(sheet).spill.keys(); }
  arraySize(sheet: SheetData, r: number, c: number): [number, number] | null {
    const s = this.ready(sheet);
    this.settle(s, r, c);
    const m = s.arrays.get(keyOf(r, c));
    return m ? [m.length, m[0].length] : null;
  }
  extent(sheet: SheetData): { r: number; c: number } {
    const s = this.ready(sheet);
    return { r: s.maxR, c: s.maxC };
  }

  private state(sheet: SheetData): State {
    let s = this.states.get(sheet.id);
    if (!s) this.states.set(sheet.id, (s = new State(sheet)));
    return s;
  }
  private named(name: string): SheetData | undefined {
    if (!this.byName.size) for (const s of this.sheets()) { const k = s.name.toLowerCase(); if (!this.byName.has(k)) this.byName.set(k, s); }
    return this.byName.get(name.toLowerCase());
  }

  /**
   * Finds where arrays spill before anything reads the sheet, along with every sheet it refers to.
   * Spills can depend on each other, so this repeats until their shapes stop changing.
   */
  private ready(sheet: SheetData): State {
    const root = this.state(sheet);
    if (this.prepared.has(root)) return root;
    const group = new Set([root]);
    const candidates: [State, number][] = [];
    for (const s of group) {
      if (this.prepared.has(s)) continue;
      for (const [k, cell] of s.sheet.cells) {
        const ast = cell.f && parse(cell.f);
        if (!ast) continue;
        walk(ast, (n) => {
          const other = n.t === "ref" && n.ref.sheet !== undefined ? this.named(n.ref.sheet) : undefined;
          if (other) group.add(this.state(other));
        });
        if (mayFill(ast)) candidates.push([s, k]);
      }
    }
    group.forEach((s) => this.prepared.add(s));
    if (!candidates.length) return root;
    let shape = "";
    for (let pass = 0; pass < 8; pass++) {
      for (const [s, k] of candidates) this.settle(s, rowOf(k), colOf(k));
      const found = candidates.map(([s, k]) => s.wanted.get(k));
      const next = found.map((m) => (m ? `${m.length}x${m[0].length}` : "")).join();
      if (next === shape || (pass === 0 && !next.replace(/,/g, ""))) break;
      shape = next;
      group.forEach((s) => { s.spill.clear(); s.blocked.clear(); });
      candidates.forEach(([s, k], i) => {
        const m = found[i];
        if (!m) return;
        const r = rowOf(k), c = colOf(k), cover: number[] = [];
        for (let y = 0; y < m.length; y++) for (let x = 0; x < m[0].length; x++) if (y || x) {
          const at = keyOf(r + y, c + x);
          if (r + y >= MAX_ROWS || c + x >= MAX_COLS || s.spill.has(at) || hasContent(s.sheet.cells.get(at))) { s.blocked.add(k); return; }
          cover.push(at);
        }
        cover.forEach((at) => s.spill.set(at, k));
        s.grow(r + m.length - 1, c + m[0].length - 1);
      });
      group.forEach((s) => { s.vals.clear(); s.arrays.clear(); s.wanted.clear(); });
      this.ranges.clear();
    }
    return root;
  }

  /** Computes a cell without recursing deeply, however long the chain behind it. */
  private settle(s: State, r: number, c: number): Scalar {
    const stack = [new Defer(s, r, c)];
    const waiting = new Set([this.id(s, r, c)]);
    for (;;) {
      const top = stack[stack.length - 1];
      try {
        const v = this.cell(top.s, top.r, top.c);
        stack.pop();
        waiting.delete(this.id(top.s, top.r, top.c));
        if (!stack.length) return v;
      } catch (e) {
        if (!(e instanceof Defer)) throw e;
        const id = this.id(e.s, e.r, e.c);
        if (waiting.has(id)) e.s.vals.set(keyOf(e.r, e.c), CIRC);
        else { stack.push(e); waiting.add(id); }
      }
    }
  }
  private id = (s: State, r: number, c: number) => s.sheet.id + ":" + keyOf(r, c);

  cell(s: State, r: number, c: number): Scalar {
    const k = keyOf(r, c), cell = s.sheet.cells.get(k);
    if (cell?.v !== undefined) return cell.v;
    if (cell?.f === undefined) {
      const from = s.spill.get(k);
      if (from === undefined) return null;
      const v = this.cell(s, rowOf(from), colOf(from));
      const m = s.arrays.get(from);
      return m ? m[r - rowOf(from)]?.[c - colOf(from)] ?? null : v instanceof Err ? v : null;
    }
    const known = s.vals.get(k);
    if (known !== undefined) return known;
    if (s.busy.has(k)) return CIRC;
    if (this.depth >= DEPTH) throw new Defer(s, r, c);
    s.busy.add(k);
    this.depth++;
    let v: Scalar;
    try {
      const ast = parse(cell.f);
      let out: V = ast ? this.run(ast, new Context(this, s, r, c, {})) : NAME;
      if (out instanceof Area) out = out.mat();
      if (out instanceof Lambda) out = CALC;
      if (Array.isArray(out)) {
        if (!out.length || !out[0].length) v = CALC;
        else {
          if (out.length > 1 || out[0].length > 1) {
            s.wanted.set(k, out);
            if (s.blocked.has(k)) out = [[SPILL]];
            else s.arrays.set(k, out);
          }
          v = out[0][0];
        }
      } else v = out ?? null;
      if (typeof v === "number" && !Number.isFinite(v)) v = errOf("#NUM!");
    } catch (e) {
      if (e instanceof Err) v = e;
      else if (e instanceof RangeError) v = CALC;
      else throw e;
    } finally {
      s.busy.delete(k);
      this.depth--;
    }
    s.vals.set(k, v);
    return v;
  }

  matrix(s: State, r1: number, c1: number, r2: number, c2: number): Matrix {
    const one = r1 === r2 && c1 === c2;
    if (one) return [[this.cell(s, r1, c1)]];
    const id = `${s.sheet.id}:${r1},${c1},${r2},${c2}`;
    let m = this.ranges.get(id);
    if (!m) {
      m = [];
      const circular = s.busy.size > 0;
      let hitBusy = false;
      for (let r = r1; r <= r2; r++) {
        const row: Scalar[] = [];
        for (let c = c1; c <= c2; c++) {
          if (circular && s.busy.has(keyOf(r, c))) hitBusy = true;
          row.push(this.cell(s, r, c));
        }
        m.push(row);
      }
      if (!hitBusy) this.ranges.set(id, m);
    }
    return m;
  }

  range(s: State, ref: Ref): Area | Err {
    if (ref.sheet !== undefined) {
      const other = this.named(ref.sheet);
      if (!other) return REF;
      s = this.state(other);
    }
    // Open ranges like A:A stop at the last used row, but never above their own start.
    const r1 = ref.r1 ?? 0, c1 = ref.c1 ?? 0;
    return new Range(this, s, r1, c1, ref.r2 ?? Math.max(s.maxR, r1), ref.c2 ?? Math.max(s.maxC, c1));
  }

  run(n: Node, ctx: Context): V {
    switch (n.t) {
      case "num": case "str": case "bool": return n.v;
      case "err": return errOf(n.v);
      case "empty": return undefined;
      case "ref": {
        const a = this.range(ctx.s, n.ref);
        return a;
      }
      case "range": {
        const a = this.run(n.a, ctx), b = this.run(n.b, ctx);
        if (!(a instanceof Range) || !(b instanceof Range)) return a instanceof Err ? a : b instanceof Err ? b : VALUE;
        return new Range(this, a.s, Math.min(a.r1, b.r1), Math.min(a.c1, b.c1), Math.max(a.r2, b.r2), Math.max(a.c2, b.c2));
      }
      case "spill": {
        const a = this.run(n.a, ctx);
        if (!(a instanceof Range)) return REF;
        const v = this.cell(a.s, a.r1, a.c1), m = a.s.arrays.get(keyOf(a.r1, a.c1));
        return m ? new Range(this, a.s, a.r1, a.c1, a.r1 + m.length - 1, a.c1 + m[0].length - 1) : v;
      }
      case "name": {
        if (n.v in ctx.scope) return ctx.scope[n.v];
        // A bare function name works where a LAMBDA is expected: BYROW(A1:C9, SUM)
        if (FUNCS.has(n.v)) return new Lambda(1, (vals) => this.call(n.v, vals, ctx));
        return NAME;
      }
      case "arr": {
        const m = n.rows.map((row) => row.map((x) => one(this.run(x, ctx)) ?? null));
        return m;
      }
      case "neg": return this.each([this.run(n.a, ctx)], ([x]) => -num(x) || 0);
      case "pos": return this.run(n.a, ctx);
      case "pct": return this.each([this.run(n.a, ctx)], ([x]) => num(x) / 100);
      case "bin": return this.each([this.run(n.a, ctx), this.run(n.b, ctx)], ([a, b]) => binary(n.op, a ?? null, b ?? null));
      case "apply": {
        const f = this.run(n.fn, ctx);
        if (f instanceof Err) return f;
        if (!(f instanceof Lambda)) return VALUE;
        return f.call(n.args.map((a) => this.run(a, ctx)));
      }
      case "call": {
        const own = ctx.scope[n.name];
        if (own instanceof Lambda) return this.trap(() => own.call(n.args.map((a) => this.run(a, ctx))));
        const fn = FUNCS.get(n.name);
        if (!fn) return NAME;
        if (fn.k === "lazy") return this.trap(() => fn.f(n.args, ctx));
        return this.call(n.name, n.args.map((a) => this.run(a, ctx)), ctx);
      }
    }
  }
  private call(name: string, args: V[], ctx: Context): V {
    const fn = FUNCS.get(name)!;
    if (fn.k === "scalar") return this.each(args, (a) => fn.f(a, ctx));
    if (fn.k === "lazy") return VALUE;
    return this.trap(() => fn.f(args, ctx));
  }
  /** Applies f cell by cell. An error in any input is the result. */
  private each(args: V[], f: (a: (Scalar | undefined)[]) => Scalar): V {
    return this.trap(() => broadcast(args, (a) => {
      const bad = a.find((x) => x instanceof Err);
      if (bad) return bad as Err;
      if (a.some((x) => (x as unknown) instanceof Lambda)) return CALC;
      try { return f(a); } catch (e) { if (e instanceof Err) return e; throw e; }
    }));
  }
  private trap(f: () => V): V {
    try { return f(); } catch (e) { if (e instanceof Err) return e; throw e; }
  }

  /** The number format a formula takes from what it refers to: a sum of prices is a price. */
  inferFormat(sheet: SheetData, f: string, depth = 0): Fmt | undefined {
    const ast = parse(f);
    return ast && depth < 8 ? this.infer(ast, this.state(sheet), depth) : undefined;
  }
  private infer(n: Node, s: State, depth: number): Fmt | undefined {
    const go = (x?: Node) => (x ? this.infer(x, s, depth) : undefined);
    const day = (f?: Fmt) => f?.nf === "date" || f?.nf === "datetime";
    switch (n.t) {
      case "ref": {
        const other = n.ref.sheet === undefined ? s.sheet : this.named(n.ref.sheet);
        if (!other) return;
        const st = this.state(other), c = n.ref.c1 ?? 0, r = n.ref.r1 ?? 0;
        for (let i = r; i <= Math.min(n.ref.r2 ?? r + 20, r + 20); i++) {
          const cell = other.cells.get(keyOf(i, c));
          if (!cell || typeof cell.v === "string") continue;
          if (cell.s?.nf) return cell.s.nf === "text" || cell.s.nf === "check" ? undefined : { nf: cell.s.nf, dp: cell.s.dp, cur: cell.s.cur };
          return cell.f ? this.inferFormat(st.sheet, cell.f, depth + 1) : undefined;
        }
        return;
      }
      case "neg": case "pos": return go(n.a);
      case "pct": return { nf: "percent" };
      case "bin": {
        const a = go(n.a), b = go(n.b);
        if (n.op === "-" && day(a) && day(b)) return;
        if (n.op === "+" || n.op === "-") return a ?? (day(b) && n.op === "-" ? undefined : b);
        if (n.op === "*") return [a, b].find((x) => x?.nf === "currency") ?? [a, b].find((x) => x?.nf === "number");
        if (n.op === "/") return a?.nf === "currency" && b?.nf !== "currency" ? a : undefined;
        return;
      }
      case "call": {
        if (["DATE", "TODAY", "EDATE", "EOMONTH", "WORKDAY", "WORKDAY.INTL", "DATEVALUE"].includes(n.name)) return { nf: "date" };
        if (n.name === "NOW") return { nf: "datetime" };
        if (n.name === "TIME" || n.name === "TIMEVALUE") return { nf: "time" };
        if (["PMT", "PV", "FV", "IPMT", "PPMT"].includes(n.name)) return go(n.args[n.name === "PMT" ? 2 : n.name === "PV" || n.name === "FV" ? 3 : 3]) ?? { nf: "number", dp: 2 };
        if (["IRR", "XIRR", "RATE"].includes(n.name)) return { nf: "percent", dp: 2 };
        if (["SUM", "AVERAGE", "MIN", "MAX", "MEDIAN", "ABS", "ROUND", "ROUNDUP", "ROUNDDOWN", "LARGE", "SMALL", "SUMIFS", "AVERAGEIFS", "MAXIFS", "MINIFS", "FILTER", "SORT", "UNIQUE", "INDEX", "IFERROR", "IFNA", "STDEV", "NPV", "OFFSET", "MODE", "TAKE", "DROP"].includes(n.name)) return go(n.args[0]);
        if (n.name === "IF") return go(n.args[1]) ?? go(n.args[2]);
        if (n.name === "SUMIF" || n.name === "AVERAGEIF") return go(n.args[2] ?? n.args[0]);
        if (n.name === "SUBTOTAL") return go(n.args[1]);
        if (n.name === "XLOOKUP" || n.name === "LOOKUP") return go(n.args[2]);
        if (n.name === "VLOOKUP" && n.args[1]?.t === "ref" && n.args[2]?.t === "num") {
          const ref = { ...n.args[1].ref }, c = (ref.c1 ?? 0) + n.args[2].v - 1;
          return go({ t: "ref", ref: { ...ref, c1: c, c2: c } });
        }
        if (n.name === "LET") return go(n.args[n.args.length - 1]);
      }
    }
  }
}

class Context implements Ctx {
  constructor(private e: Engine, public s: State, public r: number, public c: number, public scope: Record<string, V>) {}
  eval(n: Node, scope?: Record<string, V>): V {
    return this.e.run(n, scope ? new Context(this.e, this.s, this.r, this.c, { ...this.scope, ...scope }) : this);
  }
  area(r1: number, c1: number, r2: number, c2: number, like?: Area): Area {
    if (r2 >= MAX_ROWS || c2 >= MAX_COLS) throw REF;
    return new Range(this.e, like instanceof Range ? like.s : this.s, r1, c1, r2, c2);
  }
  refFromText(text: string): V {
    const ast = parse("=" + text);
    return ast?.t === "ref" ? this.e.range(this.s, ast.ref) : REF;
  }
  private at = (a: Area) => (a as Range).s.sheet.cells.get(keyOf(a.r1, a.c1))?.f;
  isFormula(a: Area) { return this.at(a) !== undefined; }
  formulaText(a: Area) { return this.at(a) ?? null; }
}

function binary(op: string, a: Scalar, b: Scalar): Scalar {
  switch (op) {
    case "+": return tidy(num(a) + num(b), num(a), num(b));
    case "-": return tidy(num(a) - num(b), num(a), num(b));
    case "*": return num(a) * num(b);
    case "/": { const d = num(b), x = num(a); return d ? x / d : DIV0; }
    case "^": return power(num(a), num(b));
    case "&": return str(a) + str(b);
    case "=": return compare(a, b) === 0;
    case "<>": return compare(a, b) !== 0;
    case "<": return compare(a, b) < 0;
    case ">": return compare(a, b) > 0;
    case "<=": return compare(a, b) <= 0;
    default: return compare(a, b) >= 0;
  }
}
/** Like Excel, treats a result that is only rounding noise as zero: 0.3-0.2-0.1. */
const tidy = (x: number, a: number, b: number) => (x !== 0 && Math.abs(x) < Math.max(Math.abs(a), Math.abs(b)) * 1e-15 * 4 ? 0 : x);

/** Whether a formula could produce more than one cell. Errs on the side of yes. */
function mayFill(n: Node): boolean {
  switch (n.t) {
    case "ref": return !n.ref.single;
    case "arr": case "spill": case "range": case "name": case "apply": return true;
    case "neg": case "pos": case "pct": return mayFill(n.a);
    case "bin": return mayFill(n.a) || mayFill(n.b);
    case "call": {
      const fn = FUNCS.get(n.name);
      if (!fn) return false;
      if (fn.k === "eager") return !fn.agg;
      return fn.k === "scalar" ? n.args.some(mayFill) : n.name === "LET" || n.args.some(mayFill);
    }
    default: return false;
  }
}

export { bool, mat };
