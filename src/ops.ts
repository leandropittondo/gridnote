import { editText, parseInput } from "./engine/format.ts";
import { compare } from "./engine/functions.ts";
import { mapRefs, parse, restructure, shiftFormula, tokenize, walk } from "./engine/parser.ts";
import { MAX_COLS, MAX_ROWS, colOf, keyOf, rowOf } from "./engine/refs.ts";
import { type Cell, type Fmt, type Scalar, hasContent } from "./engine/values.ts";
import type { Sheet, Store } from "./store.ts";

export interface Rect { r1: number; c1: number; r2: number; c2: number }

/** Finishes a formula as typed: closes parentheses and capitalizes names. */
export function tidyFormula(f: string): string {
  if (!parse(f)) {
    const open = tokenize(f).reduce((n, t) => n + (t.t === "(" ? 1 : t.t === ")" ? -1 : 0), 0);
    const closed = f + ")".repeat(Math.max(0, open));
    if (parse(closed)) f = closed;
  }
  return tokenize(f).map((t) => {
    if (t.t === "func") return t.s.toUpperCase();
    if (t.t !== "ref") return t.s;
    const i = t.s.lastIndexOf("!") + 1;
    return t.s.slice(0, i) + t.s.slice(i).toUpperCase();
  }).join("");
}

/** Combines typed text with the cell's existing style. */
export function typed(text: string, old?: Cell): Cell | undefined {
  const s = old?.s;
  if (s?.nf === "text" && text) return { v: text, s };
  const p = parseInput(text);
  if (p.f) return { f: tidyFormula(p.f), s: s?.nf === "check" ? { ...s, nf: undefined } : s };
  if (p.v === undefined) return s ? { s } : undefined;
  if (typeof p.v === "number") {
    if (p.nf && !(s?.nf === p.nf && p.nf !== "currency") && !(p.nf === "number" && s?.nf === "currency")) return { v: p.v, s: { ...s, nf: p.nf, dp: p.dp, cur: p.cur } };
    if (!p.nf && s?.nf === "percent") return { v: p.v / 100, s };
  }
  if (s?.nf === "check" && typeof p.v !== "boolean") return { v: p.v, s: { ...s, nf: p.nf } };
  return { v: p.v, s };
}

/** Inserts (n > 0) or deletes (n < 0) rows or columns, and keeps every formula pointing at the same cells. */
export function restructureSheet(store: Store, s: Sheet, axis: "r" | "c", at: number, n: number) {
  store.edit(s, () => {
    const count = Math.abs(n), name = s.name.toLowerCase();
    store.rewrite((f, own) => restructure(f, (ref) => (ref === undefined ? own === s : ref.toLowerCase() === name), axis, at, n));
    const moved: [number, number, Cell][] = [];
    for (const [k, cell] of [...s.cells]) {
      const r = rowOf(k), c = colOf(k), i = axis === "r" ? r : c;
      if (i < at) continue;
      store.set(s, r, c, undefined);
      if (n < 0 && i < at + count) continue;
      const j = i + n;
      if (j < (axis === "r" ? MAX_ROWS : MAX_COLS)) moved.push(axis === "r" ? [j, c, cell] : [r, j, cell]);
    }
    moved.forEach(([r, c, cell]) => store.set(s, r, c, cell));
    if (n > 0 && at > 0) {
      // New rows and columns look like the one before them.
      for (const [k, cell] of [...s.cells]) {
        const r = rowOf(k), c = colOf(k);
        if ((axis === "r" ? r : c) !== at - 1 || !cell.s) continue;
        for (let i = 0; i < n; i++) store.set(s, axis === "r" ? at + i : r, axis === "r" ? c : at + i, { s: cell.s });
      }
    }
    const shift = <T>(o: Record<number, T>) => {
      const out: Record<number, T> = {};
      for (const [k, v] of Object.entries(o)) { const i = +k; if (i < at) out[i] = v; else if (n > 0 || i >= at + count) out[i + n] = v; }
      return out;
    };
    const froze = axis === "r" ? s.meta.fr : s.meta.fc;
    const frozen = froze > at ? Math.max(at, froze + n) : froze;
    store.setMeta(s, axis === "r" ? { rowH: shift(s.meta.rowH), fr: frozen } : { colW: shift(s.meta.colW), filters: shift(s.meta.filters), fc: frozen });
  });
}

