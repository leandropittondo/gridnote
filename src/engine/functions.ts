import * as formulajs from "@formulajs/formulajs";
import type { Node } from "./parser.ts";
import {
  Area, CALC, CIRC, DIV0, Err, Lambda, type Matrix, NA, NAME, NUM, REF, type Scalar, SPILL, type V, VALUE, errOf,
} from "./values.ts";
import { colName, quoteSheet } from "./refs.ts";
import { DAYS, MONTHS, general, grouped, locale, nowSerial, parseDateTime, roundTo, serial, textFormat, textToNumber, toDate } from "./format.ts";

/** What a function can ask of the evaluator. */
export interface Ctx {
  r: number; c: number;
  eval(n: Node, scope?: Record<string, V>): V;
  area(r1: number, c1: number, r2: number, c2: number, like?: Area): Area;
  refFromText(text: string): V;
  isFormula(a: Area): boolean;
  formulaText(a: Area): string | null;
}

type Fn =
  | { k: "scalar"; f: (a: any[], ctx: Ctx) => Scalar }
  | { k: "eager"; f: (a: V[], ctx: Ctx) => V; agg: boolean }
  | { k: "lazy"; f: (a: Node[], ctx: Ctx) => V };
export const FUNCS = new Map<string, Fn>();

/** One value in, one value out. Given a range, it runs for each cell and spills. */
const S = (names: string, f: (a: any[], ctx: Ctx) => Scalar) => names.split(" ").forEach((n) => FUNCS.set(n, { k: "scalar", f }));
/** Takes ranges whole and returns a single value. */
const A = (names: string, f: (a: V[], ctx: Ctx) => V) => names.split(" ").forEach((n) => FUNCS.set(n, { k: "eager", f, agg: true }));
/** Takes ranges whole and may return an array. */
const M = (names: string, f: (a: V[], ctx: Ctx) => V) => names.split(" ").forEach((n) => FUNCS.set(n, { k: "eager", f, agg: false }));
/** Decides for itself which arguments to evaluate. */
const L = (names: string, f: (a: Node[], ctx: Ctx) => V) => names.split(" ").forEach((n) => FUNCS.set(n, { k: "lazy", f }));

// Coercion. These throw an Err, which the evaluator turns into the call's result.

export function num(v: V, dflt?: number): number {
  if (v === undefined && dflt !== undefined) return dflt;
  v = one(v);
  if (typeof v === "number") return v;
  if (v === null || v === undefined) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Err) throw v;
  const n = textToNumber(v);
  if (Number.isNaN(n)) throw VALUE;
  return n;
}
export function str(v: V, dflt = ""): string {
  v = one(v);
  if (v === undefined) return dflt;
  if (v === null) return "";
  if (v instanceof Err) throw v;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return typeof v === "number" ? general(v) : v;
}
export function bool(v: V, dflt = false): boolean {
  v = one(v);
  if (v === undefined) return dflt;
  if (v === null) return false;
  if (v instanceof Err) throw v;
  if (typeof v === "string") {
    if (/^true$/i.test(v)) return true;
    if (/^false$/i.test(v)) return false;
    throw VALUE;
  }
  return !!v;
}
/** A single value from anything: the top left cell of an array. */
export function one(v: V): Scalar | undefined {
  if (v instanceof Area) return v.mat()[0]?.[0] ?? null;
  if (Array.isArray(v)) return v[0]?.[0] ?? null;
  if (v instanceof Lambda) throw CALC;
  return v;
}
export function mat(v: V): Matrix {
  if (v instanceof Area) return v.mat();
  if (Array.isArray(v)) return v;
  if (v instanceof Lambda) throw CALC;
  return [[v ?? null]];
}
const lam = (v: V): Lambda => { if (v instanceof Lambda) return v; throw VALUE; };
const isMulti = (v: V) => v instanceof Area || Array.isArray(v);
const flat = (v: V): Scalar[] => mat(v).flat();
const guard = (v: Scalar): Scalar => { if (v instanceof Err) throw v; return v; };
const finite = (n: number) => { if (!Number.isFinite(n)) throw NUM; return n; };
const whole = (v: V, dflt?: number) => Math.trunc(num(v, dflt));

/** Runs f over every combination of cells, stretching single rows and columns to fit. */
export function broadcast(args: V[], f: (a: (Scalar | undefined)[]) => Scalar): V {
  if (!args.some(isMulti)) return f(args as Scalar[]);
  const ms = args.map((a) => (isMulti(a) ? mat(a) : null));
  const h = Math.max(...ms.map((m) => m?.length ?? 1)), w = Math.max(...ms.map((m) => m?.[0]?.length ?? 1));
  if (h === 1 && w === 1) return f(args.map((a, i) => (ms[i] ? ms[i]![0]?.[0] ?? null : (a as Scalar))));
  const out: Matrix = [];
  for (let r = 0; r < h; r++) {
    const row: Scalar[] = [];
    for (let c = 0; c < w; c++) {
      row.push(f(args.map((a, i) => {
        const m = ms[i];
        if (!m) return a as Scalar;
        const x = m[m.length === 1 ? 0 : r]?.[m[0].length === 1 ? 0 : c];
        return x === undefined ? NA : x;
      })));
    }
    out.push(row);
  }
  return out;
}

/** Order used by comparisons and sorting: numbers, then text, then booleans. */
export function compare(a: Scalar, b: Scalar): number {
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const rank = (v: Scalar) => (typeof v === "number" ? 0 : typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : 3);
  const d = rank(a) - rank(b);
  if (d) return d;
  if (typeof a === "string") {
    const x = a.toLowerCase(), y = (b as string).toLowerCase();
    return x === y ? 0 : x.localeCompare(y) || (x < y ? -1 : 1);
  }
  return a === b ? 0 : (a as number) < (b as number) ? -1 : 1;
}
/** For sorting whole lists: blanks always go last. */
const sortCompare = (a: Scalar, b: Scalar, dir: number) =>
  a === null || a === "" ? (b === null || b === "" ? 0 : 1) : b === null || b === "" ? -1 : dir * compare(a, b);

const wildcard = (p: string) =>
  new RegExp("^" + p.replace(/~([*?~])|([*?])|([\\^$.|+()[\]{}])/g, (_, esc, wild, sp) => (esc ? "\\" + esc : wild ? (wild === "*" ? "[\\s\\S]*" : "[\\s\\S]") : "\\" + sp)) + "$", "i");
const hasWild = (s: string) => /[*?~]/.test(s);

/** The test behind SUMIF and friends: 5, ">5", "<>done", "a*". */
export function criterion(crit: V): (v: Scalar) => boolean {
  const c = one(crit) ?? null;
  if (c instanceof Err) return (v) => v instanceof Err && v.code === c.code;
  if (typeof c === "number" || typeof c === "boolean") return (v) => v === c || (typeof v === "string" && typeof c === "number" && v.trim() !== "" && +v === c);
  if (c === null) return (v) => v === 0;
  const [, op = "", rest] = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(c)!;
  const n = rest.trim() === "" ? NaN : textToNumber(rest);
  if (op === "" || op === "=" || op === "<>") {
    let eq: (v: Scalar) => boolean;
    if (rest === "") eq = op === "" ? (v) => v === null || v === "" : (v) => v === null;
    else if (!Number.isNaN(n)) eq = (v) => v === n || (typeof v === "string" && textToNumber(v) === n);
    else if (/^(true|false)$/i.test(rest)) eq = (v) => v === (rest.toLowerCase() === "true");
    else { const re = wildcard(rest); eq = (v) => typeof v === "string" && re.test(v); }
    return op === "<>" ? (v) => !eq(v) : eq;
  }
  const target: Scalar = Number.isNaN(n) ? rest : n;
  return (v) => {
    if (typeof v !== typeof target) return false;
    const d = compare(v, target);
    return op === "<" ? d < 0 : op === ">" ? d > 0 : op === "<=" ? d <= 0 : d >= 0;
  };
}

