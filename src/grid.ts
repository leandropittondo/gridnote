import { esc, h, menu, toast } from "./dom.ts";
import { type Doc, DOCS, suggest } from "./engine/catalog.ts";
import { editText, general, grouped, nowSerial } from "./engine/format.ts";
import { parse, tokenize } from "./engine/parser.ts";
import { MAX_COLS, MAX_ROWS, a1, colName, colOf, keyOf, parseRef, refText, rowOf } from "./engine/refs.ts";
import { type Cell, Err, type Fmt, type Scalar, hasContent } from "./engine/values.ts";
import { cellFrom, parseDelimited, toDelimited } from "./io.ts";
import * as ops from "./ops.ts";
import { openLink } from "./platform.ts";
import type { Sel, Sheet, Store } from "./store.ts";

const HEAD_W = 44, HEAD_H = 24, ROW_H = 26, COL_W = 104, PAD = 7, LINE = 18;
const REF_COLORS = 6;
const IDLE = " ";
type Rect = ops.Rect;

interface Editing {
  r: number; c: number;
  /** "enter" is typing over a cell, where arrows move on. "edit" is changing its text, where arrows move the caret. */
  mode: "enter" | "edit";
  /** The reference being picked by click or arrows, as a span of the text. */
  point: { start: number; end: number; r: number; c: number; r2: number; c2: number } | null;
}
interface Clip { sheet: Sheet; box: Rect; cells: (Cell | undefined)[][]; rows: number[]; values: { v: Scalar; s?: Fmt }[][]; text: string; cut: boolean }

/** A textarea over a coloured copy of its own text. */
class Field {
  pre = h("pre", { "aria-hidden": "true" });
  ta: HTMLTextAreaElement;
  el: HTMLElement;
  constructor(cls: string, label: string) {
    this.ta = h("textarea", { spellcheck: "false", autocomplete: "off", autocapitalize: "off", autocorrect: "off", "aria-label": label, rows: 1 });
    this.el = h("div", { class: "field " + cls }, this.pre, this.ta);
  }
  paint(html: string) { this.pre.innerHTML = html + "\u200b"; }
}

export class Grid {
  sheet!: Sheet;
  el: HTMLElement;
  bar = new Field("bar", "Cell contents");
  where = h("span", { class: "where" });
  stats = h("button", { class: "stats", title: "Copy" });
  onSelect: () => void = () => {};
  onFilter: (c: number, x: number, y: number) => void = () => {};
  matches = new Set<number>();
  editing: Editing | null = null;

  private scroller = h("div", { class: "scroller" });
  private canvas = h("div", { class: "canvas" });
  private corner = h("div", { class: "corner" });
  private cols = h("div", { class: "cols" });
  private rows = h("div", { class: "rows" });
  private body = h("div", { class: "body", role: "grid" });
  private panes: Record<"main" | "top" | "left" | "both", HTMLElement>;
  private headCols = h("div", { class: "pane" });
  private headColsL = h("div", { class: "pane" });
  private headRows = h("div", { class: "pane" });
  private headRowsT = h("div", { class: "pane" });
  private input = new Field("cell", "Cell");
  private hint = h("div", { class: "hint", hidden: true });
  private choices: Doc[] = [];
  private choice = 0;
  private top = new Float64Array(1);
  private left = new Float64Array(1);
  private nRows = 100;
  private nCols = 26;
  private hidden = new Set<number>();
  private clip: Clip | null = null;
  private tabStart: number | null = null;
  private fillTo: Rect | null = null;
  private window = "";
  private frame = 0;
  private measure = document.createElement("canvas").getContext("2d")!;

  constructor(private store: Store) {
    const stick = (cls: string) => { const pane = h("div", { class: "pane" }); this.body.append(h("div", { class: "stick " + cls }, pane)); return pane; };
    const main = h("div", { class: "pane main" });
    this.body.append(main);
    this.panes = { main, top: stick("top"), left: stick("left"), both: stick("both") };
    this.body.append(this.input.el);
    this.cols.append(h("div", { class: "stick left" }, this.headColsL), this.headCols);
    this.rows.append(h("div", { class: "stick top" }, this.headRowsT), this.headRows);
    this.canvas.append(this.corner, this.cols, this.rows, this.body);
    this.scroller.append(this.canvas);
    this.el = h("div", { class: "grid" }, this.scroller, this.stats, this.hint);

    this.scroller.addEventListener("scroll", () => { this.sheet.scroll = [this.scroller.scrollLeft, this.scroller.scrollTop]; this.grow(); this.queue(); this.placeInput(); this.placeHint(); }, { passive: true });
    this.scroller.addEventListener("pointerdown", (e) => this.down(e));
    this.scroller.addEventListener("pointermove", (e) => this.hover(e));
    this.scroller.addEventListener("dblclick", (e) => this.double(e));
    this.scroller.addEventListener("contextmenu", (e) => this.context(e));
    new ResizeObserver(() => { this.window = ""; this.queue(); }).observe(this.scroller);
    this.stats.addEventListener("click", () => { void navigator.clipboard.writeText(this.stats.dataset.sum ?? ""); toast("Sum copied"); this.focus(); });

    for (const f of [this.input, this.bar]) {
      f.ta.addEventListener("keydown", (e) => this.key(e, f));
      f.ta.addEventListener("input", () => this.typed(f));
      f.ta.addEventListener("click", () => { if (this.editing) { this.editing.mode = "edit"; this.editing.point = null; this.suggest(f); } });
    }
    this.input.ta.addEventListener("focus", () => { if (!this.editing) this.idle(); this.el.classList.add("focused"); });
    this.input.ta.addEventListener("blur", () => this.el.classList.remove("focused"));
    this.bar.ta.addEventListener("focus", () => { if (!this.editing) this.begin(undefined, "edit", this.bar); });
    for (const kind of ["copy", "cut"] as const) this.input.ta.addEventListener(kind, (e) => { if (!this.editing) { e.preventDefault(); this.copy(kind === "cut", e.clipboardData!); } });
    this.input.ta.addEventListener("paste", (e) => { if (!this.editing) { e.preventDefault(); this.pasteText(e.clipboardData!.getData("text/plain")); } });
  }

  // Showing a sheet

  show(sheet: Sheet) {
    this.finish();
    this.sheet = sheet;
    this.nRows = 100;
    this.nCols = 26;
    this.matches.clear();
    this.fillTo = null;
    this.refresh();
    [this.scroller.scrollLeft, this.scroller.scrollTop] = sheet.scroll;
    this.select(sheet.sel, false);
  }
  /** Redraws after any change to the data. */
  refresh() {
    this.layout();
    this.window = "";
    this.draw();
    this.showContents();
    this.showStats();
  }
  focus() { this.input.ta.focus({ preventScroll: true }); }
  private idle() { this.input.ta.value = IDLE; this.input.ta.select(); this.input.paint(""); }