/** Moves a block, taking along every formula that points into it. */
export function moveBlock(store: Store, s: Sheet, from: Rect, r: number, c: number) {
  const dr = r - from.r1, dc = c - from.c1, name = s.name.toLowerCase();
  if (!dr && !dc) return;
  const cells: [number, number, Cell | undefined][] = [];
  for (let y = from.r1; y <= from.r2; y++) for (let x = from.c1; x <= from.c2; x++) { cells.push([y, x, s.cells.get(keyOf(y, x))]); store.set(s, y, x, undefined); }
  cells.forEach(([y, x, cell]) => store.set(s, y + dr, x + dc, cell));
  store.rewrite((f, own) => mapRefs(f, (ref) => {
    if (ref.sheet === undefined ? own !== s : ref.sheet.toLowerCase() !== name) return ref;
    if (ref.r1 === null || ref.r2 === null || ref.c1 === null || ref.c2 === null) return ref;
    if (ref.r1 < from.r1 || ref.r2 > from.r2 || ref.c1 < from.c1 || ref.c2 > from.c2) return ref;
    return { ...ref, r1: ref.r1 + dr, r2: ref.r2 + dr, c1: ref.c1 + dc, c2: ref.c2 + dc };
  }));
}

export const copied = (cell: Cell | undefined, dr: number, dc: number): Cell | undefined =>
  cell?.f !== undefined ? { ...cell, f: shiftFormula(cell.f, dr, dc) } : cell;

const LISTS = [
  ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
  ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
].flatMap((l) => [l, l.map((x) => x.slice(0, 3))]);

/** Continues a run of cells: 1, 2 → 3; Jan → Feb; Item 1 → Item 2; a date → the next day. Returns null to just repeat. */
export function series(run: (Cell | undefined)[]): ((i: number) => Cell) | null {
  if (!run.length || run.some((c) => c?.v === undefined)) return null;
  const vs = run.map((c) => c!.v!), n = vs.length, style = (i: number) => run[((i % n) + n) % n]!.s;
  if (vs.every((v) => typeof v === "number")) {
    const xs = vs as number[], isDate = run[0]!.s?.nf === "date";
    if (n === 1 && !isDate) return null;
    const step = n === 1 ? 1 : xs[1] - xs[0];
    if (xs.some((x, i) => i && Math.abs(x - xs[i - 1] - step) > 1e-9)) return null;
    // Month steps: Jan 31, Feb 28 and so on would drift with a fixed number of days.
    if (isDate && n > 1 && step >= 28 && step <= 31) {
      const day = new Date(Math.round((xs[0] - 25569) * 864e5));
      return (i) => ({ v: Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + i, day.getUTCDate()) / 864e5 + 25569, s: style(i) });
    }
    return (i) => ({ v: +(xs[0] + step * i).toPrecision(14), s: style(i) });
  }
  if (!vs.every((v) => typeof v === "string")) return null;
  const list = LISTS.find((l) => (vs as string[]).every((v) => l.includes(v)));
  if (list) {
    const at = (vs as string[]).map((v) => list.indexOf(v)), step = n > 1 ? at[1] - at[0] : 1, len = list.length;
    return (i) => ({ v: list[(((at[0] + step * i) % len) + len) % len], s: style(i) });
  }
  const parts = (vs as string[]).map((v) => /^(.*?)(\d+)$/.exec(v));
  if (parts.every((p) => p && p[1] === parts[0]![1])) {
    const xs = parts.map((p) => +p![2]), step = n > 1 ? xs[1] - xs[0] : 1, width = parts[0]![2][0] === "0" ? parts[0]![2].length : 0;
    return (i) => ({ v: parts[0]![1] + String(Math.abs(xs[0] + step * i)).padStart(width, "0"), s: style(i) });
  }
  return null;
}

/** Fills `to` from `from`, which it contains or touches, continuing any pattern. */
export function fill(store: Store, s: Sheet, from: Rect, to: Rect, skip: (r: number) => boolean) {
  store.edit(s, () => {
    const down = to.r1 < from.r1 || to.r2 > from.r2;
    const [a1, a2, b1, b2] = down ? [from.r1, from.r2, from.c1, from.c2] : [from.c1, from.c2, from.r1, from.r2];
    const [t1, t2] = down ? [to.r1, to.r2] : [to.c1, to.c2], n = a2 - a1 + 1;
    for (let b = b1; b <= b2; b++) {
      const at = (i: number): [number, number] => (down ? [i, b] : [b, i]);
      const run = Array.from({ length: n }, (_, i) => s.cells.get(keyOf(...at(a1 + i))));
      const next = series(run);
      for (let i = t1; i <= t2; i++) {
        if (i >= a1 && i <= a2) continue;
        const [r, c] = at(i);
        if (skip(r)) continue;
        const off = i - a1, src = (((off % n) + n) % n);
        store.set(s, r, c, next ? next(off) : copied(run[src], down ? off - src : 0, down ? 0 : off - src));
      }
    }
  });
}