/** Numbers for SUM and friends: text inside ranges is skipped, text typed as an argument is converted. */
function eachNum(args: V[], f: (n: number) => void) {
  for (const a of args) {
    if (a === undefined) continue;
    const take = (v: Scalar) => { if (typeof v === "number") f(v); else if (v instanceof Err) throw v; };
    if (a instanceof Area) a.each(take);
    else if (Array.isArray(a)) for (const row of a) row.forEach(take);
    else f(num(a));
  }
}
const nums = (args: V[]) => { const out: number[] = []; eachNum(args, (n) => out.push(n)); return out; };
const sum = (xs: number[]) => {
  // Kahan summation, so long columns of cents add up exactly.
  let s = 0, k = 0;
  for (const x of xs) { const y = x - k, t = s + y; k = t - s - y; s = t; }
  return s;
};
const mean = (xs: number[]) => { if (!xs.length) throw DIV0; return sum(xs) / xs.length; };
const variance = (xs: number[], sample: boolean) => {
  if (xs.length < (sample ? 2 : 1)) throw DIV0;
  const m = mean(xs);
  return sum(xs.map((x) => (x - m) ** 2)) / (xs.length - (sample ? 1 : 0));
};
const asc = (xs: number[]) => xs.sort((a, b) => a - b);
const percentile = (xs: number[], p: number) => {
  if (!xs.length || p < 0 || p > 1) throw NUM;
  asc(xs);
  const i = p * (xs.length - 1), lo = Math.floor(i);
  return xs[lo] + (i - lo) * ((xs[lo + 1] ?? xs[lo]) - xs[lo]);
};
const maxOf = (xs: number[]) => xs.reduce((a, b) => (b > a ? b : a), xs[0] ?? 0);
const minOf = (xs: number[]) => xs.reduce((a, b) => (b < a ? b : a), xs[0] ?? 0);
const mode = (xs: number[]) => {
  const count = new Map<number, number>();
  xs.forEach((x) => count.set(x, (count.get(x) ?? 0) + 1));
  let best = NaN, n = 1;
  for (const [x, k] of count) if (k > n) [best, n] = [x, k];
  if (Number.isNaN(best)) throw NA;
  return best;
};

// Math

A("SUM", (a) => sum(nums(a)));
A("PRODUCT", (a) => { const x = nums(a); return x.length ? x.reduce((p, n) => p * n, 1) : 0; });
A("SUMSQ", (a) => sum(nums(a).map((x) => x * x)));
S("ABS", ([x]) => Math.abs(num(x)));
S("SIGN", ([x]) => Math.sign(num(x)));
S("SQRT", ([x]) => finite(Math.sqrt(num(x))));
S("EXP", ([x]) => finite(Math.exp(num(x))));
const logOf = (x: number, base?: number) => {
  if (x <= 0) throw NUM;
  return base === undefined ? Math.log(x) : base === 10 ? Math.log10(x) : base === 2 ? Math.log2(x) : Math.log(x) / Math.log(base);
};
S("LN", ([x]) => logOf(num(x)));
S("LOG", ([x, b]) => finite(logOf(num(x), num(b, 10))));
S("LOG10", ([x]) => logOf(num(x), 10));
export const power = (a: number, b: number) => {
  if (a === 0 && b === 0) throw NUM;
  if (a === 0 && b < 0) throw DIV0;
  return finite(a ** b);
};
S("POWER POW", ([a, b]) => power(num(a), num(b)));
S("MOD", ([a, b]) => { const x = num(a), y = num(b); if (!y) throw DIV0; const m = +(x - y * Math.floor(x / y)).toPrecision(15); return m === y ? 0 : m; });
S("QUOTIENT", ([a, b]) => { if (!num(b)) throw DIV0; return Math.trunc(num(a) / num(b)); });
S("INT", ([x]) => Math.floor(+num(x).toPrecision(15)));
const away = (x: number, dp: number, up: boolean) => {
  const f = 10 ** dp, y = +(Math.abs(x) * f).toPrecision(15);
  return (Math.sign(x) * (up ? Math.ceil(y) : Math.floor(y))) / f || 0;
};
S("TRUNC ROUNDDOWN", ([x, d]) => away(num(x), whole(d, 0), false));
S("ROUNDUP", ([x, d]) => away(num(x), whole(d, 0), true));
S("ROUND", ([x, d]) => roundTo(num(x), whole(d, 0)));
S("MROUND", ([x, m]) => { const n = num(x), k = num(m); if (!k) return 0; if (n * k < 0) throw NUM; return +(Math.round(+(n / k).toPrecision(15)) * k).toPrecision(15); });
const step = (f: (x: number) => number) => ([x, s]: any[]) => {
  const n = num(x), k = Math.abs(num(s, 1));
  return k ? +(f(+(n / k).toPrecision(15)) * k).toPrecision(15) || 0 : 0;
};
S("CEILING CEILING.MATH CEILING.PRECISE ISO.CEILING", step(Math.ceil));
S("FLOOR FLOOR.MATH FLOOR.PRECISE", step(Math.floor));
const toParity = (x: number, odd: number) => { let n = Math.ceil(Math.abs(x)); if (n % 2 !== odd) n++; return x < 0 ? -n : n; };
S("EVEN", ([x]) => toParity(num(x), 0));
S("ODD", ([x]) => toParity(num(x), 1));
S("PI", () => Math.PI);
for (const f of ["sin", "cos", "tan", "asin", "acos", "atan", "sinh", "cosh", "tanh", "asinh", "acosh", "atanh"] as const) S(f.toUpperCase(), ([x]) => finite(Math[f](num(x))));
S("ATAN2", ([x, y]) => { if (!num(x) && !num(y)) throw DIV0; return Math.atan2(num(y), num(x)); });
S("DEGREES", ([x]) => (num(x) * 180) / Math.PI);
S("RADIANS", ([x]) => (num(x) * Math.PI) / 180);
S("RAND", () => Math.random());
const between = (lo: number, hi: number) => { lo = Math.ceil(lo); hi = Math.floor(hi); if (hi < lo) throw NUM; return lo + Math.floor(Math.random() * (hi - lo + 1)); };
S("RANDBETWEEN", ([a, b]) => between(num(a), num(b)));
const grid = (h: number, w: number, f: (r: number, c: number) => Scalar): Matrix => {
  if (h < 1 || w < 1) throw CALC;
  if (h * w > 1_000_000) throw NUM;
  return Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => f(r, c)));
};
M("RANDARRAY", ([h, w, lo, hi, int]) => {
  const a = num(lo, 0), b = num(hi, 1), i = bool(int);
  return grid(whole(h, 1), whole(w, 1), () => (i ? between(a, b) : a + Math.random() * (b - a)));
});
M("SEQUENCE", ([h, w, start, by]) => {
  const cols = whole(w, 1), s = num(start, 1), d = num(by, 1);
  return grid(whole(h, 1), cols, (r, c) => +(s + d * (r * cols + c)).toPrecision(15));
});
const fact = (n: number) => { if (n < 0) throw NUM; let p = 1; for (let i = 2; i <= n; i++) p *= i; return finite(p); };
S("FACT", ([n]) => fact(whole(n)));
S("COMBIN", ([n, k]) => {
  const a = whole(n), b = whole(k);
  if (b < 0 || a < b) throw NUM;
  let p = 1;
  for (let i = 1; i <= b; i++) p = (p * (a - b + i)) / i;
  return Math.round(finite(p));
});
S("PERMUT", ([n, k]) => { const a = whole(n), b = whole(k); if (b < 0 || a < b) throw NUM; let p = 1; for (let i = 0; i < b; i++) p *= a - i; return finite(p); });
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
A("GCD", (a) => nums(a).map((x) => Math.trunc(Math.abs(x))).reduce(gcd, 0));
A("LCM", (a) => nums(a).map((x) => Math.trunc(Math.abs(x))).reduce((x, y) => (x && y ? (x / gcd(x, y)) * y : 0), 1));
A("SUMPRODUCT", (a) => {
  const ms = a.map(mat);
  if (ms.some((m) => m.length !== ms[0].length || m[0].length !== ms[0][0].length)) throw VALUE;
  let s = 0;
  ms[0].forEach((row, r) => row.forEach((_, c) => {
    s += ms.reduce((p, m) => { const v = guard(m[r][c]); return p * (typeof v === "number" ? v : ms.length === 1 && v === true ? 1 : 0); }, 1);
  }));
  return s;
});
M("MMULT", ([x, y]) => {
  const a = mat(x), b = mat(y);
  if (a[0].length !== b.length) throw VALUE;
  return grid(a.length, b[0].length, (r, c) => b.reduce((s, row, k) => s + num(a[r][k]) * num(row[c]), 0));
});
const elimination = (v: V) => {
  const a = mat(v).map((r) => r.map((x) => num(x))), n = a.length;
  if (a[0].length !== n) throw VALUE;
  const inv = a.map((_, r) => a.map((_, c) => (r === c ? 1 : 0)));
  let det = 1;
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
    if (Math.abs(a[p][i]) < 1e-14) return { det: 0, inv: null };
    if (p !== i) { [a[p], a[i]] = [a[i], a[p]]; [inv[p], inv[i]] = [inv[i], inv[p]]; det = -det; }
    const d = a[i][i];
    det *= d;
    for (let c = 0; c < n; c++) { a[i][c] /= d; inv[i][c] /= d; }
    for (let r = 0; r < n; r++) if (r !== i && a[r][i]) {
      const f = a[r][i];
      for (let c = 0; c < n; c++) { a[r][c] -= f * a[i][c]; inv[r][c] -= f * inv[i][c]; }
    }
  }
  return { det, inv };
};
A("MDETERM", ([x]) => +elimination(x).det.toPrecision(14));
M("MINVERSE", ([x]) => { const { inv } = elimination(x); if (!inv) throw NUM; return inv; });