  private layout() {
    const s = this.sheet, ext = this.store.engine.extent(s), { colW, rowH } = s.meta;
    this.nRows = Math.min(MAX_ROWS, Math.max(this.nRows, ext.r + 40, s.sel.r2 < MAX_ROWS - 1 ? s.sel.r2 + 2 : 0));
    this.nCols = Math.min(MAX_COLS, Math.max(this.nCols, ext.c + 6, s.sel.c2 < MAX_COLS - 1 ? s.sel.c2 + 2 : 0));
    this.left = new Float64Array(this.nCols + 1);
    for (let c = 0; c < this.nCols; c++) this.left[c + 1] = this.left[c] + (colW[c] ?? COL_W);
    this.hidden = this.filtered(ext.r);
    const tall = new Map<number, number>();
    for (const [k, cell] of s.cells) {
      if (!cell.s?.w && !(typeof cell.v === "string" && cell.v.includes("\n"))) continue;
      const r = rowOf(k), c = colOf(k);
      if (rowH[r] !== undefined || c >= this.nCols) continue;
      const lines = this.lines(this.store.text(s, r, c), cell.s?.w ? this.left[c + 1] - this.left[c] - PAD * 2 : Infinity, !!cell.s?.b);
      tall.set(r, Math.max(tall.get(r) ?? 0, lines * LINE + ROW_H - LINE));
    }
    this.top = new Float64Array(this.nRows + 1);
    for (let r = 0; r < this.nRows; r++) this.top[r + 1] = this.top[r] + (this.hidden.has(r) ? 0 : rowH[r] ?? tall.get(r) ?? ROW_H);
    const W = this.left[this.nCols], H = this.top[this.nRows];
    this.canvas.style.gridTemplate = `${HEAD_H}px ${H}px / ${HEAD_W}px ${W}px`;
    const size = (el: HTMLElement, w: number, ht: number) => { el.style.width = w + "px"; el.style.height = ht + "px"; };
    const fw = this.frozenW, fh = this.frozenH;
    size(this.panes.main, W, H); size(this.panes.top, W, fh); size(this.panes.left, fw, H); size(this.panes.both, fw, fh);
    size(this.headCols, W, HEAD_H); size(this.headColsL, fw, HEAD_H); size(this.headRows, HEAD_W, H); size(this.headRowsT, HEAD_W, fh);
    this.el.classList.toggle("fr", fh > 0);
    this.el.classList.toggle("fc", fw > 0);
  }
  private get fr() { return Math.min(this.sheet.meta.fr, this.nRows); }
  private get fc() { return Math.min(this.sheet.meta.fc, this.nCols); }
  private get frozenW() { return this.left[this.fc]; }
  private get frozenH() { return this.top[this.fr]; }

  private lines(text: string, width: number, bold: boolean): number {
    this.measure.font = `${bold ? 600 : 400} 13px -apple-system, system-ui, sans-serif`;
    let n = 0;
    for (const para of text.split("\n")) {
      n++;
      if (width === Infinity) continue;
      let x = 0;
      for (const word of para.split(/(?<=\s)/)) {
        const w = this.measure.measureText(word).width;
        if (x && x + w > width) { n++; x = 0; }
        x += w;
        while (x > width) { n++; x -= width; }
      }
    }
    return n;
  }
  private filtered(last: number): Set<number> {
    const out = new Set<number>(), f = Object.entries(this.sheet.meta.filters).filter(([, v]) => v.length);
    if (!f.length) return out;
    const sets = f.map(([c, v]) => [+c, new Set(v)] as const);
    for (let r = Math.max(1, this.sheet.meta.fr); r <= last; r++) if (sets.some(([c, v]) => v.has(this.store.text(this.sheet, r, c)))) out.add(r);
    return out;
  }
  isHidden = (r: number) => this.hidden.has(r);
  private grow() {
    const { scrollTop, scrollLeft, clientHeight, clientWidth, scrollHeight, scrollWidth } = this.scroller;
    const more = scrollTop + clientHeight > scrollHeight - 200 && this.nRows < MAX_ROWS, wider = scrollLeft + clientWidth > scrollWidth - 100 && this.nCols < MAX_COLS;
    if (!more && !wider) return;
    if (more && scrollTop) this.nRows = Math.min(MAX_ROWS, this.nRows + 100);
    if (wider && scrollLeft) this.nCols = Math.min(MAX_COLS, this.nCols + 10);
    this.layout();
    this.window = "";
  }

  // Drawing