/** The block of filled cells around a cell, bounded by empty rows and columns. */
export function region(store: Store, s: Sheet, r: number, c: number): Rect {
  const used = new Set<number>(store.engine.spilled(s));
  for (const [k, cell] of s.cells) if (hasContent(cell)) used.add(k);
  const box = { r1: r, c1: c, r2: r, c2: c };
  const any = (r1: number, c1: number, r2: number, c2: number) => {
    for (let y = Math.max(0, r1); y <= r2; y++) for (let x = Math.max(0, c1); x <= c2; x++) if (used.has(keyOf(y, x))) return true;
    return false;
  };
  for (let grew = true; grew;) {
    grew = false;
    if (box.r1 > 0 && any(box.r1 - 1, box.c1 - 1, box.r1 - 1, box.c2 + 1)) { box.r1--; grew = true; }
    if (any(box.r2 + 1, box.c1 - 1, box.r2 + 1, box.c2 + 1)) { box.r2++; grew = true; }
    if (box.c1 > 0 && any(box.r1 - 1, box.c1 - 1, box.r2 + 1, box.c1 - 1)) { box.c1--; grew = true; }
    if (any(box.r1 - 1, box.c2 + 1, box.r2 + 1, box.c2 + 1)) { box.c2++; grew = true; }
  }
  return box;
}

/** Rows to sort within a table: leaves out its header and a totals row. */
export function sortable(store: Store, s: Sheet, box: Rect): Rect {
  const out = { ...box }, row = (r: number) => Array.from({ length: box.c2 - box.c1 + 1 }, (_, i) => store.value(s, r, box.c1 + i));
  if (s.meta.fr > out.r1) out.r1 = Math.min(s.meta.fr, out.r2);
  else if (out.r2 > out.r1) {
    const head = row(out.r1), next = row(out.r1 + 1);
    if (head.every((v) => v === null || typeof v === "string") && next.some((v, i) => typeof v !== "string" && v !== null && typeof head[i] === "string")) out.r1++;
  }
  const totals = (r: number) => Array.from({ length: box.c2 - box.c1 + 1 }, (_, i) => s.cells.get(keyOf(r, box.c1 + i))?.f).some((f) => {
    const ast = f && parse(f);
    let found = false;
    if (ast) walk(ast, (n) => { if (n.t === "ref" && !n.ref.single && n.ref.sheet === undefined && n.ref.r2 !== null && n.ref.r2 < r && n.ref.r2 > (n.ref.r1 ?? 0)) found = true; });
    return found;
  });
  if (out.r2 > out.r1 && totals(out.r2) && !totals(out.r2 - 1)) out.r2--;
  return out;
}

export function sort(store: Store, s: Sheet, box: Rect, col: number, dir: 1 | -1) {
  const rows = Array.from({ length: box.r2 - box.r1 + 1 }, (_, i) => box.r1 + i);
  const key = new Map<number, Scalar>(rows.map((r) => [r, store.value(s, r, col)]));
  const blank = (v: Scalar) => v === null || v === "";
  const order = [...rows].sort((a, b) => {
    const x = key.get(a)!, y = key.get(b)!;
    if (blank(x) || blank(y)) return +blank(x) - +blank(y) || a - b;
    return dir * compare(x, y) || a - b;
  });
  store.edit(s, () => {
    const old = new Map(s.cells);
    order.forEach((from, i) => {
      const to = rows[i];
      if (from === to) return;
      for (let c = box.c1; c <= box.c2; c++) store.set(s, to, c, copied(old.get(keyOf(from, c)), to - from, 0));
    });
  });
}

export function restyle(cell: Cell | undefined, patch: Fmt): Cell {
  const s = { ...cell?.s, ...patch };
  for (const k of Object.keys(s) as (keyof Fmt)[]) if (s[k] === undefined) delete s[k];
  if (patch.nf === "check" && !hasContent(cell)) return { v: false, s };
  // Turning text on or off reinterprets what is already there.
  if (patch.nf === "text" && typeof cell?.v === "number") return { v: editText(cell), s };
  if ("nf" in patch && patch.nf !== "text" && cell?.s?.nf === "text" && typeof cell.v === "string") { const p = parseInput(cell.v); return { v: p.v, f: p.f, s }; }
  return { ...cell, s: Object.keys(s).length ? s : undefined };
}