// Conditional totals

type Pair = [Matrix, (v: Scalar) => boolean];
function matching(pairs: V[], visit: (r: number, c: number) => void, shape?: Matrix) {
  const tests: Pair[] = [];
  for (let i = 0; i + 1 < pairs.length; i += 2) tests.push([mat(pairs[i]), criterion(pairs[i + 1])]);
  const first = tests[0]?.[0];
  if (!first) throw VALUE;
  if ([...tests.map((t) => t[0]), ...(shape ? [shape] : [])].some((m) => m.length !== first.length || m[0]?.length !== first[0]?.length)) throw VALUE;
  first.forEach((row, r) => row.forEach((_, c) => { if (tests.every(([m, t]) => t(m[r][c]))) visit(r, c); }));
}
const pick = (values: V, pairs: V[]) => {
  const m = mat(values), out: number[] = [];
  matching(pairs, (r, c) => { const v = guard(m[r][c]); if (typeof v === "number") out.push(v); }, m);
  return out;
};
const lift = (from: number, f: (a: V[]) => V) => (a: V[]): V => {
  // A list of criteria gives a list of results: =SUMIF(A:A, UNIQUE(A:A), B:B)
  const at = a.findIndex((v, i) => i >= from && (i - from) % 2 === 0 && isMulti(v) && (mat(v).length > 1 || mat(v)[0]?.length > 1));
  return at < 0 ? f(a) : broadcast([a[at]], ([x]) => { try { return one(lift(from, f)(a.with(at, x))) ?? null; } catch (e) { if (e instanceof Err) return e; throw e; } });
};
/** SUMIF's result range takes its size from the first range, whatever was typed. */
const sumRange = (range: V, other: V, ctx: Ctx): V =>
  other === undefined ? range : range instanceof Area && other instanceof Area
    ? ctx.area(other.r1, other.c1, other.r1 + range.r2 - range.r1, other.c1 + range.c2 - range.c1, other) : other;
const oneIf = (names: string, f: (xs: number[]) => number) => FUNCS.set(names, { k: "eager", agg: false, f: (a, ctx) => {
  const vals = sumRange(a[0], a[2], ctx);
  return broadcastCrit(a[1], (c) => f(pick(vals, [a[0], c])));
} });
const broadcastCrit = (crit: V, f: (c: V) => V): V => lift(0, ([c]) => f(c))([crit]);
oneIf("SUMIF", sum);
oneIf("AVERAGEIF", mean);
M("COUNTIF", (a) => broadcastCrit(a[1], (c) => { let n = 0; matching([a[0], c], () => n++); return n; }));
M("SUMIFS", lift(2, (a) => sum(pick(a[0], a.slice(1)))));
M("AVERAGEIFS", lift(2, (a) => mean(pick(a[0], a.slice(1)))));
M("MAXIFS", lift(2, (a) => maxOf(pick(a[0], a.slice(1)))));
M("MINIFS", lift(2, (a) => minOf(pick(a[0], a.slice(1)))));
M("COUNTIFS", lift(1, (a) => { let n = 0; matching(a, () => n++); return n; }));

// Statistics

A("AVERAGE", (a) => mean(nums(a)));
const loose = (a: V[]) => a.flatMap(flat).flatMap((v) => (guard(v) === null ? [] : [typeof v === "number" ? v : v === true ? 1 : 0]));
A("AVERAGEA", (a) => mean(loose(a)));
A("MAX", (a) => maxOf(nums(a)));
A("MIN", (a) => minOf(nums(a)));
A("MAXA", (a) => maxOf(loose(a)));
A("MINA", (a) => minOf(loose(a)));
const each = (args: V[], f: (v: Scalar) => void) => args.forEach((a) => (a instanceof Area ? a.each(f) : flat(a).forEach(f)));
A("COUNT", (a) => { let n = 0; each(a, (v) => { if (typeof v === "number") n++; }); return n; });
A("COUNTA", (a) => { let n = 0; each(a, (v) => { if (v !== null) n++; }); return n; });
A("COUNTBLANK", (a) => a.flatMap(flat).filter((v) => v === null || v === "").length);
A("COUNTUNIQUE", (a) => { const s = new Set<string>(); each(a, (v) => { if (v !== null) s.add(ident(v)); }); return s.size; });
A("MEDIAN", (a) => percentile(nums(a), 0.5));
A("MODE MODE.SNGL", (a) => mode(nums(a)));
A("VAR VAR.S", (a) => variance(nums(a), true));
A("VARP VAR.P", (a) => variance(nums(a), false));
A("STDEV STDEV.S", (a) => Math.sqrt(variance(nums(a), true)));
A("STDEVP STDEV.P", (a) => Math.sqrt(variance(nums(a), false)));
const nth = (large: boolean) => ([xs, k]: V[]) => {
  const s = asc(nums([xs]));
  return broadcast([k], ([i]) => { const n = Math.ceil(num(i)); return n < 1 || n > s.length ? NUM : s[large ? s.length - n : n - 1]; });
};
M("LARGE", nth(true));
M("SMALL", nth(false));
M("PERCENTILE PERCENTILE.INC", ([xs, p]) => { const s = nums([xs]); return broadcast([p], ([q]) => percentile(s, num(q))); });
M("QUARTILE QUARTILE.INC", ([xs, q]) => { const s = nums([xs]); return broadcast([q], ([k]) => percentile(s, whole(k) / 4)); });
const rank = (avg: boolean) => ([x, xs, up]: V[]) => {
  const s = nums([xs]), asc = bool(up);
  return broadcast([x], ([v]) => {
    const n = num(v), same = s.filter((y) => y === n).length;
    return same ? 1 + s.filter((y) => (asc ? y < n : y > n)).length + (avg ? (same - 1) / 2 : 0) : NA;
  });
};
M("RANK RANK.EQ", rank(false));
M("RANK.AVG", rank(true));
A("SUBTOTAL", ([k, ...a]) => subtotal(whole(k) % 100, a));
A("AGGREGATE", ([k, opt, ...a]) => subtotal(whole(k), [2, 3, 6, 7].includes(whole(opt)) ? a.map((v) => (isMulti(v) ? [flat(v).filter((x) => !(x instanceof Err))] : v)) : a));
function subtotal(k: number, a: V[]): V {
  const name = ["AVERAGE", "COUNT", "COUNTA", "MAX", "MIN", "PRODUCT", "STDEV.S", "STDEV.P", "SUM", "VAR.S", "VAR.P", "MEDIAN", "MODE.SNGL", "LARGE", "SMALL", "PERCENTILE.INC", "QUARTILE.INC"][k - 1];
  if (!name) throw VALUE;
  return (FUNCS.get(name) as unknown as { f: (a: V[]) => V }).f(a);
}
const paired = (y: V, x: V): [number[], number[]] => {
  const a = flat(y), b = flat(x);
  if (a.length !== b.length) throw NA;
  const keep = a.map((_, i) => i).filter((i) => typeof guard(a[i]) === "number" && typeof guard(b[i]) === "number");
  return [keep.map((i) => a[i] as number), keep.map((i) => b[i] as number)];
};
const fit = (y: V, x: V) => {
  const [ys, xs] = paired(y, x), my = mean(ys), mx = mean(xs);
  const sxy = sum(xs.map((v, i) => (v - mx) * (ys[i] - my))), sxx = sum(xs.map((v) => (v - mx) ** 2)), syy = sum(ys.map((v) => (v - my) ** 2));
  if (!sxx) throw DIV0;
  return { slope: sxy / sxx, at0: my - (sxy / sxx) * mx, r: syy ? sxy / Math.sqrt(sxx * syy) : NaN };
};
const corr = ([y, x]: V[]) => { const { r } = fit(y, x); if (Number.isNaN(r)) throw DIV0; return r; };
A("CORREL PEARSON", corr);
A("RSQ", (a) => corr(a) ** 2);
A("SLOPE", ([y, x]) => fit(y, x).slope);
A("INTERCEPT", ([y, x]) => fit(y, x).at0);
M("FORECAST FORECAST.LINEAR", ([v, y, x]) => { const { slope, at0 } = fit(y, x); return broadcast([v], ([n]) => at0 + slope * num(n)); });

// Database functions: a table with headers, a column, and a criteria block

