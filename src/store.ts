import { Engine, type SheetData } from "./engine/engine.ts";
import { display } from "./engine/format.ts";
import { mapRefs, tokenize } from "./engine/parser.ts";
import { a1, colOf, keyOf, parseRef, rowOf } from "./engine/refs.ts";
import { type Cell, type Fmt, type Scalar, hasContent } from "./engine/values.ts";
import * as platform from "./platform.ts";

export interface Meta {
  title: string;
  colW: Record<number, number>;
  rowH: Record<number, number>;
  /** Frozen rows and columns. */
  fr: number;
  fc: number;
  /** Per column, the displayed values that are hidden. */
  filters: Record<number, string[]>;
}
export interface Sel { r: number; c: number; r2: number; c2: number }

export class Sheet implements SheetData {
  id: string = crypto.randomUUID();
  created = Date.now();
  modified = Date.now();
  pinned = false;
  deleted?: number;
  cells = new Map<number, Cell>();
  meta: Meta = { title: "", colW: {}, rowH: {}, fr: 0, fc: 0, filters: {} };
  /** Where the cursor was, kept while the app is open. */
  sel: Sel = { r: 0, c: 0, r2: 0, c2: 0 };
  scroll = [0, 0];
  private auto?: string;

  /** The title, or the first text in the sheet, as Notes uses a note's first line. */
  get name(): string {
    if (this.meta.title) return this.meta.title;
    if (this.auto === undefined) {
      let best = Infinity;
      for (const [k, c] of this.cells) if (k < best && typeof c.v === "string" && c.v.trim()) best = k;
      this.auto = best === Infinity ? "" : String(this.cells.get(best)!.v).trim().split("\n")[0].slice(0, 80);
    }
    return this.auto || "New Sheet";
  }
  touch() { this.auto = undefined; }

  toJSON() {
    const cells: Record<string, Cell> = {};
    for (const k of [...this.cells.keys()].sort((a, b) => a - b)) cells[a1(rowOf(k), colOf(k))] = this.cells.get(k)!;
    const { id, created, modified, pinned, deleted, meta } = this;
    return { version: 1, id, created, modified, pinned, deleted, ...meta, cells };
  }
  static from(json: string): Sheet {
    const o = JSON.parse(json), s = new Sheet();
    s.id = o.id; s.created = o.created; s.modified = o.modified; s.pinned = !!o.pinned; s.deleted = o.deleted;
    s.meta = { title: o.title ?? "", colW: o.colW ?? {}, rowH: o.rowH ?? {}, fr: o.fr ?? 0, fc: o.fc ?? 0, filters: o.filters ?? {} };
    for (const [ref, cell] of Object.entries(o.cells as Record<string, Cell>)) { const p = parseRef(ref); s.cells.set(keyOf(p.r1!, p.c1!), cell); }
    return s;
  }
}

interface Patch { cells: Map<number, Cell | undefined>; meta?: Meta }
interface Txn { sheet: Sheet; sel: Sel; after: Sel; patches: Map<Sheet, Patch>; tag?: string }

export class Store {
  sheets: Sheet[] = [];
  engine = new Engine(() => this.live());
  onChange: () => void = () => {};
  onSaveError: (e: unknown) => void = () => {};
  private txn: Txn | null = null;
  private undos: Txn[] = [];
  private redos: Txn[] = [];
  private dirty = new Set<Sheet>();
  private timer: ReturnType<typeof setTimeout> | 0 = 0;

  live = () => this.sheets.filter((s) => !s.deleted);

  async load() {
    const bad: unknown[] = [];
    for (const json of await platform.loadAll()) { try { this.sheets.push(Sheet.from(json)); } catch (e) { bad.push(e); } }
    if (bad.length) console.error("Sheets that could not be read were left untouched on disk", bad);
    const old = Date.now() - 30 * 86_400_000;
    for (const s of this.sheets.filter((s) => s.deleted && s.deleted < old)) this.erase(s);
    return bad.length;
  }

  /** Groups changes into one undo step. Same-tag edits in a row (dragging a width, say) merge. */
  edit(sheet: Sheet, fn: () => void, tag?: string) {
    if (this.txn) return fn();
    const txn: Txn = (this.txn = { sheet, sel: { ...sheet.sel }, after: sheet.sel, patches: new Map(), tag });
    try { fn(); } finally { this.txn = null; }
    txn.after = { ...sheet.sel };
    if (!txn.patches.size) return;
    const last = this.undos[this.undos.length - 1];
    if (tag && last?.tag === tag && last.sheet === sheet) {
      for (const [s, p] of txn.patches) {
        const q = last.patches.get(s);
        if (!q) { last.patches.set(s, p); continue; }
        for (const [k, c] of p.cells) if (!q.cells.has(k)) q.cells.set(k, c);
        q.meta ??= p.meta;
      }
    } else this.undos.push(txn);
    if (this.undos.length > 200) this.undos.shift();
    this.redos = [];
    this.changed(txn.patches.keys());
  }
  private patch(s: Sheet): Patch {
    let p = this.txn!.patches.get(s);
    if (!p) this.txn!.patches.set(s, (p = { cells: new Map() }));
    return p;
  }
  set(s: Sheet, r: number, c: number, cell: Cell | undefined) {
    const k = keyOf(r, c), p = this.patch(s);
    if (!p.cells.has(k)) p.cells.set(k, s.cells.get(k));
    if (cell?.s && !Object.values(cell.s).some((v) => v !== undefined)) cell = { v: cell.v, f: cell.f };
    if (cell && (hasContent(cell) || cell.s)) s.cells.set(k, cell); else s.cells.delete(k);
  }
  setMeta(s: Sheet, meta: Partial<Meta>) {
    this.patch(s).meta ??= s.meta;
    s.meta = { ...s.meta, ...meta };
  }
  private swap(from: Txn[], to: Txn[], which: "sel" | "after"): Sheet | null {
    const t = from.pop();
    if (!t) return null;
    for (const [s, p] of t.patches) {
      const cells = new Map<number, Cell | undefined>();
      for (const [k, c] of p.cells) { cells.set(k, s.cells.get(k)); if (c) s.cells.set(k, c); else s.cells.delete(k); }
      p.cells = cells;
      if (p.meta) [p.meta, s.meta] = [s.meta, p.meta];
    }
    t.tag = undefined;
    to.push(t);
    t.sheet.sel = { ...t[which] };
    t.sheet.deleted = undefined;
    this.changed(t.patches.keys());
    return t.sheet;
  }
  undo = () => this.swap(this.undos, this.redos, "sel");
  redo = () => this.swap(this.redos, this.undos, "after");