  private queue() { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); }); }
  private find(edges: Float64Array, x: number, n: number): number {
    let lo = 0, hi = n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (edges[m] <= x) lo = m; else hi = m - 1; }
    return lo;
  }
  private draw() {
    const { scrollLeft: x, scrollTop: y, clientWidth: w, clientHeight: ht } = this.scroller;
    const r1 = Math.max(this.fr, this.find(this.top, y + this.frozenH, this.nRows) - 6), r2 = Math.min(this.nRows - 1, this.find(this.top, y + ht, this.nRows) + 6);
    const c1 = Math.max(this.fc, this.find(this.left, x + this.frozenW, this.nCols) - 3), c2 = Math.min(this.nCols - 1, this.find(this.left, x + w, this.nCols) + 2);
    // Scrolling within what is already drawn costs nothing.
    const [a, b, c, d] = this.window.split(",").map(Number);
    if (this.window && a <= Math.min(r1 + 4, this.nRows - 1) && b >= r2 - 4 && c <= c1 + 2 && d >= c2 - 1) return;
    this.window = `${r1},${r2},${c1},${c2}`;
    const { main, top, left, both } = this.panes, fr = this.fr - 1, fc = this.fc - 1;
    main.innerHTML = this.cells(r1, r2, c1, c2);
    top.innerHTML = this.cells(0, fr, c1, c2);
    left.innerHTML = this.cells(r1, r2, 0, fc);
    both.innerHTML = this.cells(0, fr, 0, fc);
    this.headCols.innerHTML = this.colHeads(c1, c2);
    this.headColsL.innerHTML = this.colHeads(0, fc);
    this.headRows.innerHTML = this.rowHeads(r1, r2);
    this.headRowsT.innerHTML = this.rowHeads(0, fr);
    this.overlay();
  }
  private colHeads(c1: number, c2: number): string {
    let out = "";
    for (let c = c1; c <= c2; c++) out += `<div class="ch${this.sheet.meta.filters[c]?.length ? " filtered" : ""}" data-c="${c}" style="left:${this.left[c]}px;width:${this.left[c + 1] - this.left[c]}px">${colName(c)}</div>`;
    return out;
  }
  private rowHeads(r1: number, r2: number): string {
    let out = "";
    for (let r = r1; r <= r2; r++) if (!this.hidden.has(r)) out += `<div class="rh" data-r="${r}" style="top:${this.top[r]}px;height:${this.top[r + 1] - this.top[r]}px">${r + 1}</div>`;
    return out;
  }
  private cells(r1: number, r2: number, c1: number, c2: number): string {
    if (r2 < r1 || c2 < c1) return "";
    const s = this.sheet, store = this.store, L = this.left, T = this.top;
    const x0 = L[c1], y0 = T[r1], w = L[c2 + 1] - x0, ht = T[r2 + 1] - y0;
    let out = "";
    for (let r = r1; r <= r2; r++) if (!this.hidden.has(r)) out += `<i class="hl" style="top:${T[r + 1] - 1}px;left:${x0}px;width:${w}px"></i>`;
    for (let c = c1; c <= c2; c++) out += `<i class="vl" style="left:${L[c + 1] - 1}px;top:${y0}px;height:${ht}px"></i>`;
    // Start a little to the left, for long text that runs into view.
    const from = c1 === 0 || c2 < this.fc ? c1 : Math.max(this.fc, c1 - 8);
    for (let r = r1; r <= r2; r++) {
      if (this.hidden.has(r)) continue;
      const height = T[r + 1] - T[r] - 1;
      for (let c = from; c <= c2; c++) {
        const cell = s.cells.get(keyOf(r, c));
        const v = store.value(s, r, c);
        if (v === null && !cell?.s) continue;
        const st = store.style(s, r, c), err = v instanceof Err;
        const check = st?.nf === "check" && (typeof v === "boolean" || v === null);
        const text = check ? "" : store.text(s, r, c);
        const al = st?.al ?? (check || typeof v === "boolean" || err ? "c" : typeof v === "number" ? "r" : "l");
        let right = c + 1;
        const isText = typeof v === "string", wrap = !!st?.w || (isText && text.includes("\n"));
        const own = L[c + 1] - L[c];
        if (isText && !wrap && al === "l" && text.length * 6 > own - 12) {
          const need = this.width(text, !!st?.b) + PAD * 2;
          while (right < this.nCols && L[right] - L[c] < need && !(right === this.fc && c < this.fc) && store.value(s, r, right) === null && !s.cells.get(keyOf(r, right))?.s?.bg) right++;
        }
        if (right <= c1 && c < c1) continue;
        const width = L[right] - L[c] - 1;
        let shown = esc(text), title = "";
        if (typeof v === "number" && this.width(text, !!st?.b) > own - 8) {
          // Too narrow: plain decimals lose digits, anything else would mislead.
          const short = !st?.nf && st?.dp === undefined ? this.squeeze(v, own - 8, !!st?.b) : null;
          shown = short ?? "•••";
          title = ` title="${esc(text)}"`;
        }
        if (err) title = ` title="${esc(ERRORS[text] ?? text)}"`;
        const link = isText && /^(https?:\/\/|mailto:)\S+$/i.test(text);
        const cls = "c al-" + al + (st?.b ? " b" : "") + (st?.i ? " i" : "") + (st?.u || link ? " u" : "") + (st?.s ? " s" : "") + (st?.w ? " w" : wrap ? " w nl" : "") + (err ? " err" : "") + (link ? " link" : "")
          + (st?.bg ? " bg" : right > c + 1 ? " over" : "") + (this.matches.has(keyOf(r, c)) ? " match" : "");
        const color = (n: string, p: string) => (n[0] === "#" ? n : `var(--${p}-${n.replace("bg-", "")})`);
        const css = (st?.fg ? `color:${color(st.fg, "ink")};` : "") + (st?.bg ? `background:${color(st.bg, "fill")};` + (st.bg[0] === "#" && !st.fg ? "color:#1d1d1f;" : "") : "");
        out += `<div class="${cls}" data-k="${r},${c}" style="left:${L[c]}px;top:${T[r]}px;width:${width}px;height:${height}px;${wrap ? "" : `line-height:${height}px;`}${css}"${title}>${check ? `<span class="box${v ? " on" : ""}"></span>` : wrap ? `<span>${shown}</span>` : shown}</div>`;
      }
    }
    return out;
  }
  private width(text: string, bold: boolean) {
    this.measure.font = `${bold ? 600 : 400} 13px -apple-system, system-ui, sans-serif`;
    return this.measure.measureText(text).width;
  }
  private squeeze(v: number, room: number, bold: boolean): string | null {
    for (let d = 9; d > 0; d--) {
      const t = general(v, d);
      if (Math.abs(v) >= 10 ** d) return null;
      if (this.width(t, bold) <= room) return t;
    }
    return null;
  }

  /** Selection, fill preview and the coloured outlines of a formula's references. */
  private overlay() {
    const b = this.box(), s = this.sheet.sel, L = this.left, T = this.top;
    const at = (r: Rect) => {
      const r2 = Math.min(r.r2, this.nRows - 1), c2 = Math.min(r.c2, this.nCols - 1);
      return `left:${L[r.c1] - 1}px;top:${T[r.r1] - 1}px;width:${L[c2 + 1] - L[r.c1] + 1}px;height:${T[r2 + 1] - T[r.r1] + 1}px`;
    };
    let html = "";
    const multi = b.r1 !== b.r2 || b.c1 !== b.c2;
    if (multi) html += `<div class="sel" style="${at(b)}"></div>`;
    if (!this.editing) html += `<div class="cur" style="${at({ r1: s.r, c1: s.c, r2: s.r, c2: s.c })}"></div>`;
    if (this.clip?.cut && this.clip.sheet === this.sheet) html += `<div class="ants" style="${at(this.clip.box)}"></div>`;
    if (this.fillTo) html += `<div class="fill" style="${at(this.fillTo)}"></div>`;
    if (this.editing) {
      this.refs().forEach((x) => { if (x.box && x.box.r1 < this.nRows && x.box.c1 < this.nCols) html += `<div class="ref k${x.color}" style="${at(x.box)}"></div>`; });
    } else html += `<div class="knob" style="left:${L[Math.min(b.c2, this.nCols - 1) + 1] - 4}px;top:${T[Math.min(b.r2, this.nRows - 1) + 1] - 4}px"></div>`;
    for (const pane of Object.values(this.panes)) {
      pane.querySelector(".over-layer")?.remove();
      pane.insertAdjacentHTML("beforeend", `<div class="over-layer">${html}</div>`);
    }
    for (const el of this.cols.querySelectorAll<HTMLElement>(".ch")) { const c = +el.dataset.c!; el.classList.toggle("on", c >= b.c1 && c <= b.c2); }
    for (const el of this.rows.querySelectorAll<HTMLElement>(".rh")) { const r = +el.dataset.r!; el.classList.toggle("on", r >= b.r1 && r <= b.r2); }
  }

  // Selection

  box(): Rect {
    const { r, c, r2, c2 } = this.sheet.sel;
    return { r1: Math.min(r, r2), c1: Math.min(c, c2), r2: Math.max(r, r2), c2: Math.max(c, c2) };
  }
  select(sel: Partial<Sel>, reveal = true) {
    const next = { ...this.sheet.sel, ...sel };
    if (sel.r !== undefined && sel.r2 === undefined) next.r2 = sel.r;
    if (sel.c !== undefined && sel.c2 === undefined) next.c2 = sel.c;
    this.sheet.sel = next;
    if ((next.r2 >= this.nRows && next.r2 < MAX_ROWS - 1) || (next.c2 >= this.nCols && next.c2 < MAX_COLS - 1)) { this.layout(); this.window = ""; }
    if (reveal) this.reveal(next.r2, next.c2);
    this.draw();
    this.overlay();
    this.placeInput();
    this.showContents();
    this.showStats();
    this.onSelect();
  }
  private reveal(r: number, c: number) {
    const el = this.scroller, L = this.left, T = this.top;
    r = Math.min(r, this.nRows - 1); c = Math.min(c, this.nCols - 1);
    if (r >= this.fr) {
      const room = el.clientHeight - HEAD_H;
      if (T[r] - this.frozenH < el.scrollTop) el.scrollTop = T[r] - this.frozenH;
      else if (T[r + 1] + 2 > el.scrollTop + room) el.scrollTop = T[r + 1] + 2 - room;
    }
    if (c >= this.fc) {
      const room = el.clientWidth - HEAD_W;
      if (L[c] - this.frozenW < el.scrollLeft) el.scrollLeft = L[c] - this.frozenW;
      else if (L[c + 1] + 2 > el.scrollLeft + room) el.scrollLeft = L[c + 1] + 2 - room;
    }
  }
  /**
   * Runs f over the selected cells, skipping filtered rows and the empty space past the content.
   * With `beyond`, empty cells count too, and a whole row or column gets a generous stretch of them.
   */
  each(f: (r: number, c: number) => void, beyond = false) {
    const b = this.box(), ext = this.store.engine.extent(this.sheet);
    let { r2, c2 } = b, r = ext.r, c = ext.c;
    if (!beyond) for (const k of this.sheet.cells.keys()) { r = Math.max(r, rowOf(k)); c = Math.max(c, colOf(k)); }
    if (!beyond || r2 === MAX_ROWS - 1) r2 = Math.min(r2, beyond ? Math.max(r, c2 === MAX_COLS - 1 ? 99 : 499) : r);
    if (!beyond || c2 === MAX_COLS - 1) c2 = Math.min(c2, beyond ? Math.max(c, 51) : c);
    for (let r = b.r1; r <= r2; r++) if (!this.hidden.has(r)) for (let c = b.c1; c <= c2; c++) f(r, c);
  }
  private showContents() {
    const s = this.sheet.sel, b = this.box();
    const cols = b.r1 === 0 && b.r2 === MAX_ROWS - 1, rows = b.c1 === 0 && b.c2 === MAX_COLS - 1;
    this.where.textContent = b.r1 === b.r2 && b.c1 === b.c2 ? a1(s.r, s.c) : cols && rows ? "All" : cols ? `${colName(b.c1)}:${colName(b.c2)}` : rows ? `${b.r1 + 1}:${b.r2 + 1}` : `${a1(b.r1, b.c1)}:${a1(b.r2, b.c2)}`;
    if (this.editing) return;
    const text = this.contents(s.r, s.c);
    this.bar.ta.value = text;
    this.bar.paint(this.colour(text));
  }
  private contents(r: number, c: number) {
    const cell = this.sheet.cells.get(keyOf(r, c));
    return hasContent(cell) ? editText(cell) : "";
  }
  private showStats() {
    const b = this.box();
    let n = 0, sum = 0, filled = 0, min = Infinity, max = -Infinity, st: Fmt | undefined;
    if (b.r1 !== b.r2 || b.c1 !== b.c2) this.each((r, c) => {
      const v = this.store.value(this.sheet, r, c);
      if (v !== null) filled++;
      if (typeof v !== "number") return;
      if (!n++) st = this.store.style(this.sheet, r, c);
      sum += v; min = Math.min(min, v); max = Math.max(max, v);
    });
    this.stats.hidden = filled < 2;
    const show = (x: number) => (st?.nf === "currency" ? (x < 0 ? "-" : "") + (st.cur ?? "") + grouped(Math.abs(x), 2) : Math.abs(x) >= 1000 ? grouped(x, Number.isInteger(x) ? 0 : 2) : general(x, 6));
    const plain = !st?.nf || st.nf === "number" || st.nf === "currency";
    this.stats.textContent = n > 1 && plain ? `Sum ${show(sum)}   Avg ${show(sum / n)}   Min ${show(min)}   Max ${show(max)}   Count ${filled}` : `Count ${filled}`;
    this.stats.dataset.sum = general(n > 1 ? sum : filled);
  }

  // Mouse

  private hit(e: { clientX: number; clientY: number }) {
    const box = this.scroller.getBoundingClientRect(), px = e.clientX - box.left - HEAD_W, py = e.clientY - box.top - HEAD_H;
    const x = px < this.frozenW ? px : px + this.scroller.scrollLeft, y = py < this.frozenH ? py : py + this.scroller.scrollTop;
    return { x, y, px, py, r: this.find(this.top, Math.max(0, y), this.nRows), c: this.find(this.left, Math.max(0, x), this.nCols) };
  }
  /** The column or row whose edge is under the pointer in a header. */
  private edge(p: ReturnType<Grid["hit"]>): { axis: "r" | "c"; i: number } | null {
    if (p.py < 0 && p.px > 4) {
      if (this.left[p.c + 1] - p.x < 5) return { axis: "c", i: p.c };
      if (p.x - this.left[p.c] < 4 && p.c) return { axis: "c", i: p.c - 1 };
    } else if (p.px < 0 && p.py > 2 && this.top[p.r + 1] - p.y < 4) return { axis: "r", i: p.r };
    return null;
  }
  private onKnob(p: { x: number; y: number }) {
    const b = this.box();
    return !this.editing && Math.abs(p.x - this.left[Math.min(b.c2, this.nCols - 1) + 1]) < 6 && Math.abs(p.y - this.top[Math.min(b.r2, this.nRows - 1) + 1]) < 6;
  }
  private hover(e: PointerEvent) {
    if (e.buttons) return;
    const p = this.hit(e), edge = this.edge(p), link = (e.target as HTMLElement).classList?.contains("link") && e.metaKey;
    this.scroller.style.cursor = edge ? (edge.axis === "c" ? "col-resize" : "row-resize") : p.px < 0 || p.py < 0 ? "default" : this.onKnob(p) ? "crosshair" : link || (e.target as HTMLElement).classList?.contains("box") ? "pointer" : "cell";
  }
  private drag(e: PointerEvent, move: (p: ReturnType<Grid["hit"]>, e: PointerEvent) => void, up?: (moved: boolean) => void) {
    let moved = false, last = e, timer = 0;
    // Keep scrolling while the pointer is held past an edge.
    const tick = () => {
      const b = this.scroller.getBoundingClientRect(), d = (v: number, lo: number, hi: number) => (v < lo ? v - lo : v > hi ? v - hi : 0);
      const dx = d(last.clientX, b.left + HEAD_W, b.right - 12), dy = d(last.clientY, b.top + HEAD_H, b.bottom - 12);
      if (!moved || (!dx && !dy)) return;
      this.scroller.scrollBy(dx / 2, dy / 2);
      move(this.hit(last), last);
    };
    timer = window.setInterval(tick, 30);
    const onMove = (m: PointerEvent) => { if (!moved && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 3) return; moved = true; last = m; move(this.hit(m), m); };
    const end = () => { clearInterval(timer); removeEventListener("pointermove", onMove); removeEventListener("pointerup", end); removeEventListener("pointercancel", end); up?.(moved); };
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
  }
  private down(e: PointerEvent) {
    if (this.input.el.contains(e.target as Node) && this.editing) return;
    const box = this.scroller.getBoundingClientRect();
    if (e.clientX > box.left + this.scroller.clientWidth || e.clientY > box.top + this.scroller.clientHeight) return;
    e.preventDefault();
    const p = this.hit(e);
    if (e.button === 2 || (e.button === 0 && e.ctrlKey)) return;
    if (e.button !== 0) return;
    const edge = this.edge(p);
    if (edge) return this.resize(e, edge.axis, edge.i);

    if (this.editing) {
      if (p.px >= 0 && p.py >= 0 && this.canPoint()) {
        this.point(p.r, p.c, e.shiftKey && this.editing.point ? undefined : [p.r, p.c]);
        this.drag(e, (q) => this.point(q.r, q.c));
        return;
      }
      this.commit();
    }
    this.focus();
    this.tabStart = null;
    if (p.px < 0 && p.py < 0) return this.select({ r: 0, c: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }, false);
    if (p.py < 0) {
      const from = e.shiftKey ? this.sheet.sel.c : p.c;
      const pick = (c: number) => this.select({ r: 0, r2: MAX_ROWS - 1, c: from, c2: c }, false);
      pick(p.c);
      return this.drag(e, (q) => pick(q.c));
    }
    if (p.px < 0) {
      const from = e.shiftKey ? this.sheet.sel.r : p.r;
      const pick = (r: number) => this.select({ c: 0, c2: MAX_COLS - 1, r: from, r2: r }, false);
      pick(p.r);
      return this.drag(e, (q) => pick(q.r));
    }
    if (this.onKnob(p)) return this.dragFill(e);
    if (e.metaKey) { const t = this.store.text(this.sheet, p.r, p.c); if (/^(https?:\/\/|mailto:)/i.test(t)) return openLink(t); }
    if (e.shiftKey) this.select({ r2: p.r, c2: p.c });
    else this.select({ r: p.r, c: p.c });
    const box2 = (e.target as HTMLElement).closest?.(".box");
    this.drag(e, (q) => { if (q.r !== this.sheet.sel.r2 || q.c !== this.sheet.sel.c2) this.select({ r2: q.r, c2: q.c }, false); }, (moved) => { if (box2 && !moved) this.toggle(); });
  }
  private resize(e: PointerEvent, axis: "r" | "c", i: number) {
    const key = axis === "c" ? "colW" : "rowH", edges = axis === "c" ? this.left : this.top, b = this.box();
    const start = edges[i + 1] - edges[i], from = axis === "c" ? e.clientX : e.clientY, tag = "size" + performance.now();
    // With several whole columns selected, size them all.
    const all = axis === "c" && b.r1 === 0 && b.r2 === MAX_ROWS - 1 && i >= b.c1 && i <= b.c2 ? Array.from({ length: b.c2 - b.c1 + 1 }, (_, k) => b.c1 + k) : [i];
    this.drag(e, (_, m) => {
      const size = Math.max(axis === "c" ? 24 : 20, Math.round(start + (axis === "c" ? m.clientX : m.clientY) - from));
      this.store.edit(this.sheet, () => this.store.setMeta(this.sheet, { [key]: { ...this.sheet.meta[key], ...Object.fromEntries(all.map((k) => [k, size])) } }), tag);
    });
  }
  private dragFill(e: PointerEvent) {
    const b = this.box();
    this.drag(e, (q) => {
      const down = Math.max(q.r - b.r2, b.r1 - q.r), across = Math.max(q.c - b.c2, b.c1 - q.c);
      this.fillTo = down <= 0 && across <= 0 ? null : down >= across ? { ...b, r1: Math.min(b.r1, q.r), r2: Math.max(b.r2, q.r) } : { ...b, c1: Math.min(b.c1, q.c), c2: Math.max(b.c2, q.c) };
      this.overlay();
    }, () => { const to = this.fillTo; this.fillTo = null; if (to) this.fill(b, to); else this.overlay(); });
  }
  private fill(from: Rect, to: Rect) {
    this.sheet.sel = { r: to.r1, c: to.c1, r2: to.r2, c2: to.c2 };
    ops.fill(this.store, this.sheet, from, to, this.isHidden);
    this.select({ r: to.r1, c: to.c1, r2: to.r2, c2: to.c2 }, false);
  }
  private double(e: MouseEvent) {
    const p = this.hit(e), edge = this.edge(p);
    if (edge?.axis === "c") return this.fit(edge.i);
    if (edge) { const { [edge.i]: _, ...rowH } = this.sheet.meta.rowH; return this.store.edit(this.sheet, () => this.store.setMeta(this.sheet, { rowH })); }
    if (p.px < 0 || p.py < 0 || (e.target as HTMLElement).closest?.(".box")) return;
    if (this.editing) return;
    if (this.onKnob(p)) {
      // Fill down as far as the neighbouring column goes.
      const b = this.box(), side = b.c1 > 0 && this.store.value(this.sheet, b.r2 + 1, b.c1 - 1) !== null ? b.c1 - 1 : b.c2 + 1;
      let r2 = b.r2;
      while (r2 + 1 < this.nRows && this.store.value(this.sheet, r2 + 1, side) !== null && this.store.value(this.sheet, r2 + 1, b.c1) === null) r2++;
      if (r2 > b.r2) this.fill(b, { ...b, r2 });
      return;
    }
    this.begin(undefined, "edit");
  }
  fit(c: number) {
    const b = this.box(), whole = b.r1 === 0 && b.r2 === MAX_ROWS - 1 && c >= b.c1 && c <= b.c2;
    const colW = { ...this.sheet.meta.colW }, ext = this.store.engine.extent(this.sheet);
    for (let k = whole ? b.c1 : c; k <= (whole ? Math.min(b.c2, Math.max(ext.c, c)) : c); k++) {
      let w = 0;
      for (let r = 0; r <= ext.r; r++) { const v = this.store.value(this.sheet, r, k); if (v !== null) { const st = this.store.style(this.sheet, r, k); w = Math.max(w, ...this.store.text(this.sheet, r, k).split("\n").map((t) => this.width(t, !!st?.b))); } }
      if (w) colW[k] = Math.min(600, Math.max(40, Math.ceil(w) + PAD * 2 + 4)); else delete colW[k];
    }
    this.store.edit(this.sheet, () => this.store.setMeta(this.sheet, { colW }));
  }
  private context(e: MouseEvent) {
    e.preventDefault();
    if (this.editing) return;
    const p = this.hit(e), b = this.box(), inHeadC = p.py < 0, inHeadR = p.px < 0;
    const inside = (inHeadC || (p.r >= b.r1 && p.r <= b.r2)) && (inHeadR || (p.c >= b.c1 && p.c <= b.c2));
    if (inHeadC && inHeadR) this.select({ r: 0, c: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }, false);
    else if (inHeadC && !(inside && b.r1 === 0 && b.r2 === MAX_ROWS - 1)) this.select({ r: 0, r2: MAX_ROWS - 1, c: p.c, c2: p.c }, false);
    else if (inHeadR && !(inside && b.c1 === 0 && b.c2 === MAX_COLS - 1)) this.select({ c: 0, c2: MAX_COLS - 1, r: p.r, r2: p.r }, false);
    else if (!inside) this.select({ r: p.r, c: p.c }, false);
    this.focus();
    const x = this.box(), rows = x.r2 - x.r1 + 1, cols = x.c2 - x.c1 + 1, s = this.sheet, m = s.meta;
    const some = (n: number, w: string) => (n === 1 ? w : `${n} ${w}s`);
    const showR = !inHeadC && x.r2 < MAX_ROWS - 1, showC = !inHeadR && x.c2 < MAX_COLS - 1, col = inHeadC ? p.c : s.sel.c;
    menu([
      { label: "Cut", key: "⌘X", run: () => this.command("cut") }, { label: "Copy", key: "⌘C", run: () => this.command("copy") },
      { label: "Paste", key: "⌘V", run: () => void this.pasteFromMenu(false) }, { label: "Paste values only", key: "⇧⌘V", run: () => void this.pasteFromMenu(true) }, "-",
      showR && { label: `Insert ${some(rows, "row")} above`, run: () => this.structure("r", x.r1, rows) }, showR && { label: `Insert ${some(rows, "row")} below`, run: () => this.structure("r", x.r2 + 1, rows) },
      showC && { label: `Insert ${some(cols, "column")} left`, run: () => this.structure("c", x.c1, cols) }, showC && { label: `Insert ${some(cols, "column")} right`, run: () => this.structure("c", x.c2 + 1, cols) },
      showR && { label: `Delete ${some(rows, "row")}`, run: () => this.structure("r", x.r1, -rows) }, showC && { label: `Delete ${some(cols, "column")}`, run: () => this.structure("c", x.c1, -cols) }, "-",
      showC && { label: "Sort A to Z", run: () => this.sort(1, col) }, showC && { label: "Sort Z to A", run: () => this.sort(-1, col) },
      showC && { label: "Filter…", checked: !!m.filters[col]?.length, run: () => this.onFilter(col, e.clientX, e.clientY) }, "-",
      showR && { label: x.r2 < 20 ? `Freeze to row ${x.r2 + 1}` : "Freeze rows", off: x.r2 >= 20, run: () => this.freeze({ fr: x.r2 + 1 }) }, showC && { label: x.c2 < 10 ? `Freeze to column ${colName(x.c2)}` : "Freeze columns", off: x.c2 >= 10, run: () => this.freeze({ fc: x.c2 + 1 }) },
      (m.fr > 0 || m.fc > 0) && { label: "Unfreeze", run: () => this.freeze({ fr: 0, fc: 0 }) }, inHeadC && { label: "Fit width", run: () => this.fit(col) },
    ], e.clientX, e.clientY);
  }
  private freeze(meta: { fr?: number; fc?: number }) { this.store.edit(this.sheet, () => this.store.setMeta(this.sheet, meta)); this.focus(); }

  // Commands

  structure(axis: "r" | "c", at: number, n: number) {
    const s = this.sheet;
    if (n < 0 && axis === "r" && this.hidden.size) {
      // Leave filtered rows alone.
      const rows = Array.from({ length: -n }, (_, i) => at + i).filter((r) => !this.hidden.has(r)).reverse();
      this.store.edit(s, () => rows.forEach((r) => ops.restructureSheet(this.store, s, "r", r, -1)));
    } else ops.restructureSheet(this.store, s, axis, at, n);
    const whole = axis === "r" ? { r: at, r2: at + Math.max(n, 1) - 1 } : { c: at, c2: at + Math.max(n, 1) - 1 };
    this.select(whole, false);
    this.focus();
  }
  sort(dir: 1 | -1, col = this.sheet.sel.c) {
    const b = this.box(), whole = b.r2 === MAX_ROWS - 1 || b.r1 === b.r2;
    let box = b;
    if (whole) {
      let r = b.r1 === b.r2 ? b.r1 : 0;
      const ext = this.store.engine.extent(this.sheet);
      while (r < ext.r && this.store.value(this.sheet, r, col) === null) r++;
      box = ops.region(this.store, this.sheet, r, col);
      box = ops.sortable(this.store, this.sheet, box);
    }
    ops.sort(this.store, this.sheet, box, col, dir);
    this.focus();
  }
  format(patch: Fmt) {
    this.store.edit(this.sheet, () => this.each((r, c) => this.store.set(this.sheet, r, c, ops.restyle(this.sheet.cells.get(keyOf(r, c)), patch)), true));
    if (!this.editing) this.focus();
  }
  flip(key: "b" | "i" | "u" | "s" | "w") {
    const { r, c } = this.sheet.sel;
    this.format({ [key]: this.sheet.cells.get(keyOf(r, c))?.s?.[key] ? undefined : 1 });
  }
  clear() {
    this.store.edit(this.sheet, () => this.each((r, c) => { const cell = this.sheet.cells.get(keyOf(r, c)); if (cell) this.store.set(this.sheet, r, c, cell.s ? (cell.s.nf === "check" && hasContent(cell) ? { s: { ...cell.s, nf: undefined } } : { s: cell.s }) : undefined); }));
  }
  private toggle() {
    const { r, c } = this.sheet.sel, on = this.store.value(this.sheet, r, c) !== true;
    this.store.edit(this.sheet, () => this.each((y, x) => { const cell = this.sheet.cells.get(keyOf(y, x)); if (cell?.s?.nf === "check" && !cell.f) this.store.set(this.sheet, y, x, { v: on, s: cell.s }); }));
  }
  /** Puts a function over the numbers above or beside the cell. */
  total(name = "SUM") {
    const s = this.sheet, b = this.box(), num = (r: number, c: number) => r >= 0 && c >= 0 && typeof this.store.value(s, r, c) === "number";
    if (b.r1 !== b.r2 && b.r2 < MAX_ROWS - 1) {
      // A selection of numbers gets its totals underneath.
      const last = this.store.value(s, b.r2, b.c1) === null ? b.r2 - 1 : b.r2;
      this.store.edit(s, () => { for (let c = b.c1; c <= b.c2; c++) this.store.set(s, last + 1, c, { ...s.cells.get(keyOf(last + 1, c)), v: undefined, f: `=${name}(${a1(b.r1, c)}:${a1(last, c)})` }); });
      return this.select({ r: last + 1, c: b.c1, r2: last + 1, c2: b.c2 });
    }
    const { r, c } = s.sel;
    let r1 = r, c1 = c;
    while (num(r1 - 1, c)) r1--;
    while (r1 === r && num(r, c1 - 1)) c1--;
    const range = r1 < r ? `${a1(r1, c)}:${a1(r - 1, c)}` : c1 < c ? `${a1(r, c1)}:${a1(r, c - 1)}` : "";
    this.begin(`=${name}(${range}`, "edit");
  }

  // Clipboard

  private command(kind: "cut" | "copy") { this.focus(); this.idle(); document.execCommand(kind); }
  private copy(cut: boolean, data: DataTransfer) {
    const b = this.box(), s = this.sheet, ext = this.store.engine.extent(s);
    b.r2 = Math.max(b.r1, Math.min(b.r2, ext.r)); b.c2 = Math.max(b.c1, Math.min(b.c2, ext.c));
    const rows = Array.from({ length: b.r2 - b.r1 + 1 }, (_, i) => b.r1 + i).filter((r) => cut || !this.hidden.has(r)), cols = Array.from({ length: b.c2 - b.c1 + 1 }, (_, i) => b.c1 + i);
    const texts = rows.map((r) => cols.map((c) => this.store.text(s, r, c)));
    const text = toDelimited(texts, "\t");
    data.setData("text/plain", text);
    data.setData("text/html", `<table>${rows.map((r, i) => `<tr>${cols.map((c, j) => { const st = this.store.style(s, r, c); return `<td style="${st?.b ? "font-weight:bold;" : ""}${st?.i ? "font-style:italic;" : ""}">${esc(texts[i][j])}</td>`; }).join("")}</tr>`).join("")}</table>`);
    this.clip = { sheet: s, box: b, rows, cut, text, cells: rows.map((r) => cols.map((c) => s.cells.get(keyOf(r, c)))), values: rows.map((r) => cols.map((c) => ({ v: this.store.value(s, r, c), s: this.store.style(s, r, c) }))) };
    this.overlay();
  }
  private async pasteFromMenu(values: boolean) {
    this.focus();
    let text: string | null = null;
    try { text = await navigator.clipboard.readText(); } catch { text = this.clip?.text ?? null; }
    if (text !== null) this.pasteText(text, values);
  }
  private pasteText(text: string, valuesOnly = false) {
    const norm = (t: string) => t.replace(/\r\n?/g, "\n").replace(/\n$/, "");
    const clip = this.clip && norm(this.clip.text) === norm(text) ? this.clip : null, s = this.sheet, b = this.box(), store = this.store;
    if (!clip && !text) return;
    const block = clip ? clip.cells : parseDelimited(text, "\t").map((row) => row.map((x) => cellFrom(x)));
    const h1 = block.length, w1 = Math.max(...block.map((r) => r.length));
    if (clip?.cut && !valuesOnly) {
      this.clip = null;
      store.edit(s, () => {
        if (clip.sheet === s) return ops.moveBlock(store, s, clip.box, b.r1, b.c1);
        clip.cells.forEach((row, y) => row.forEach((cell, x) => { store.set(clip.sheet, clip.box.r1 + y, clip.box.c1 + x, undefined); store.set(s, b.r1 + y, b.c1 + x, cell); }));
      });
      return this.select({ r: b.r1, c: b.c1, r2: b.r1 + h1 - 1, c2: b.c1 + w1 - 1 }, false);
    }
    // A bigger selection repeats what was copied when it fits evenly.
    const selH = b.r2 - b.r1 + 1, selW = b.c2 - b.c1 + 1, entire = selH === MAX_ROWS || selW === MAX_COLS;
    const H = !entire && selH % h1 === 0 ? selH : h1, W = !entire && selW % w1 === 0 ? selW : w1;
    store.edit(s, () => {
      for (let y = 0; y < H && b.r1 + y < MAX_ROWS; y++) for (let x = 0; x < W && b.c1 + x < MAX_COLS; x++) {
        const r = b.r1 + y, c = b.c1 + x, i = y % h1, j = x % w1, old = s.cells.get(keyOf(r, c));
        if (this.hidden.has(r) && H !== h1) continue;
        if (clip && valuesOnly) {
          const { v, s: st } = clip.values[i][j];
          store.set(s, r, c, { v: v === null ? undefined : v instanceof Err ? v.code : v, s: old?.s ?? (st?.nf ? { nf: st.nf, dp: st.dp, cur: st.cur } : undefined) });
        } else if (clip) store.set(s, r, c, ops.copied(clip.cells[i][j], r - clip.rows[i], c - (clip.box.c1 + j)));
        else { const cell = block[i][j]; store.set(s, r, c, cell ? { ...cell, s: { ...old?.s, ...cell.s } } : old?.s ? { s: old.s } : undefined); }
      }
    });
    this.select({ r: b.r1, c: b.c1, r2: Math.min(MAX_ROWS, b.r1 + H) - 1, c2: Math.min(MAX_COLS, b.c1 + W) - 1 }, false);
  }

  // Editing

  private get active() { return document.activeElement === this.bar.ta ? this.bar : this.input; }
  /** Opens the editor. With no text it starts from what the cell holds. */
  private begin(text: string | undefined, mode: Editing["mode"], field = this.input) {
    const { r, c } = this.sheet.sel;
    this.editing = { r, c, mode, point: null };
    this.sheet.sel = { r, c, r2: r, c2: c };
    this.reveal(r, c);
    const value = text ?? this.contents(r, c);
    if (field === this.input) this.focus();
    // Typing already put its first character in place; writing it again would break accents in progress.
    if (field.ta.value !== value) field.ta.value = value;
    if (field === this.input) field.ta.setSelectionRange(value.length, value.length);
    this.el.classList.add("editing");
    this.typed(field);
    this.draw();
  }
  private typed(field: Field) {
    const text = field.ta.value;
    if (!this.editing) {
      if (field === this.bar) return;
      this.begin(text, "enter");
      return;
    }
    this.editing.point = null;
    this.mirror(field);
  }
  private mirror(field: Field) {
    const other = field === this.bar ? this.input : this.bar, text = field.ta.value;
    other.ta.value = text;
    const html = this.colour(text);
    field.paint(html);
    other.paint(html);
    this.placeInput();
    this.overlay();
    this.suggest(field);
  }
  private placeInput() {
    const { r, c } = this.editing ?? this.sheet.sel, el = this.input.el, st = this.store.style(this.sheet, r, c);
    if (r >= this.nRows || c >= this.nCols) return;
    const x = this.left[c] + (c < this.fc ? this.scroller.scrollLeft : 0), y = this.top[r] + (r < this.fr ? this.scroller.scrollTop : 0);
    el.style.left = x - 1 + "px";
    el.style.top = y - 1 + "px";
    el.style.minWidth = this.left[c + 1] - this.left[c] + 1 + "px";
    el.style.minHeight = this.top[r + 1] - this.top[r] + 1 + "px";
    el.style.maxWidth = Math.max(this.left[c + 1] - this.left[c], this.scroller.clientWidth - HEAD_W - (x - this.scroller.scrollLeft) - 12, 160) + "px";
    el.style.fontWeight = st?.b ? "600" : "";
  }
  /** Leaves the editor, keeping what was typed. */
  finish() { if (this.editing) this.commit(); }
  private commit(move?: [number, number]) {
    const ed = this.editing;
    if (!ed) return;
    const text = this.active.ta.value, s = this.sheet;
    this.close();
    if (text !== this.contents(ed.r, ed.c)) {
      this.store.edit(s, () => {
        const cell = ops.typed(text, s.cells.get(keyOf(ed.r, ed.c)));
        this.store.set(s, ed.r, ed.c, cell);
        if (cell?.f?.includes("!")) this.store.pinNames(cell.f);
      });
    } else this.refresh();
    if (move) this.step(...move, false);
  }
  private close() {
    this.editing = null;
    this.el.classList.remove("editing");
    this.hint.hidden = true;
    this.choices = [];
    this.idle();
    if (document.activeElement === this.bar.ta) this.focus();
  }
  private cancel() { this.close(); this.refresh(); this.focus(); }

  /** The references in the formula being edited, each with its colour. */
  private refs(text = this.active.ta.value): { start: number; end: number; color: number; box: Rect | null }[] {
    if (text[0] !== "=") return [];
    const seen = new Map<string, number>();
    return tokenize(text).filter((t) => t.t === "ref").map((t) => {
      const ref = parseRef(t.s), id = refText({ ...ref, ar1: false, ac1: false, ar2: false, ac2: false }).toLowerCase();
      if (!seen.has(id)) seen.set(id, seen.size % REF_COLORS);
      const here = ref.sheet === undefined || ref.sheet.toLowerCase() === this.sheet?.name.toLowerCase();
      return { start: t.i, end: t.i + t.s.length, color: seen.get(id)!, box: here ? { r1: ref.r1 ?? 0, c1: ref.c1 ?? 0, r2: ref.r2 ?? this.nRows - 1, c2: ref.c2 ?? this.nCols - 1 } : null };
    });
  }
  private colour(text: string): string {
    if (text[0] !== "=") return esc(text);
    const colors = new Map(this.refs(text).map((x) => [x.start, x.color]));
    return tokenize(text).map((t) => (t.t === "ref" ? `<b class="k${colors.get(t.i)}">${esc(t.s)}</b>` : t.t === "str" ? `<b class="str">${esc(t.s)}</b>` : t.t === "func" ? `<b class="fn">${esc(t.s)}</b>` : esc(t.s))).join("");
  }

  /** Whether a click or arrow would put a reference at the caret. */
  private canPoint(): boolean {
    const ta = this.active.ta, text = ta.value;
    if (text[0] !== "=") return false;
    const p = this.editing!.point;
    if (p && ta.selectionStart === p.end) return true;
    const before = text.slice(0, ta.selectionStart).trimEnd();
    if ((before.match(/"/g)?.length ?? 0) % 2) return false;
    return /[=(,;+\-*/^&<>:{]$/.test(before);
  }
  private point(r: number, c: number, anchor?: [number, number]) {
    const field = this.active, ta = field.ta, ed = this.editing!, old = ed.point;
    const start = old?.start ?? ta.selectionStart, end = old?.end ?? ta.selectionEnd;
    const [ar, ac] = anchor ?? (old ? [old.r, old.c] : [r, c]);
    const b = { r1: Math.min(ar, r), c1: Math.min(ac, c), r2: Math.max(ar, r), c2: Math.max(ac, c) };
    const text = a1(b.r1, b.c1) + (b.r1 === b.r2 && b.c1 === b.c2 ? "" : ":" + a1(b.r2, b.c2));
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    ta.setSelectionRange(start + text.length, start + text.length);
    ed.point = { start, end: start + text.length, r: ar, c: ac, r2: r, c2: c };
    this.mirror(field);
    this.reveal(r, c);
  }

  // Autocomplete

  private suggest(field: Field) {
    this.choices = [];
    this.hint.hidden = true;
    const ta = field.ta, text = ta.value, at = ta.selectionStart;
    if (text[0] !== "=" || at !== ta.selectionEnd) return;
    const toks = tokenize(text), word = toks.find((t) => (t.t === "name" || t.t === "func" || t.t === "ref") && t.i + t.s.length === at);
    if (word && word.t !== "func" && /^[A-Za-z][A-Za-z.\d]*$/.test(word.s) && !this.editing?.point) this.choices = suggest(word.s);
    if (this.choices.length) {
      this.choice = 0;
      this.drawChoices(field);
      return;
    }
    // Inside a call: show its arguments, with the current one in bold.
    const stack: { name: string; arg: number }[] = [];
    for (const [i, t] of toks.entries()) {
      if (t.i >= at) break;
      if (t.t === "(") { const f = toks[i - 1]; stack.push({ name: f?.t === "func" ? f.s.toUpperCase() : "", arg: 0 }); }
      else if (t.t === ")") stack.pop();
      else if ((t.t === "," || t.t === ";") && stack.length) stack[stack.length - 1].arg++;
    }
    const call = stack.reverse().find((x) => x.name), doc = call && DOCS.get(call.name);
    if (!doc) return;
    const last = doc.args.length - 1, active = Math.min(call.arg, last);
    this.hint.innerHTML = `<div class="sig"><b>${doc.name}</b>(${doc.args.map((a, i) => (i === active ? `<mark>${esc(a)}</mark>` : esc(a))).join(", ")})</div><div class="about">${esc(doc.about)}</div>`;
    this.hint.hidden = false;
    this.placeHint(field);
  }
  private drawChoices(field: Field) {
    this.hint.replaceChildren(...this.choices.map((d, i) => h("div", { class: "opt" + (i === this.choice ? " on" : ""), onpointerdown: (e: Event) => { e.preventDefault(); this.accept(field, d); } }, h("b", {}, d.name), h("span", {}, d.about))));
    this.hint.hidden = false;
    this.placeHint(field);
  }
  private placeHint(field = this.active) {
    if (this.hint.hidden || !this.editing) return;
    const host = this.el.getBoundingClientRect(), box = field.el.getBoundingClientRect(), size = this.hint.getBoundingClientRect();
    const below = box.bottom + 4 + size.height < host.bottom || field === this.bar;
    this.hint.style.left = Math.max(4, Math.min(box.left - host.left, host.width - size.width - 8)) + "px";
    this.hint.style.top = (below ? Math.max(4, box.bottom - host.top + 4) : box.top - host.top - size.height - 4) + "px";
  }
  private accept(field: Field, d: Doc) {
    const ta = field.ta, at = ta.selectionStart, word = tokenize(ta.value).find((t) => t.i + t.s.length === at)!;
    const next = ta.value[at] === "(" ? d.name : d.name + "(";
    ta.value = ta.value.slice(0, word.i) + next + ta.value.slice(at);
    ta.setSelectionRange(word.i + next.length, word.i + next.length);
    this.typed(field);
  }

  // Keyboard

  private step(dr: number, dc: number, extend: boolean) {
    const s = this.sheet.sel, r0 = extend ? s.r2 : s.r, c0 = extend ? s.c2 : s.c;
    let r = r0 + dr;
    while (dr && r > 0 && r < this.nRows && this.hidden.has(r)) r += Math.sign(dr);
    r = Math.max(0, Math.min(MAX_ROWS - 1, r));
    const c = Math.max(0, Math.min(MAX_COLS - 1, c0 + dc));
    this.select(extend ? { r2: r, c2: c } : { r, c });
  }
  /** Cmd+arrow: to the end of this run of cells, or the start of the next. */
  private jump(dr: number, dc: number, extend: boolean) {
    const s = this.sheet.sel, ext = this.store.engine.extent(this.sheet), full = (r: number, c: number) => this.store.value(this.sheet, r, c) !== null;
    let r = extend ? s.r2 : s.r, c = extend ? s.c2 : s.c;
    const inside = (y: number, x: number) => y >= 0 && x >= 0 && y <= Math.max(ext.r, 0) && x <= Math.max(ext.c, 0);
    const run = full(r, c) && inside(r + dr, c + dc) && full(r + dr, c + dc);
    do { if (!inside(r + dr, c + dc)) { if (!run && (dr < 0 || dc < 0)) { if (dr) r = 0; else c = 0; } break; } r += dr; c += dc; } while (run ? inside(r + dr, c + dc) && full(r + dr, c + dc) : !full(r, c));
    this.select(extend ? { r2: r, c2: c } : { r, c });
  }
  private key(e: KeyboardEvent, field: Field) {
    if (e.isComposing) return;
    const cmd = e.metaKey || e.ctrlKey, k = e.key;
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    const arrow = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number]>)[k];

    if (this.editing) {
      if (this.choices.length) {
        if (k === "ArrowDown" || k === "ArrowUp") { done(); this.choice = (this.choice + (k === "ArrowDown" ? 1 : -1) + this.choices.length) % this.choices.length; return this.drawChoices(field); }
        const exact = this.choices[this.choice].name.length === tokenize(field.ta.value).find((t) => t.i + t.s.length === field.ta.selectionStart)?.s.length;
        if (k === "Tab" || (k === "Enter" && !exact && !parse(field.ta.value + ""))) { done(); return this.accept(field, this.choices[this.choice]); }
        if (k === "Enter") { done(); return this.accept(field, this.choices[this.choice]); }
        if (k === "Escape") { done(); this.choices = []; this.hint.hidden = true; return; }
      }
      if (k === "Escape") { done(); return this.cancel(); }
      if (k === "Enter") {
        done();
        if (e.altKey || (cmd && k === "Enter")) { field.ta.setRangeText("\n", field.ta.selectionStart, field.ta.selectionEnd, "end"); this.typed(field); return; }
        const back = this.tabStart;
        this.commit([e.shiftKey ? -1 : 1, 0]);
        // After filling a row with Tab, Return goes to the start of the next one.
        if (back !== null && !e.shiftKey) this.select({ r: this.sheet.sel.r, c: back });
        this.tabStart = null;
        return;
      }
      if (k === "Tab") { done(); this.tabStart ??= this.editing.c; return this.commit([0, e.shiftKey ? -1 : 1]); }
      if (cmd && k === "a") { done(); return field.ta.select(); }
      if (k === "F2") { done(); this.editing.mode = this.editing.mode === "edit" ? "enter" : "edit"; return; }
      if (k === "F4") { done(); return this.cycle(field); }
      if (arrow && this.editing.mode === "enter" && !cmd && field === this.input) {
        done();
        if (this.canPoint()) {
          const p = this.editing.point, r = Math.max(0, (p?.r2 ?? this.editing.r) + arrow[0]), c = Math.max(0, (p?.c2 ?? this.editing.c) + arrow[1]);
          return this.point(r, c, e.shiftKey && p ? [p.r, p.c] : [r, c]);
        }
        return this.commit(arrow);
      }
      if (arrow || k === "Home" || k === "End") setTimeout(() => { if (this.editing) { this.editing.point = null; this.suggest(field); } });
      return;
    }

    if (arrow) {
      done();
      this.tabStart = null;
      return cmd ? this.jump(...arrow, e.shiftKey) : this.step(...arrow, e.shiftKey);
    }
    const page = Math.max(1, Math.floor((this.scroller.clientHeight - HEAD_H) / ROW_H) - 1);
    if (cmd) {
      const run: Record<string, () => void> = {
        a: () => this.select({ r: 0, c: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }, false),
        b: () => this.flip("b"), i: () => this.flip("i"), u: () => this.flip("u"),
        d: () => this.fillKey(true), r: () => this.fillKey(false),
        ";": () => { const { r, c } = this.sheet.sel; this.store.edit(this.sheet, () => this.store.set(this.sheet, r, c, { v: Math.floor(nowSerial()), s: { ...this.sheet.cells.get(keyOf(r, c))?.s, nf: "date" } })); },
        Enter: () => this.sheet.cells.get(keyOf(this.sheet.sel.r, this.sheet.sel.c))?.s?.nf === "check" ? this.toggle() : this.begin(undefined, "edit"),
        Backspace: () => this.clear(),
      };
      if (e.shiftKey && k.toLowerCase() === "x") { done(); return this.flip("s"); }
      if (e.shiftKey && k.toLowerCase() === "v" && this.clip) { done(); return this.pasteText(this.clip.text, true); }
      if (e.shiftKey && k.toLowerCase() === "t") { done(); return this.total(); }
      const f = !e.shiftKey && run[k];
      if (f) { done(); f(); }
      return;
    }
    switch (k) {
      case "Enter": done(); { const back = this.tabStart; this.tabStart = null; if (back !== null && !e.shiftKey) this.select({ r: Math.min(MAX_ROWS - 1, this.sheet.sel.r + 1), c: back }); else this.step(e.shiftKey ? -1 : 1, 0, false); } return;
      case "Tab": done(); this.tabStart ??= this.sheet.sel.c; return this.step(0, e.shiftKey ? -1 : 1, false);
      case "Backspace": case "Delete": done(); return this.clear();
      case "F2": done(); return this.begin(undefined, "edit");
      case "Home": done(); return this.select({ r: this.sheet.sel.r, c: 0 });
      case "End": done(); return this.select({ r: this.sheet.sel.r, c: this.store.engine.extent(this.sheet).c });
      case "PageDown": done(); return this.step(page, 0, e.shiftKey);
      case "PageUp": done(); return this.step(-page, 0, e.shiftKey);
      case "Escape": done(); if (this.clip) { this.clip.cut = false; this.overlay(); } return;
      case " ": if (this.sheet.cells.get(keyOf(this.sheet.sel.r, this.sheet.sel.c))?.s?.nf === "check") { done(); this.toggle(); } return;
    }
  }
  private fillKey(down: boolean) {
    const b = this.box();
    if (down ? b.r1 === b.r2 : b.c1 === b.c2) {
      if (down ? !b.r1 : !b.c1) return;
      if (down) b.r1--; else b.c1--;
    }
    const s = this.sheet, ext = this.store.engine.extent(s);
    if (b.r2 === MAX_ROWS - 1) b.r2 = Math.max(b.r1, ext.r);
    if (b.c2 === MAX_COLS - 1) b.c2 = Math.max(b.c1, ext.c);
    // Cmd+D and Cmd+R repeat; only dragging continues a pattern.
    this.store.edit(s, () => { for (let r = b.r1; r <= b.r2; r++) for (let c = b.c1; c <= b.c2; c++) { const [y, x] = down ? [b.r1, c] : [r, b.c1]; if ((y !== r || x !== c) && !this.hidden.has(r)) this.store.set(s, r, c, ops.copied(s.cells.get(keyOf(y, x)), r - y, c - x)); } });
  }
  /** F4: A1, $A$1, A$1, $A1. */
  private cycle(field: Field) {
    const ta = field.ta, at = ta.selectionStart, t = tokenize(ta.value).find((x) => x.t === "ref" && x.i <= at && x.i + x.s.length >= at);
    if (!t) return;
    const ref = parseRef(t.s), [r, c] = ref.ar1 && ref.ac1 ? [true, false] : ref.ar1 ? [false, true] : ref.ac1 ? [false, false] : [true, true];
    const text = refText({ ...ref, ar1: r, ar2: r, ac1: c, ac2: c });
    ta.setRangeText(text, t.i, t.i + t.s.length, "end");
    this.typed(field);
  }
}

const ERRORS: Record<string, string> = {
  "#DIV/0!": "Divides by zero", "#N/A": "Not found", "#NAME?": "Not a formula this app understands. Check names, quotes and parentheses", "#VALUE!": "Expected a number but found text",
  "#REF!": "Points to a cell or sheet that does not exist", "#NUM!": "The number is out of range or has no solution", "#SPILL!": "Needs empty cells below or to the right to show every result",
  "#CIRC!": "The formula refers to itself", "#CALC!": "The result is empty or cannot be shown in a cell",
};