const database = (names: string, f: (vals: Scalar[]) => Scalar) => A(names, ([db, field, crit]) => {
  const d = mat(db), c = mat(crit), heads = d[0].map((h) => str(h).toLowerCase());
  const k = one(field);
  const col = typeof k === "number" ? k - 1 : heads.indexOf(str(k).toLowerCase());
  if (col < 0 || col >= heads.length) throw VALUE;
  const alts = c.slice(1).map((row) => row.flatMap((v, i) => (v === null ? [] : [[heads.indexOf(str(c[0][i]).toLowerCase()), criterion(v)] as const])));
  return f(d.slice(1).filter((row) => alts.some((tests) => tests.every(([i, t]) => i >= 0 && t(row[i])))).map((row) => row[col]));
});
const dnums = (f: (xs: number[]) => number) => (v: Scalar[]) => f(nums([[v]]));
database("DSUM", dnums(sum)); database("DAVERAGE", dnums(mean)); database("DMAX", dnums(maxOf)); database("DMIN", dnums(minOf));
database("DCOUNT", (v) => v.filter((x) => typeof x === "number").length); database("DCOUNTA", (v) => v.filter((x) => x !== null).length);
database("DPRODUCT", dnums((x) => x.reduce((a, b) => a * b, 1)));
database("DGET", (v) => { if (!v.length) throw VALUE; if (v.length > 1) throw NUM; return v[0]; });
database("DSTDEV", dnums((x) => Math.sqrt(variance(x, true)))); database("DVAR", dnums((x) => variance(x, true)));

// Logic

const branch = (n: Node | undefined, ctx: Ctx, dflt: V): V => (!n ? dflt : n.t === "empty" ? 0 : ctx.eval(n));
L("IF", (a, ctx) => {
  if (a.length < 2) throw VALUE;
  const test = ctx.eval(a[0]);
  if (isMulti(test) && (mat(test).length > 1 || mat(test)[0]?.length > 1)) {
    return broadcast([test, branch(a[1], ctx, true), branch(a[2], ctx, false)], ([t, x, y]) => (t instanceof Err ? t : (bool(t) ? x : y) ?? null));
  }
  return bool(test) ? branch(a[1], ctx, true) : branch(a[2], ctx, false);
});
L("IFS", (a, ctx) => {
  for (let i = 0; i + 1 < a.length; i += 2) if (bool(ctx.eval(a[i]))) return ctx.eval(a[i + 1]);
  throw NA;
});
L("SWITCH", (a, ctx) => {
  const v = guard(one(ctx.eval(a[0])) ?? null);
  let i = 1;
  for (; i + 1 < a.length; i += 2) if (compare(v, guard(one(ctx.eval(a[i])) ?? null)) === 0) return ctx.eval(a[i + 1]);
  if (i < a.length) return ctx.eval(a[i]);
  throw NA;
});
L("CHOOSE", (a, ctx) => { const i = whole(ctx.eval(a[0])); if (i < 1 || i >= a.length) throw VALUE; return ctx.eval(a[i]); });
const fallback = (test: (e: Err) => boolean) => (a: Node[], ctx: Ctx): V => {
  const v = ctx.eval(a[0]);
  const alt = () => (a[1] ? branch(a[1], ctx, null) : null);
  if (v instanceof Err) return test(v) ? alt() : v;
  if (!isMulti(v) || !mat(v).some((r) => r.some((x) => x instanceof Err && test(x)))) return v;
  const y = alt();
  return broadcast([v, y], ([x, z]) => (x instanceof Err && test(x) ? z ?? null : x ?? null));
};
L("IFERROR", fallback(() => true));
L("IFNA", fallback((e) => e.code === "#N/A"));
const truths = (a: V[]) => {
  const out: boolean[] = [];
  for (const v of a) {
    if (isMulti(v)) flat(v).forEach((x) => { guard(x); if (typeof x === "boolean" || typeof x === "number") out.push(!!x); });
    else out.push(bool(v));
  }
  if (!out.length) throw VALUE;
  return out;
};
A("AND", (a) => truths(a).every(Boolean));
A("OR", (a) => truths(a).some(Boolean));
A("XOR", (a) => truths(a).filter(Boolean).length % 2 === 1);
S("NOT", ([x]) => !bool(x));
S("TRUE", () => true);
S("FALSE", () => false);
const paramName = (n: Node) => { if (n.t !== "name") throw NAME; return n.v; };
L("LET", (a, ctx) => {
  if (a.length % 2 === 0) throw VALUE;
  let scope: Record<string, V> = {};
  for (let i = 0; i + 1 < a.length; i += 2) scope = { ...scope, [paramName(a[i])]: ctx.eval(a[i + 1], scope) };
  return ctx.eval(a[a.length - 1], scope);
});
L("LAMBDA", (a, ctx) => {
  if (!a.length) throw VALUE;
  const names = a.slice(0, -1).map(paramName), body = a[a.length - 1];
  return new Lambda(names.length, (vals) => {
    if (vals.length > names.length) throw VALUE;
    return ctx.eval(body, Object.fromEntries(names.map((n, i) => [n, vals[i]])));
  });
});
const cell = (v: V): Scalar => one(v) ?? null;
M("MAP", (a) => { const f = lam(a[a.length - 1]); return broadcast(a.slice(0, -1).map(mat), (xs) => cell(f.call(xs))); });
M("REDUCE", ([init, xs, f]) => flat(xs).reduce<V>((acc, x) => lam(f).call([acc, x]), init ?? null));
M("SCAN", ([init, xs, f]) => { let acc: V = init ?? null; return mat(xs).map((row) => row.map((x) => cell((acc = lam(f).call([acc, x]))))); });
M("BYROW", ([xs, f]) => mat(xs).map((row) => [cell(lam(f).call([[row]]))]));
M("BYCOL", ([xs, f]) => [transpose(mat(xs)).map((col) => cell(lam(f).call([col.map((x) => [x])])))]);
M("MAKEARRAY", ([h, w, f]) => grid(whole(h), whole(w), (r, c) => cell(lam(f).call([r + 1, c + 1]))));

// Lookup