  private changed(sheets: Iterable<Sheet>) {
    for (const s of sheets) { s.modified = Date.now(); s.touch(); this.save(s); }
    this.engine.invalidate();
    this.onChange();
  }

  save(s: Sheet) {
    this.dirty.add(s);
    if (!this.timer) this.timer = setTimeout(() => void this.flush(), 200);
  }
  async flush() {
    clearTimeout(this.timer);
    this.timer = 0;
    const list = [...this.dirty];
    this.dirty.clear();
    for (const s of list) {
      if (!this.sheets.includes(s)) continue;
      try { await platform.save(s.id, JSON.stringify(s)); } catch (e) { this.dirty.add(s); this.onSaveError(e); }
    }
  }

  add(s = new Sheet()): Sheet {
    this.sheets.push(s);
    this.engine.invalidate();
    // An empty sheet is not worth a file until something is in it.
    if (s.cells.size || s.meta.title) this.save(s);
    return s;
  }
  duplicate(s: Sheet): Sheet {
    const d = new Sheet();
    d.cells = new Map(s.cells);
    d.meta = { ...s.meta, title: this.freeName(s.name) };
    return this.add(d);
  }
  freeName(name: string): string {
    const taken = new Set(this.live().map((s) => s.name.toLowerCase()));
    const base = name.replace(/ \d+$/, "");
    for (let i = 2, n = name; ; n = `${base} ${i++}`) if (!taken.has(n.toLowerCase())) return n;
  }
  update(s: Sheet, fields: Partial<Pick<Sheet, "pinned" | "deleted">>) {
    Object.assign(s, fields);
    this.engine.invalidate();
    this.save(s);
    this.onChange();
  }
  erase(s: Sheet) {
    this.sheets = this.sheets.filter((x) => x !== s);
    this.undos = this.undos.filter((t) => !t.patches.has(s));
    this.redos = this.redos.filter((t) => !t.patches.has(s));
    this.dirty.delete(s);
    this.engine.invalidate();
    platform.remove(s.id).catch(this.onSaveError);
  }

  rename(s: Sheet, title: string) {
    title = title.trim();
    if (title === s.meta.title) return;
    const old = s.name.toLowerCase();
    const unique = this.live().filter((x) => x.name.toLowerCase() === old).length === 1;
    this.edit(s, () => {
      this.setMeta(s, { title });
      if (!unique) return;
      this.rewrite((f) => mapRefs(f, (ref) => (ref.sheet?.toLowerCase() === old ? { ...ref, sheet: s.name } : ref)), "!");
    });
  }
  /** Passes every formula in every sheet through fn. `has` skips formulas that cannot be affected. */
  rewrite(fn: (f: string, s: Sheet) => string, has = "") {
    for (const s of this.sheets) for (const [k, cell] of s.cells) {
      if (cell.f === undefined || !cell.f.includes(has)) continue;
      const f = fn(cell.f, s);
      if (f !== cell.f) this.set(s, rowOf(k), colOf(k), { ...cell, f });
    }
  }
  /** Gives untitled sheets a real title once a formula refers to them, so editing a cell cannot break it. */
  pinNames(f: string) {
    for (const t of tokenize(f)) {
      const name = t.t === "ref" ? parseRef(t.s).sheet?.toLowerCase() : undefined;
      const s = name && this.live().find((x) => x.name.toLowerCase() === name);
      if (s && !s.meta.title) this.setMeta(s, { title: s.name });
    }
  }

  value = (s: Sheet, r: number, c: number): Scalar => this.engine.value(s, r, c);
  /** A cell's style, with the number format its formula implies filled in. */
  style(s: Sheet, r: number, c: number): Fmt | undefined {
    let cell = s.cells.get(keyOf(r, c));
    if (!hasContent(cell)) {
      const from = this.engine.spillSource(s, r, c);
      if (from === undefined) return cell?.s;
      const src = this.style(s, rowOf(from), colOf(from));
      return src?.nf ? { nf: src.nf, dp: src.dp, cur: src.cur, ...cell?.s } : cell?.s;
    }
    if (cell!.f !== undefined && !cell!.s?.nf) {
      const inferred = this.engine.inferFormat(s, cell!.f);
      if (inferred) return { ...cell!.s, ...inferred, dp: cell!.s?.dp ?? inferred.dp };
    }
    return cell!.s;
  }
  text = (s: Sheet, r: number, c: number) => display(this.value(s, r, c), this.style(s, r, c));
}