const transpose = (m: Matrix): Matrix => (m[0] ?? []).map((_, c) => m.map((row) => row[c]));
const matchExact = (v: Scalar, wild: boolean): ((x: Scalar) => boolean) => {
  if (wild && typeof v === "string" && hasWild(v)) { const re = wildcard(v); return (x) => typeof x === "string" && re.test(x); }
  return (x) => x !== null && !(x instanceof Err) && typeof x === typeof v && compare(x, v) === 0;
};
/** Index of the last value <= v in a sorted list. */
const lastBelow = (v: Scalar, xs: Scalar[]) => {
  let at = -1;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] === null || typeof xs[i] !== typeof v) continue;
    if (compare(xs[i], v) <= 0) at = i; else break;
  }
  return at;
};
function find(v: Scalar, xs: Scalar[], mode: number, search = 1): number {
  guard(v);
  if (v === null) v = 0;
  const test = matchExact(v, mode === 2);
  const at = search < 0 ? xs.findLastIndex(test) : xs.findIndex(test);
  if (at >= 0 || (mode !== 1 && mode !== -1)) return at;
  let best = -1;
  xs.forEach((x, i) => {
    if (x === null || x instanceof Err || typeof x !== typeof v || compare(x, v) * mode < 0) return;
    if (best < 0 || compare(x, xs[best]) * mode < 0) best = i;
  });
  return best;
}
const vector = (v: V): Scalar[] => { const m = mat(v); if (m.length > 1 && m[0].length > 1) throw VALUE; return m.flat(); };
const table = (flip: boolean) => ([v, t, k, approx]: V[]) => {
  const m = flip ? transpose(mat(t)) : mat(t), keys = m.map((r) => r[0]), near = bool(approx, true);
  return broadcast([v, k], ([x, col]) => {
    const i = guard((x ?? null) as Scalar) === undefined ? -1 : near ? lastBelow(x ?? 0, keys) : find(x ?? null, keys, 2);
    const c = whole(col);
    if (c < 1) return VALUE;
    if (c > (m[0]?.length ?? 0)) return REF;
    return i < 0 ? NA : m[i][c - 1];
  });
};
M("VLOOKUP", table(false));
M("HLOOKUP", table(true));
M("MATCH", ([v, xs, mode]) => {
  const list = vector(xs), k = mode === undefined ? 1 : num(mode);
  return broadcast([v], ([x]) => {
    guard(x ?? null);
    const i = k === 0 ? find(x ?? null, list, 2) : k > 0 ? lastBelow(x ?? 0, list) : find(x ?? null, list, 1);
    return i < 0 ? NA : i + 1;
  });
});
M("XMATCH", ([v, xs, mode, search]) => { const list = vector(xs); return broadcast([v], ([x]) => { const i = find(x ?? null, list, num(mode, 0), num(search, 1)); return i < 0 ? NA : i + 1; }); });
M("XLOOKUP", ([v, keys, vals, missing, mode, search]) => {
  const list = vector(keys), m = mat(vals), across = mat(keys).length === 1 && list.length > 1;
  const src = across ? transpose(m) : m;
  if (src.length !== list.length) throw VALUE;
  const look = (x: Scalar) => find(x, list, num(mode, 0), num(search, 1));
  const none = (): V => (missing === undefined ? NA : missing);
  if (isMulti(v) && flat(v).length > 1) return broadcast([v], ([x]) => { const i = look(x ?? null); return i < 0 ? cell(none()) : src[i][0]; });
  const i = look(cell(v));
  if (i < 0) return none();
  return across ? src[i].map((x) => [x]) : [src[i]];
});
M("LOOKUP", ([v, xs, ys]) => {
  const m = mat(xs), wide = !!m[0] && m[0].length > m.length;
  const keys = ys !== undefined || m.length === 1 || m[0].length === 1 ? m.flat() : wide ? m[0] : m.map((r) => r[0]);
  const vals = ys !== undefined ? flat(ys) : m.length === 1 || m[0].length === 1 ? keys : wide ? m[m.length - 1] : m.map((r) => r[r.length - 1]);
  return broadcast([v], ([x]) => { const i = lastBelow(x ?? 0, keys); return i < 0 ? NA : vals[i] ?? NA; });
});
M("INDEX", ([v, r, c], ctx) => {
  const area = v instanceof Area ? v : null;
  const m = area ? null : mat(v);
  const h = area ? area.r2 - area.r1 + 1 : m!.length, w = area ? area.c2 - area.c1 + 1 : m![0].length;
  if (isMulti(r) && flat(r).length > 1 || isMulti(c) && flat(c).length > 1) {
    const src = mat(v);
    return broadcast([r, c ?? 1], ([i, j]) => src[whole(i) - 1]?.[whole(j) - 1] ?? (whole(i) > h || whole(j) > w ? REF : null));
  }
  let i = whole(r, 0), j = whole(c, 0);
  if (c === undefined && h === 1 && w > 1) [i, j] = [1, i];
  if (i < 0 || j < 0 || i > h || j > w) throw REF;
  if (c === undefined && w === 1) j = 1;
  const [r1, r2] = i ? [i - 1, i - 1] : [0, h - 1], [c1, c2] = j ? [j - 1, j - 1] : [0, w - 1];
  if (area) return ctx.area(area.r1 + r1, area.c1 + c1, area.r1 + r2, area.c1 + c2, area);
  return m!.slice(r1, r2 + 1).map((row) => row.slice(c1, c2 + 1));
});
const areaOf = (v: V): Area => { if (v instanceof Area) return v; throw VALUE; };
M("OFFSET", ([base, dr, dc, h, w], ctx) => {
  const a = areaOf(base), r = a.r1 + whole(dr, 0), c = a.c1 + whole(dc, 0);
  const rows = whole(h, a.r2 - a.r1 + 1), cols = whole(w, a.c2 - a.c1 + 1);
  if (r < 0 || c < 0 || rows < 1 || cols < 1) throw REF;
  return ctx.area(r, c, r + rows - 1, c + cols - 1, a);
});
M("INDIRECT", ([t], ctx) => ctx.refFromText(str(t)));
S("ADDRESS", ([r, c, abs, a1Style, sheet]) => {
  const k = whole(abs, 1), row = whole(r), col = whole(c);
  if (row < 1 || col < 1) throw VALUE;
  const prefix = sheet === undefined || sheet === null ? "" : quoteSheet(str(sheet)) + "!";
  if (!bool(a1Style, true)) return prefix + "R" + (k <= 2 ? row : `[${row}]`) + "C" + (k % 2 ? col : `[${col}]`);
  return prefix + (k % 2 ? "$" : "") + colName(col - 1) + (k <= 2 ? "$" : "") + row;
});
const span = (n: number, from: number, down: boolean): V => (n === 1 ? from + 1 : down ? grid(n, 1, (r) => from + r + 1) : grid(1, n, (_, c) => from + c + 1));
M("ROW", ([v], ctx) => { if (v === undefined) return ctx.r + 1; const a = areaOf(v); return span(a.r2 - a.r1 + 1, a.r1, true); });
M("COLUMN", ([v], ctx) => { if (v === undefined) return ctx.c + 1; const a = areaOf(v); return span(a.c2 - a.c1 + 1, a.c1, false); });
A("ROWS", ([v]) => (v instanceof Area ? v.r2 - v.r1 + 1 : mat(v).length));
A("COLUMNS", ([v]) => (v instanceof Area ? v.c2 - v.c1 + 1 : mat(v)[0].length));
M("TRANSPOSE", ([v]) => transpose(mat(v)));
S("HYPERLINK", ([url, label]) => (label === undefined ? str(url) : label));

// Arrays

const ident = (v: Scalar) => (typeof v === "string" ? "s" + v.toLowerCase() : v === null ? "" : typeof v + String(v));
const some = (m: Matrix, empty?: V): V => (m.length && m[0].length ? m : empty !== undefined ? empty : CALC);
M("FILTER", ([v, ...conds]) => {
  const m = mat(v);
  let empty: V;
  // Excel's third argument is a value for "nothing found"; Google Sheets allows more conditions.
  while (conds.length > 1 && !isMulti(conds[conds.length - 1])) empty = conds.pop();
  const tests = conds.map(mat);
  const keep = (byRow: boolean, i: number) => tests.every((t) => { const x = guard((byRow ? t[i]?.[0] : t[0]?.[i]) ?? null); return typeof x === "string" ? bool(x) : !!x; });
  if (tests.every((t) => t.length === m.length && t[0].length === 1)) return some(m.filter((_, r) => keep(true, r)), empty ?? NA);
  if (tests.every((t) => t.length === 1 && t[0].length === m[0].length)) return some(m.map((row) => row.filter((_, c) => keep(false, c))), empty ?? NA);
  throw VALUE;
});
/** 1 / -1, or TRUE / FALSE as in Google Sheets. */
const direction = (v: Scalar | undefined) => (v === undefined || v === null || v === true ? 1 : v === false ? -1 : num(v) < 0 ? -1 : 1);
const sortRows = (m: Matrix, keys: [Scalar[], number][]) =>
  m.map((row, i) => ({ row, i })).sort((a, b) => { for (const [k, d] of keys) { const x = sortCompare(k[a.i], k[b.i], d); if (x) return x; } return a.i - b.i; }).map((x) => x.row);
M("SORT", ([v, by, order, byCol, ...more]) => {
  const wide = more.length === 0 && byCol === true;
  const m = wide ? transpose(mat(v)) : mat(v);
  const specs: [V, V][] = [[by ?? 1, order]];
  if (!wide && byCol !== undefined && byCol !== false) for (const xs = [byCol, ...more]; xs.length;) specs.push([xs.shift(), xs.shift()]);
  const keys = specs.flatMap(([b, o]) => {
    if (isMulti(b) && flat(b).length === m.length && flat(b).length > 1) return [[flat(b), direction(one(o))] as [Scalar[], number]];
    const dirs = o === undefined ? [undefined] : flat(o);
    return flat(b).map((k, i) => { const c = whole(k) - 1; if (c < 0 || c >= m[0].length) throw VALUE; return [m.map((r) => r[c]), direction(dirs[i] ?? dirs[0])] as [Scalar[], number]; });
  });
  const out = sortRows(m, keys);
  return wide ? transpose(out) : out;
});
M("SORTBY", ([v, ...a]) => {
  const m = mat(v), wide = flat(a[0]).length !== m.length, src = wide ? transpose(m) : m;
  const keys: [Scalar[], number][] = [];
  for (let i = 0; i < a.length; i += 2) { if (flat(a[i]).length !== src.length) throw VALUE; keys.push([flat(a[i]), direction(one(a[i + 1]))]); }
  const out = sortRows(src, keys);
  return wide ? transpose(out) : out;
});
M("UNIQUE", ([v, byCol, once]) => {
  const m = bool(byCol) ? transpose(mat(v)) : mat(v), count = new Map<string, number>();
  const ids = m.map((r) => r.map(ident).join("\u0001"));
  ids.forEach((k) => count.set(k, (count.get(k) ?? 0) + 1));
  // Trailing blanks in an open range like A:A are not a value of their own.
  const out = m.filter((r, i) => ids.indexOf(ids[i]) === i && (!bool(once) || count.get(ids[i]) === 1) && !(v instanceof Area && r.every((x) => x === null)));
  return bool(byCol) ? transpose(out) : some(out);
});
const cut = (n: number, len: number, take: boolean): [number, number] => (take ? (n >= 0 ? [0, n] : [Math.max(0, len + n), len]) : n >= 0 ? [n, len] : [0, Math.max(0, len + n)]);
const takeDrop = (take: boolean) => ([v, r, c]: V[]) => {
  const m = mat(v), [r1, r2] = r === undefined ? [0, m.length] : cut(whole(r), m.length, take), [c1, c2] = c === undefined ? [0, m[0].length] : cut(whole(c), m[0].length, take);
  return some(m.slice(r1, r2).map((row) => row.slice(c1, c2)));
};
M("TAKE", takeDrop(true));
M("DROP", takeDrop(false));
const at = (i: number, n: number) => { const k = i < 0 ? n + i : i - 1; if (!i || k < 0 || k >= n) throw VALUE; return k; };
M("CHOOSECOLS", ([v, ...k]) => { const m = mat(v), ix = k.flatMap(flat).map((i) => at(whole(i), m[0].length)); return m.map((row) => ix.map((i) => row[i])); });
M("CHOOSEROWS", ([v, ...k]) => { const m = mat(v); return k.flatMap(flat).map((i) => m[at(whole(i), m.length)]); });
const vstack = (ms: Matrix[]) => { const w = Math.max(...ms.map((m) => m[0]?.length ?? 0)); return ms.flatMap((m) => m.map((r) => [...r, ...Array<Scalar>(w - r.length).fill(NA)])); };
M("VSTACK", (a) => vstack(a.map(mat)));
M("HSTACK", (a) => transpose(vstack(a.map((v) => transpose(mat(v))))));
const listed = ([v, skip, byCol]: V[]) => { const k = whole(skip, 0); return (bool(byCol) ? transpose(mat(v)) : mat(v)).flat().filter((x) => !((k & 1 && x === null) || (k & 2 && x instanceof Err))); };
M("TOCOL FLATTEN", (a) => some(listed(a).map((x) => [x])));
M("TOROW", (a) => some([listed(a)]));
const wrap = ([v, n, padWith]: V[]) => {
  const xs = vector(v), k = whole(n), p = padWith === undefined ? NA : cell(padWith);
  if (k < 1) throw NUM;
  return grid(Math.ceil(xs.length / k), k, (r, c) => (r * k + c < xs.length ? xs[r * k + c] : p));
};
M("WRAPROWS", wrap);
M("WRAPCOLS", (a) => transpose(wrap(a)));
M("EXPAND", ([v, h, w, p]) => { const m = mat(v); return grid(whole(h, m.length), whole(w, m[0].length), (r, c) => (m[r] && c < m[0].length ? m[r][c] : p === undefined ? NA : cell(p))); });
M("ARRAYFORMULA SINGLE", ([v]) => v);

// Text

A("CONCAT CONCATENATE", (a) => a.flatMap(flat).map((v) => str(v)).join(""));
A("TEXTJOIN", ([sep, skip, ...a]) => {
  const seps = flat(sep).map((v) => str(v)), parts = a.flatMap(flat).map((v) => str(v)).filter((s) => !(bool(skip) && s === ""));
  return parts.reduce((s, p, i) => s + (i ? seps[(i - 1) % seps.length] : "") + p, "");
});
A("JOIN", ([sep, ...a]) => a.flatMap(flat).map((v) => str(v)).join(str(sep)));
S("LEFT", ([s, n]) => { if (num(n, 1) < 0) throw VALUE; return str(s).slice(0, whole(n, 1)); });
S("RIGHT", ([s, n]) => { const k = whole(n, 1); if (k < 0) throw VALUE; return k ? str(s).slice(-k) : ""; });
S("MID", ([s, i, n]) => { if (whole(i) < 1 || whole(n) < 0) throw VALUE; return str(s).substr(whole(i) - 1, whole(n)); });
S("LEN", ([s]) => str(s).length);
S("LOWER", ([s]) => str(s).toLowerCase());
S("UPPER", ([s]) => str(s).toUpperCase());
S("PROPER", ([s]) => str(s).toLowerCase().replace(/(^|[^\p{L}'])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()));
S("TRIM", ([s]) => str(s).trim().replace(/ +/g, " "));
S("CLEAN", ([s]) => str(s).replace(/[\x00-\x1f]/g, ""));
S("SUBSTITUTE", ([s, a, b, n]) => {
  const t = str(s), x = str(a), y = str(b);
  if (!x) return t;
  if (n === undefined) return t.split(x).join(y);
  let i = -1;
  for (let k = whole(n); k > 0; k--) { i = t.indexOf(x, i + 1); if (i < 0) return t; }
  return t.slice(0, i) + y + t.slice(i + x.length);
});
S("REPLACE", ([s, i, n, b]) => { const t = str(s), k = whole(i) - 1; if (k < 0) throw VALUE; return t.slice(0, k) + str(b) + t.slice(k + whole(n)); });
S("FIND", ([a, s, i]) => { const k = str(s).indexOf(str(a), whole(i, 1) - 1); if (k < 0) throw VALUE; return k + 1; });
S("SEARCH", ([a, s, i]) => {
  const from = whole(i, 1) - 1, m = new RegExp(wildcard(str(a)).source.slice(1, -1), "i").exec(str(s).slice(from));
  if (!m) throw VALUE;
  return m.index + from + 1;
});
S("REPT", ([s, n]) => { if (whole(n) < 0 || str(s).length * whole(n) > 1e6) throw VALUE; return str(s).repeat(whole(n)); });
S("TEXT", ([v, p]) => { if (typeof v === "string" && Number.isNaN(textToNumber(v))) return v; return textFormat(num(v), str(p)); });
S("VALUE", ([v]) => { if (v === "") throw VALUE; return num(v); });
S("NUMBERVALUE", ([s, d, g]) => { const n = +str(s).split(str(g, ",")).join("").replace(str(d, "."), ".").replace(/%$/, ""); if (Number.isNaN(n)) throw VALUE; return /%$/.test(str(s)) ? n / 100 : n; });
S("CHAR UNICHAR", ([n]) => { const k = whole(n); if (k < 1 || k > 0x10ffff) throw VALUE; return String.fromCodePoint(k); });
S("CODE UNICODE", ([s]) => { if (!str(s)) throw VALUE; return str(s).codePointAt(0)!; });
S("EXACT", ([a, b]) => str(a) === str(b));
S("T", ([v]) => (typeof v === "string" ? v : ""));
S("N", ([v]) => (typeof v === "number" ? v : v === true ? 1 : 0));
S("FIXED", ([n, d, plain]) => { const k = whole(d, 2), x = roundTo(num(n), k); return bool(plain) ? x.toFixed(Math.max(0, k)) : grouped(x, Math.max(0, k)); });
S("DOLLAR", ([n, d]) => { const x = num(n), t = locale.currency + grouped(Math.abs(x), whole(d, 2)); return x < 0 ? `(${t})` : t; });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const splitter = (d: V) => new RegExp(flat(d).map((x) => esc(str(x))).join("|"));
M("TEXTSPLIT", ([s, col, row, skip, , p]) => {
  const rows = row === undefined ? [str(s)] : str(s).split(splitter(row));
  const m = rows.map((r) => (col === undefined || cell(col) === null ? [r] : r.split(splitter(col))).filter((x) => !(bool(skip) && x === "")));
  const w = Math.max(...m.map((r) => r.length));
  return m.map((r) => [...r, ...Array<Scalar>(w - r.length).fill(p === undefined ? NA : cell(p))]);
});
M("SPLIT", ([s, d, each, skip]) => {
  const re = bool(each, true) ? new RegExp(`[${str(d).replace(/[\]\\^-]/g, "\\$&")}]`) : new RegExp(esc(str(d)));
  return [str(s).split(re).filter((x) => !bool(skip, true) || x !== "").map((x) => { const n = textToNumber(x); return x.trim() && !Number.isNaN(n) ? n : x; })];
});
const around = (before: boolean) => ([s, d, n, mode, , missing]: any[]): Scalar => {
  const t = str(s), x = str(d), k = whole(n, 1), low = whole(mode, 0) === 1;
  if (!k) throw VALUE;
  const hay = low ? t.toLowerCase() : t, needle = low ? x.toLowerCase() : x;
  let i = k > 0 ? -1 : hay.length;
  for (let j = Math.abs(k); j > 0; j--) {
    i = k > 0 ? hay.indexOf(needle, i + 1) : i <= 0 ? -1 : hay.lastIndexOf(needle, i - 1);
    if (i < 0) { if (missing !== undefined) return missing; throw NA; }
  }
  return before ? t.slice(0, i) : t.slice(i + x.length);
};
S("TEXTBEFORE", around(true));
S("TEXTAFTER", around(false));
const regex = (p: V, flags = "") => { try { return new RegExp(str(p).replace(/^\(\?i\)/, () => { flags += "i"; return ""; }), flags); } catch { throw VALUE; } };
S("REGEXMATCH REGEXTEST", ([s, p]) => regex(p).test(str(s)));
S("REGEXEXTRACT", ([s, p]) => { const m = regex(p).exec(str(s)); if (!m) throw NA; return m[1] ?? m[0]; });
S("REGEXREPLACE", ([s, p, r]) => str(s).replace(regex(p, "g"), str(r)));

// Dates

S("TODAY", () => Math.floor(nowSerial()));
S("NOW", () => nowSerial());
const ymdOf = (v: V) => { const n = num(v); if (n < 0) throw NUM; const d = toDate(n); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), w: d.getUTCDay(), date: d }; };
S("DATE", ([y, m, d]) => { let yr = whole(y); if (yr < 1900) yr += 1900; const n = serial(yr, whole(m), whole(d)); if (n < 0) throw NUM; return n; });
S("TIME", ([h, m, s]) => ((num(h) * 3600 + num(m) * 60 + num(s)) / 86400) % 1);
S("YEAR", ([d]) => ymdOf(d).y);
S("MONTH", ([d]) => ymdOf(d).m);
S("DAY", ([d]) => ymdOf(d).d);
S("HOUR", ([d]) => ymdOf(d).date.getUTCHours());
S("MINUTE", ([d]) => ymdOf(d).date.getUTCMinutes());
S("SECOND", ([d]) => ymdOf(d).date.getUTCSeconds());
S("WEEKDAY", ([d, k]) => {
  const w = ymdOf(d).w, t = whole(k, 1);
  if (t === 1) return w + 1;
  if (t === 2) return ((w + 6) % 7) + 1;
  if (t === 3) return (w + 6) % 7;
  if (t >= 11 && t <= 17) return ((w - (t - 10) + 7) % 7) + 1;
  throw NUM;
});
const isoWeek = (n: number) => { const th = Math.floor(n) + 3 - ((toDate(n).getUTCDay() + 6) % 7), y = toDate(th).getUTCFullYear(); return 1 + Math.floor((th - serial(y, 1, 1)) / 7); };
S("ISOWEEKNUM", ([d]) => isoWeek(num(d)));
S("WEEKNUM", ([d, k]) => {
  const t = whole(k, 1), n = Math.floor(num(d));
  if (t === 21) return isoWeek(n);
  const first = t === 1 ? 0 : t === 2 ? 1 : t - 10, jan1 = serial(ymdOf(n).y, 1, 1);
  return 1 + Math.floor((n - jan1 + ((toDate(jan1).getUTCDay() - first + 7) % 7)) / 7);
});
const addMonths = (v: V, k: number, end: boolean) => {
  const { y, m, d } = ymdOf(v), last = new Date(Date.UTC(y, m + k, 0)).getUTCDate();
  return serial(y, m + k, end ? last : Math.min(d, last));
};
S("EDATE", ([d, n]) => addMonths(d, whole(n), false));
S("EOMONTH", ([d, n]) => addMonths(d, whole(n), true));
S("DAYS", ([b, a]) => Math.floor(num(b)) - Math.floor(num(a)));
S("DATEVALUE", ([s]) => { if (typeof s === "number") return Math.floor(s); const p = parseDateTime(str(s)); if (!p || p.nf === "time") throw VALUE; return Math.floor(p.v); });
S("TIMEVALUE", ([s]) => { if (typeof s === "number") return s % 1; const p = parseDateTime(str(s)); if (!p) throw VALUE; return p.v % 1; });
S("DATEDIF", ([a, b, unit]) => {
  const x = Math.floor(num(a)), y = Math.floor(num(b));
  if (x > y) throw NUM;
  const p = ymdOf(x), q = ymdOf(y), months = (q.y - p.y) * 12 + q.m - p.m - (q.d < p.d ? 1 : 0);
  switch (str(unit).toUpperCase()) {
    case "D": return y - x;
    case "M": return months;
    case "Y": return Math.floor(months / 12);
    case "YM": return months % 12;
    case "MD": return q.d >= p.d ? q.d - p.d : q.d + new Date(Date.UTC(q.y, q.m - 1, 0)).getUTCDate() - p.d;
    case "YD": { let s = serial(q.y, p.m, p.d); if (s > y) s = serial(q.y - 1, p.m, p.d); return y - s; }
  }
  throw NUM;
});
const days360 = (a: V, b: V, euro: boolean) => {
  const p = ymdOf(a), q = ymdOf(b);
  if (p.d === 31) p.d = 30;
  if (q.d === 31 && (euro || p.d === 30)) q.d = 30;
  return (q.y - p.y) * 360 + (q.m - p.m) * 30 + q.d - p.d;
};
S("DAYS360", ([a, b, e]) => days360(a, b, bool(e)));
S("YEARFRAC", ([a, b, basis]) => {
  let x = Math.floor(num(a)), y = Math.floor(num(b));
  if (x > y) [x, y] = [y, x];
  switch (whole(basis, 0)) {
    case 0: return days360(x, y, false) / 360;
    case 1: {
      const p = ymdOf(x).y, q = ymdOf(y).y;
      if (p === q || y - x <= 365) { const leap = [p, q].some((yr) => { const f = serial(yr, 2, 29); return ymdOf(f).m === 2 && f >= x && f <= y; }); return (y - x) / (leap || (p === q && ymdOf(serial(p, 2, 29)).m === 2) ? 366 : 365); }
      return (y - x) / ((serial(q + 1, 1, 1) - serial(p, 1, 1)) / (q - p + 1));
    }
    case 2: return (y - x) / 360;
    case 3: return (y - x) / 365;
    case 4: return days360(x, y, true) / 360;
  }
  throw NUM;
});
/** Which weekdays (Sunday first) are off, from Excel's weekend code or a "0000011" string. */
const weekend = (v: V): boolean[] => {
  const w = one(v);
  if (typeof w === "string") { if (!/^[01]{7}$/.test(w)) throw VALUE; return [6, 0, 1, 2, 3, 4, 5].map((i) => w[i] === "1"); }
  const k = whole(w ?? undefined, 1), off = Array<boolean>(7).fill(false);
  if (k >= 1 && k <= 7) { off[(k + 5) % 7] = true; off[(k + 6) % 7] = true; } else if (k >= 11 && k <= 17) off[k - 11] = true; else throw NUM;
  return off;
};
const workOn = (off: boolean[], holidays: V) => { const h = new Set(holidays === undefined ? [] : nums([holidays]).map(Math.floor)); if (off.every(Boolean)) throw VALUE; return (n: number) => !off[toDate(n).getUTCDay()] && !h.has(n); };
const networkdays = (a: V, b: V, off: boolean[], hol: V) => {
  let x = Math.floor(num(a)), y = Math.floor(num(b)), n = 0;
  const sign = x > y ? -1 : 1, ok = workOn(off, hol);
  if (sign < 0) [x, y] = [y, x];
  if (y - x > 200_000) throw NUM;
  for (let d = x; d <= y; d++) if (ok(d)) n++;
  return n * sign;
};
const workday = (a: V, k: V, off: boolean[], hol: V) => {
  let d = Math.floor(num(a)), n = whole(k);
  if (Math.abs(n) > 100_000) throw NUM;
  const ok = workOn(off, hol), s = Math.sign(n);
  for (n = Math.abs(n); n > 0;) { d += s; if (ok(d)) n--; }
  return d;
};
M("NETWORKDAYS", ([a, b, h]) => broadcast([a, b], ([x, y]) => networkdays(x, y, weekend(1), h)));
M("NETWORKDAYS.INTL", ([a, b, w, h]) => broadcast([a, b], ([x, y]) => networkdays(x, y, weekend(w), h)));
M("WORKDAY", ([a, n, h]) => broadcast([a, n], ([x, y]) => workday(x, y, weekend(1), h)));
M("WORKDAY.INTL", ([a, n, w, h]) => broadcast([a, n], ([x, y]) => workday(x, y, weekend(w), h)));

// Information

const probe = (names: string, f: (v: Scalar) => boolean) => M(names, ([v]) => (isMulti(v) ? broadcast([v], ([x]) => f(x ?? null)) : f((v ?? null) as Scalar)));
probe("ISBLANK", (v) => v === null);
probe("ISNUMBER", (v) => typeof v === "number");
probe("ISTEXT", (v) => typeof v === "string");
probe("ISNONTEXT", (v) => typeof v !== "string");
probe("ISLOGICAL", (v) => typeof v === "boolean");
probe("ISERROR", (v) => v instanceof Err);
probe("ISERR", (v) => v instanceof Err && v.code !== "#N/A");
probe("ISNA", (v) => v instanceof Err && v.code === "#N/A");
S("ISEVEN", ([n]) => whole(n) % 2 === 0);
S("ISODD", ([n]) => whole(n) % 2 !== 0);
A("ISREF", ([v]) => v instanceof Area);
A("ISFORMULA", ([v], ctx) => ctx.isFormula(areaOf(v)));
A("FORMULATEXT", ([v], ctx) => ctx.formulaText(areaOf(v)) ?? NA);
S("NA", () => NA);
A("TYPE", ([v]) => { if (Array.isArray(v)) return 64; const x = one(v); return x instanceof Err ? 16 : typeof x === "string" ? 2 : typeof x === "boolean" ? 4 : 1; });
A("ERROR.TYPE", ([v]) => { const x = one(v); if (!(x instanceof Err)) throw NA; const i = ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"].indexOf(x.code); return i < 0 ? 14 : i + 1; });

// Money

const pmt = (r: number, n: number, pv: number, fv: number, due: number) => {
  if (!n) throw NUM;
  if (!r) return -(pv + fv) / n;
  const g = (1 + r) ** n;
  return (-(pv * g + fv) * r) / ((1 + r * due) * (g - 1));
};
const fv = (r: number, n: number, p: number, pv: number, due: number) => (r ? -(pv * (1 + r) ** n + (p * (1 + r * due) * ((1 + r) ** n - 1)) / r) : -(pv + p * n));
const d01 = (v: V) => (num(v, 0) ? 1 : 0);
S("PMT", ([r, n, p, f, t]) => finite(pmt(num(r), num(n), num(p), num(f, 0), d01(t))));
S("FV", ([r, n, p, v, t]) => finite(fv(num(r), num(n), num(p, 0), num(v, 0), d01(t))));
S("PV", ([rr, nn, p, f, t]) => { const r = num(rr), n = num(nn), a = num(p, 0), b = num(f, 0); return finite(r ? -(b + (a * (1 + r * d01(t)) * ((1 + r) ** n - 1)) / r) / (1 + r) ** n : -(b + a * n)); });
S("NPER", ([rr, p, v, f, t]) => { const r = num(rr), a = num(p), b = num(v), c = num(f, 0); if (!r) return finite(-(b + c) / a); const k = a * (1 + r * d01(t)); return finite(Math.log((k - c * r) / (b * r + k)) / Math.log(1 + r)); });
const ipmt = (r: number, k: number, n: number, pv: number, f: number, due: number) => {
  if (k < 1 || k > n) throw NUM;
  const p = pmt(r, n, pv, f, due);
  if (due && k === 1) return 0;
  const i = fv(r, k - 1, p, pv, due) * r;
  return due ? i / (1 + r) : i;
};
S("IPMT", ([r, k, n, p, f, t]) => ipmt(num(r), num(k), num(n), num(p), num(f, 0), d01(t)));
S("PPMT", ([r, k, n, p, f, t]) => pmt(num(r), num(n), num(p), num(f, 0), d01(t)) - ipmt(num(r), num(k), num(n), num(p), num(f, 0), d01(t)));
/** Newton's method, then bisection when it wanders off. */
const solve = (f: (x: number) => number, guess: number) => {
  let x = guess;
  for (let i = 0; i < 60; i++) {
    const y = f(x), h = Math.max(1e-7, Math.abs(x) * 1e-7), next = x - (y * 2 * h) / (f(x + h) - f(x - h));
    if (!Number.isFinite(next) || next <= -1) break;
    if (Math.abs(next - x) < 1e-12) return next;
    x = next;
  }
  let lo = -0.999999, flo = f(lo);
  for (let hi = -0.99; hi < 1e5; hi = hi < 1 ? hi + 0.01 : hi * 1.5) {
    const fhi = f(hi);
    if (flo * fhi <= 0) {
      for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2, fm = f(m); if (flo * fm <= 0) hi = m; else { lo = m; flo = fm; } }
      return (lo + hi) / 2;
    }
    lo = hi; flo = fhi;
  }
  throw NUM;
};
S("RATE", ([n, p, v, f, t, g]) => { const [k, a, b, c, d] = [num(n), num(p, 0), num(v), num(f, 0), d01(t)]; return solve((r) => fv(r, k, a, b, d) + c, num(g, 0.1)); });
const npv = (r: number, xs: number[]) => xs.reduce((s, x, i) => s + x / (1 + r) ** (i + 1), 0);
A("NPV", ([r, ...a]) => finite(npv(num(r), nums(a))));
const signs = (xs: number[]) => { if (!xs.some((x) => x > 0) || !xs.some((x) => x < 0)) throw NUM; return xs; };
A("IRR", ([v, g]) => { const xs = signs(nums([v])); return solve((r) => npv(r, xs), num(g, 0.1)); });
const xnpv = (r: number, xs: number[], ds: number[]) => xs.reduce((s, x, i) => s + x / (1 + r) ** ((ds[i] - ds[0]) / 365), 0);
A("XNPV", ([r, v, d]) => { const [xs, ds] = paired(v, d); return finite(xnpv(num(r), xs, ds)); });
A("XIRR", ([v, d, g]) => { const [xs, ds] = paired(v, d); signs(xs); return solve((r) => xnpv(r, xs, ds), num(g, 0.1)); });
S("SLN", ([c, s, l]) => { if (!num(l)) throw DIV0; return (num(c) - num(s)) / num(l); });

// The long tail (distributions, engineering, bonds) comes from formulajs, which works on plain values.

const LONG_TAIL = `ACCRINT ACOT ACOTH ARABIC AVEDEV BASE BESSELI BESSELJ BESSELK BESSELY BETA.DIST BETA.INV BIN2DEC BIN2HEX BIN2OCT
BINOM.DIST BINOM.DIST.RANGE BINOM.INV BITAND BITLSHIFT BITOR BITRSHIFT BITXOR CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST
COMBINA COMPLEX CONFIDENCE.NORM CONFIDENCE.T CONVERT COT COTH COVARIANCE.P COVARIANCE.S CSC CSCH CUMIPMT CUMPRINC DB DDB DEC2BIN DEC2HEX DEC2OCT
DECIMAL DELTA DEVSQ DISC DOLLARDE DOLLARFR EFFECT ERF ERFC EXPON.DIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FACTDOUBLE FISHER FISHERINV
FREQUENCY FVSCHEDULE GAMMA GAMMA.DIST GAMMA.INV GAMMALN GAUSS GEOMEAN GESTEP GROWTH HARMEAN HEX2BIN HEX2DEC HEX2OCT HYPGEOM.DIST
IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMCOSH IMCOT IMCSC IMCSCH IMDIV IMEXP IMLN IMLOG10 IMLOG2 IMPOWER IMPRODUCT IMREAL IMSEC IMSECH IMSIN
IMSINH IMSQRT IMSUB IMSUM IMTAN ISPMT KURT LINEST LOGEST LOGNORM.DIST LOGNORM.INV MIRR MULTINOMIAL MUNIT NEGBINOM.DIST NOMINAL
NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV OCT2BIN OCT2DEC OCT2HEX PDURATION PERCENTILE.EXC PERCENTRANK.EXC PERCENTRANK.INC PERMUTATIONA PHI
POISSON.DIST PRICEDISC PROB QUARTILE.EXC ROMAN RRI SEC SECH SERIESSUM SKEW SKEW.P SQRTPI STANDARDIZE STDEVA STDEVPA STEYX SUMX2MY2 SUMX2PY2 SUMXMY2
SYD T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST TBILLEQ TBILLPRICE TBILLYIELD TREND TRIMMEAN VARA VARPA WEIBULL.DIST Z.TEST`.split(/\s+/);
const OLD_NAMES: Record<string, string> = {
  NORMDIST: "NORM.DIST", NORMINV: "NORM.INV", NORMSINV: "NORM.S.INV", BINOMDIST: "BINOM.DIST", POISSON: "POISSON.DIST", COVAR: "COVARIANCE.P",
  PERCENTRANK: "PERCENTRANK.INC", CONFIDENCE: "CONFIDENCE.NORM", EXPONDIST: "EXPON.DIST", WEIBULL: "WEIBULL.DIST", GAMMADIST: "GAMMA.DIST", GAMMAINV: "GAMMA.INV",
  CHIDIST: "CHISQ.DIST.RT", CHIINV: "CHISQ.INV.RT", CHITEST: "CHISQ.TEST", FDIST: "F.DIST.RT", FINV: "F.INV.RT", FTEST: "F.TEST", TTEST: "T.TEST", TINV: "T.INV.2T", ZTEST: "Z.TEST",
};
const path = (name: string) => name.split(".").reduce<any>((o, k) => o?.[k], formulajs);
const fromJs = (x: unknown): Scalar => {
  if (x instanceof Error) return errOf(x.message);
  if (typeof x === "number") return Number.isFinite(x) ? x : NUM;
  return typeof x === "string" || typeof x === "boolean" ? x : x === null || x === undefined ? null : VALUE;
};
for (const name of LONG_TAIL) {
  const f = path(name);
  if (typeof f !== "function") continue;
  M(name, (a) => {
    a.forEach((v) => { if (isMulti(v)) flat(v).forEach(guard); else guard((v ?? null) as Scalar); });
    let out;
    try { out = f(...a.map((v) => (!isMulti(v) ? v ?? undefined : mat(v).length === 1 && mat(v)[0].length === 1 ? mat(v)[0][0] : mat(v)))); } catch { throw VALUE; }
    if (!Array.isArray(out)) return fromJs(out);
    return Array.isArray(out[0]) ? out.map((r: unknown[]) => r.map(fromJs)) : name === "FREQUENCY" ? out.map((x) => [fromJs(x)]) : [out.map(fromJs)];
  });
}
for (const [old, now] of Object.entries(OLD_NAMES)) if (FUNCS.has(now)) FUNCS.set(old, FUNCS.get(now)!);

export { CIRC, SPILL, DAYS, MONTHS };
