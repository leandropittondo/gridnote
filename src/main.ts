import { closePopover, h, icon, menu, popover, toast } from "./dom.ts";
import { locale, setLocale } from "./engine/format.ts";
import { colName, colOf, keyOf, rowOf } from "./engine/refs.ts";
import { type Fmt, hasContent } from "./engine/values.ts";
import { Grid } from "./grid.ts";
import { cellFrom, fromCsv, fromXlsx, toCsv, toXlsx } from "./io.ts";
import * as platform from "./platform.ts";
import { Sheet, Store } from "./store.ts";

const store = new Store();
const grid = new Grid(store);
let current: Sheet | null = null;
let trash = false;
let query = "";

// Layout

const button = (name: string, label: string, run: (e: MouseEvent) => void, cls = "") => h("button", { class: "tool " + cls, title: label, "aria-label": label, html: icon(name), onclick: run, onpointerdown: (e: Event) => e.preventDefault() });
const search = h("input", { type: "search", placeholder: "Search", "aria-label": "Search sheets", spellcheck: "false" });
const list = h("nav", { class: "list", "aria-label": "Sheets" });
const foot = h("div", { class: "foot" });
const title = h("input", { class: "title", "aria-label": "Title", spellcheck: "false" });
const stamp = h("span", { class: "stamp" });
const findBox = h("div", { class: "find", hidden: true });
const empty = h("div", { class: "empty", hidden: true });
const main = h("main", {},
  h("header", { "data-tauri-drag-region": true },
    button("sidebar", "Show or hide the list (⌘\\)", () => toggleSidebar(), "show-side"), title, stamp, h("div", { class: "gap", "data-tauri-drag-region": true }),
    button("sum", "Total (⇧⌘T)", (e) => totals(e)), button("check", "Checkbox (⇧⌘L)", () => checkbox()), button("format", "Format", (e) => formatPanel(e.currentTarget as HTMLElement)), button("more", "More", (e) => sheetMenu(e))),
  h("div", { class: "contents" }, grid.where, grid.bar.el), findBox, grid.el, empty);
document.getElementById("app")!.append(
  h("aside", {},
    h("div", { class: "side-top", "data-tauri-drag-region": true }, h("div", { class: "gap", "data-tauri-drag-region": true }), button("sidebar", "Hide the list (⌘\\)", () => toggleSidebar()), button("compose", "New sheet (⌘N)", () => create())),
    h("label", { class: "search" }, h("span", { html: icon("search") }), search), list, foot),
  main);
if (platform.isApp) document.body.classList.add("app");
const toggleSidebar = () => { document.body.classList.toggle("no-side"); localStorage.setItem("side", document.body.classList.contains("no-side") ? "0" : "1"); };
if (localStorage.getItem("side") === "0") document.body.classList.add("no-side");

// Sheets

function open(s: Sheet | null) {
  grid.finish();
  if (current && current !== s) discardIfEmpty(current);
  current = s;
  main.classList.toggle("none", !s);
  empty.hidden = !!s;
  closeFind();
  if (s) {
    grid.show(s);
    localStorage.setItem("last", s.id);
    grid.focus();
  } else empty.replaceChildren(...(trash ? ["No deleted sheets"] : [h("p", {}, "No sheets yet"), h("button", { class: "primary", onclick: () => create() }, "New Sheet")]));
  main.classList.toggle("read", !!s?.deleted);
  render();
}
/** Like Notes, a sheet with nothing in it does not stay in the list. */
function discardIfEmpty(s: Sheet) { if (!s.cells.size && !s.meta.title && !s.deleted) store.erase(s); }
function create() {
  trash = false;
  query = search.value = "";
  if (current && !current.cells.size && !current.meta.title && !current.deleted) { grid.focus(); return render(); }
  open(store.add());
}
function remove(s: Sheet) {
  const next = visible()[visible().indexOf(s) + 1] ?? visible()[visible().indexOf(s) - 1] ?? null;
  if (s === current) grid.finish();
  store.update(s, { deleted: Date.now() });
  if (s === current) open(next);
  toast(`“${s.name}” deleted`, { label: "Undo", run: () => { store.update(s, { deleted: undefined }); trash = false; open(s); } });
}
const recent = (a: Sheet, b: Sheet) => b.modified - a.modified;
function matches(s: Sheet, q: string) {
  if (!q || s.name.toLowerCase().includes(q)) return true;
  for (const c of s.cells.values()) if ((typeof c.v === "string" && c.v.toLowerCase().includes(q)) || (typeof c.v === "number" && String(c.v).includes(q)) || c.f?.toLowerCase().includes(q)) return true;
  return false;
}
const visible = () => store.sheets.filter((s) => !!s.deleted === trash && matches(s, query.trim().toLowerCase())).sort((a, b) => (trash ? 0 : +b.pinned - +a.pinned) || recent(a, b));

function group(s: Sheet): string {
  if (trash) return "Recently Deleted";
  if (s.pinned) return "Pinned";
  const d = new Date(s.modified), start = new Date();
  start.setHours(0, 0, 0, 0);
  const days = (start.getTime() - s.modified) / 86_400_000;
  if (days <= 0) return "Today";
  if (days <= 1) return "Yesterday";
  if (days <= 7) return "Previous 7 Days";
  if (days <= 30) return "Previous 30 Days";
  return d.getFullYear() === start.getFullYear() ? d.toLocaleString("en-US", { month: "long" }) : String(d.getFullYear());
}
const when = (t: number) => {
  const d = new Date(t), days = (new Date().setHours(0, 0, 0, 0) - t) / 86_400_000;
  return days <= 0 ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : days <= 6 ? d.toLocaleDateString("en-US", { weekday: "long" }) : d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(days > 300 ? { year: "numeric" } : {}) });
};
const snippets = new WeakMap<Sheet, { at: number; text: string }>();
function snippet(s: Sheet): string {
  const known = snippets.get(s);
  if (known?.at === s.modified) return known.text;
  const keys = [...s.cells].filter(([, c]) => hasContent(c) && c.s?.nf !== "check").map(([k]) => k).sort((a, b) => a - b).slice(0, 8);
  const text = keys.map((k) => store.text(s, rowOf(k), colOf(k))).filter((t) => t && t !== s.name).join("  ") || "Empty";
  snippets.set(s, { at: s.modified, text });
  return text;
}
function render() {
  const items: HTMLElement[] = [];
  let head = "";
  for (const s of visible()) {
    const g = group(s);
    if (g !== head) items.push(h("h2", {}, (head = g)));
    items.push(h("button", { class: "item" + (s === current ? " on" : ""), "aria-current": s === current ? "true" : undefined, onclick: () => { if (s !== current) open(s); else grid.focus(); }, oncontextmenu: (e: MouseEvent) => { e.preventDefault(); itemMenu(s, e.clientX, e.clientY); } },
      h("strong", {}, s.name), h("span", {}, h("time", {}, when(trash ? s.deleted! : s.modified)), snippet(s))));
  }
  if (!items.length) items.push(h("p", { class: "nothing" }, query ? "No results" : trash ? "Nothing here" : "No sheets"));
  list.replaceChildren(...items);
  const gone = store.sheets.filter((s) => s.deleted).length;
  foot.replaceChildren(...(trash ? [h("button", { html: icon("back") + "<span>All Sheets</span>", onclick: () => { trash = false; open(visible()[0] ?? null); } })]
    : gone ? [h("button", { html: icon("trash") + `<span>Recently Deleted</span><em>${gone}</em>`, onclick: () => { trash = true; open(visible()[0] ?? null); } })] : []));
  if (!current) return;
  if (document.activeElement !== title) title.value = current.meta.title;
  title.placeholder = current.name;
  title.readOnly = !!current.deleted;
  stamp.textContent = current.deleted ? "Deleted sheets are erased after 30 days" : "";
  document.title = current.name;
}
function itemMenu(s: Sheet, x: number, y: number) {
  menu(s.deleted ? [
    { label: "Recover", run: () => { store.update(s, { deleted: undefined }); trash = false; open(s); } },
    { label: "Delete forever", danger: true, run: () => { if (confirm(`Delete “${s.name}” forever? This cannot be undone.`)) { store.erase(s); if (s === current) { current = null; open(visible()[0] ?? null); } else render(); } } },
  ] : [
    { label: s.pinned ? "Unpin" : "Pin", run: () => store.update(s, { pinned: !s.pinned }) },
    { label: "Duplicate", run: () => { grid.finish(); open(store.duplicate(s)); } },
    "-", { label: "Export to Excel", run: () => void save(s, "xlsx") }, { label: "Export to CSV", run: () => void save(s, "csv") },
    "-", { label: "Delete", danger: true, run: () => remove(s) },
  ], x, y);
}
function sheetMenu(e: MouseEvent) {
  const el = e.currentTarget as HTMLElement, b = el.getBoundingClientRect(), s = current!;
  if (s.deleted) return itemMenu(s, b.right - 180, b.bottom + 6);
  const filtered = Object.values(s.meta.filters).some((v) => v.length);
  menu([
    { label: "Find", key: "⌘F", run: () => openFind() },
    { label: "Header row", checked: s.meta.fr > 0, run: () => { store.edit(s, () => store.setMeta(s, { fr: s.meta.fr ? 0 : 1 })); grid.focus(); } },
    filtered && { label: "Clear filters", run: () => { store.edit(s, () => store.setMeta(s, { filters: {} })); grid.focus(); } },
    "-", { label: s.pinned ? "Unpin" : "Pin", run: () => store.update(s, { pinned: !s.pinned }) }, { label: "Duplicate", run: () => { grid.finish(); open(store.duplicate(s)); } },
    "-", { label: "Import file…", key: "⌘O", run: () => picker.click() }, { label: "Export to Excel", run: () => void save(s, "xlsx") }, { label: "Export to CSV", run: () => void save(s, "csv") },
    "-", { label: "Delete", danger: true, run: () => remove(s) },
  ], b.right, b.bottom + 6, { right: true, owner: el });
}

// Files

async function save(s: Sheet, kind: "csv" | "xlsx") {
  grid.finish();
  try { await platform.exportFile(`${s.name.replace(/[/\\:*?"<>|]/g, "-")}.${kind}`, kind === "csv" ? toCsv(store, s) : toXlsx(store, s)); }
  catch (e) { toast("Could not export: " + e); }
}
async function load(files: Iterable<File>) {
  let last: Sheet | null = null;
  for (const f of files) {
    try {
      const name = f.name.replace(/\.[^.]+$/, "");
      if (/\.xls[xm]$/i.test(f.name)) fromXlsx(new Uint8Array(await f.arrayBuffer()), name, (n) => store.freeName(n)).reverse().forEach((s) => (last = store.add(s)));
      else if (/\.(csv|tsv|txt)$/i.test(f.name)) last = store.add(fromCsv(await f.text(), store.freeName(name)));
      else toast(`${f.name}: only .xlsx, .csv and .tsv files can be imported`);
    } catch (e) { console.error(e); toast(`Could not read ${f.name}`); }
  }
  if (last) { trash = false; open(last); }
}
const picker = h("input", { type: "file", accept: ".csv,.tsv,.txt,.xlsx,.xlsm", multiple: true, hidden: true });
picker.addEventListener("change", () => { void load([...picker.files!]); picker.value = ""; });
document.body.append(picker);
addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dropping"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
addEventListener("drop", (e) => { e.preventDefault(); document.body.classList.remove("dropping"); if (e.dataTransfer?.files.length) void load([...e.dataTransfer.files]); });

// Formatting

const NAMES = ["red", "orange", "yellow", "green", "blue", "purple", "gray"];
const active = () => { const { r, c } = current!.sel; return store.style(current!, r, c) ?? {}; };
function checkbox() { const on = active().nf === "check"; grid.format({ nf: on ? undefined : "check" }); if (on) grid.clear(); }
let redraw: (() => void) | null = null;
function formatPanel(owner: HTMLElement) {
  if (redraw) return closePopover();
  const el = h("div", { class: "format" });
  const draw = () => {
    const s = active(), hold = (e: Event) => e.preventDefault();
    const b = (label: string | null, name: string, on: boolean, run: () => void, cls = "", ic = "") => h("button", { class: cls + (on ? " on" : ""), title: name, "aria-label": name, "aria-pressed": String(on), onpointerdown: hold, onclick: run, html: ic ? icon(ic) : undefined }, label);
    const kinds: [string, string, Fmt][] = [["Automatic", "", {}], ["Number", "1,234.50", { nf: "number", dp: 2 }], ["Percent", "12%", { nf: "percent" }], ["Date", "Dec 21, 2026", { nf: "date" }], ["Time", "14:30", { nf: "time" }], ["Text", "007", { nf: "text" }]];
    const curs = [...new Set([locale.currency, "$", "€", "£", "R$"])].slice(0, 4);
    const dp = (d: number) => {
      const shown = store.text(current!, current!.sel.r, current!.sel.c), now = s.dp ?? /\.(\d+)/.exec(shown)?.[1].length ?? 0;
      grid.format({ dp: Math.max(0, Math.min(10, now + d)), ...(s.nf ? { nf: s.nf, cur: s.cur } : {}) });
    };
    el.replaceChildren(
      h("div", { class: "row seg" }, b("B", "Bold (⌘B)", !!s.b, () => grid.flip("b"), "b"), b("I", "Italic (⌘I)", !!s.i, () => grid.flip("i"), "i"), b("U", "Underline (⌘U)", !!s.u, () => grid.flip("u"), "u"), b("S", "Strikethrough (⇧⌘X)", !!s.s, () => grid.flip("s"), "s")),
      h("div", { class: "row seg" }, ...(["l", "c", "r"] as const).map((a, i) => b(null, ["Align left", "Center", "Align right"][i], s.al === a, () => grid.format({ al: s.al === a ? undefined : a }), "", ["left", "center", "right"][i])), b(null, "Wrap text", !!s.w, () => grid.flip("w"), "", "wrap")),
      h("div", { class: "row dots", "aria-label": "Text color" }, b("A", "Default text", !s.fg, () => grid.format({ fg: undefined }), "ink"), ...NAMES.map((n) => { const x = b("A", `${n} text`, s.fg === n, () => grid.format({ fg: n }), "ink"); x.style.color = `var(--ink-${n})`; return x; })),
      h("div", { class: "row dots", "aria-label": "Fill color" }, b("", "No fill", !s.bg, () => grid.format({ bg: undefined }), "none"), ...NAMES.map((n) => { const x = b("", `${n} fill`, s.bg === "bg-" + n, () => grid.format({ bg: "bg-" + n })); x.style.background = `var(--fill-${n})`; return x; })),
      h("hr"),
      ...kinds.slice(0, 2).map(([n, eg, f]) => b2(n, eg, n === "Automatic" ? !s.nf : s.nf === f.nf, f)),
      h("div", { class: "pick" }, h("span", { class: "tick" }, s.nf === "currency" ? "✓" : ""), h("span", { class: "label" }, "Currency"), ...curs.map((c) => b(c, `Currency in ${c}`, s.nf === "currency" && s.cur === c, () => grid.format({ nf: "currency", dp: s.nf === "currency" ? s.dp : 2, cur: c })))),
      ...kinds.slice(2).map(([n, eg, f]) => b2(n, eg, s.nf === f.nf || (n === "Date" && s.nf === "datetime"), f)),
      h("hr"), h("div", { class: "pick" }, h("span", { class: "tick" }), h("span", { class: "label" }, "Decimals"), b("−", "Fewer decimals", false, () => dp(-1)), b("+", "More decimals", false, () => dp(1))));
    function b2(name: string, eg: string, on: boolean, f: Fmt) {
      return h("button", { class: "kind", "aria-pressed": String(on), onpointerdown: hold, onclick: () => grid.format({ nf: undefined, dp: undefined, cur: undefined, ...f }) }, h("span", { class: "tick" }, on ? "✓" : ""), h("span", { class: "label" }, name), h("em", {}, eg));
    }
  };
  draw();
  const b = owner.getBoundingClientRect();
  // The grid stays usable while the panel is open, so cells can be picked and styled one after another.
  popover(el, b.right, b.bottom + 6, { right: true, owner: main, onclose: () => { redraw = null; owner.classList.remove("on"); } });
  owner.classList.add("on");
  redraw = draw;
}
function totals(e: MouseEvent) {
  const el = e.currentTarget as HTMLElement, b = el.getBoundingClientRect();
  menu([["Sum", "SUM"], ["Average", "AVERAGE"], ["Count", "COUNT"], ["Min", "MIN"], ["Max", "MAX"]].map(([label, f]) => ({ label, key: f === "SUM" ? "⇧⌘T" : undefined, run: () => grid.total(f) })), b.right, b.bottom + 6, { right: true, owner: el });
}
grid.onFilter = (c, x, y) => {
  const s = current!, first = Math.max(1, s.meta.fr), last = store.engine.extent(s).r, count = new Map<string, number>();
  for (let r = first; r <= last; r++) { const t = store.text(s, r, c); count.set(t, (count.get(t) ?? 0) + 1); }
  const off = new Set(s.meta.filters[c] ?? []), values = [...count.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).slice(0, 500);
  const apply = () => store.edit(s, () => { const { [c]: _, ...rest } = s.meta.filters; store.setMeta(s, { filters: off.size ? { ...rest, [c]: [...off] } : rest }); }, "filter" + c);
  const boxes = h("div", { class: "values" });
  const draw = (q = "") => boxes.replaceChildren(...values.filter((v) => v.toLowerCase().includes(q)).map((v) => {
    const box = h("input", { type: "checkbox", checked: !off.has(v) });
    box.addEventListener("change", () => { if (box.checked) off.delete(v); else off.add(v); apply(); });
    return h("label", {}, box, h("span", {}, v || "(empty)"), h("em", {}, String(count.get(v))));
  }));
  draw();
  const head = store.text(s, first - 1, c) || `Column ${colName(c)}`;
  const field = h("input", { type: "search", placeholder: `Search ${head}`, oninput: () => draw(field.value.toLowerCase()) });
  popover(h("div", { class: "filter" }, field, h("div", { class: "bulk" }, h("button", { onclick: () => { off.clear(); apply(); draw(field.value.toLowerCase()); } }, "Show all"), h("button", { onclick: () => { values.forEach((v) => off.add(v)); apply(); draw(field.value.toLowerCase()); } }, "Hide all")), boxes), x, y, { onclose: () => grid.focus() });
  field.focus();
};

// Find

const findInput = h("input", { type: "search", placeholder: "Find in sheet", "aria-label": "Find in sheet", spellcheck: "false" });
const findCount = h("span", {});
let hits: [number, number][] = [], hit = 0;
findBox.append(findInput, findCount, button("up", "Previous", () => goFind(-1)), button("down", "Next", () => goFind(1)), button("close", "Close", () => { closeFind(); grid.focus(); }));
function openFind() { grid.finish(); findBox.hidden = false; findInput.focus(); findInput.select(); if (findInput.value) runFind(); }
function closeFind() { if (findBox.hidden) return; findBox.hidden = true; grid.matches.clear(); if (current) grid.refresh(); }
function runFind(jump = true) {
  const s = current!, q = findInput.value.toLowerCase();
  hits = [];
  if (q) for (const k of new Set([...s.cells.keys(), ...store.engine.spilled(s)])) { const r = rowOf(k), c = colOf(k); if (!grid.isHidden(r) && (store.text(s, r, c).toLowerCase().includes(q) || s.cells.get(k)?.f?.toLowerCase().includes(q))) hits.push([r, c]); }
  hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  grid.matches = new Set(hits.map(([r, c]) => keyOf(r, c)));
  hit = Math.max(0, hits.findIndex(([r, c]) => r > s.sel.r || (r === s.sel.r && c >= s.sel.c)));
  grid.refresh();
  if (jump) goFind(0); else count();
}
const count = () => (findCount.textContent = !findInput.value ? "" : hits.length ? `${hit + 1} of ${hits.length}` : "None");
function goFind(d: number) { if (hits.length) { hit = (hit + d + hits.length) % hits.length; grid.select({ r: hits[hit][0], c: hits[hit][1] }); } count(); }
findInput.addEventListener("input", () => runFind());
findInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); goFind(e.shiftKey ? -1 : 1); } else if (e.key === "Escape") { e.preventDefault(); closeFind(); grid.focus(); } });

// Wiring

store.onChange = () => {
  if (current && !findBox.hidden) runFind(false); else if (current) grid.refresh();
  render();
  redraw?.();
};
let warned = false;
store.onSaveError = (e) => { console.error(e); if (!warned) toast("Could not save your last change. Free up disk space, then edit again to retry"); warned = true; setTimeout(() => (warned = false), 10_000); };
grid.onSelect = () => redraw?.();
title.addEventListener("focus", () => { grid.finish(); title.value = current!.meta.title; });
title.addEventListener("blur", () => { if (current) store.rename(current, title.value); });
title.addEventListener("keydown", (e) => { if (e.key === "Enter" || (e.key === "ArrowDown")) { e.preventDefault(); grid.focus(); } else if (e.key === "Escape") { title.value = current!.meta.title; grid.focus(); } });
search.addEventListener("input", () => { query = search.value; render(); });
search.addEventListener("keydown", (e) => { if (e.key === "Enter" && visible()[0]) open(visible()[0]); else if (e.key === "Escape") { query = search.value = ""; render(); grid.focus(); } });

addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey)) return;
  const k = e.key.toLowerCase(), typing = grid.editing || (document.activeElement as HTMLElement)?.matches?.("input");
  const run = (f: () => void) => { e.preventDefault(); f(); };
  if (k === "n" && !e.shiftKey) run(create);
  else if (k === "o") run(() => picker.click());
  else if (k === "\\") run(toggleSidebar);
  else if (k === "f" && e.altKey) run(() => { search.focus(); search.select(); });
  else if (k === "f" && current) run(openFind);
  else if (k === "s") run(() => { grid.finish(); void store.flush(); });
  else if (k === "l" && e.shiftKey && current && !typing) run(checkbox);
  else if ((k === "z" || k === "y") && !typing) run(() => {
    const s = k === "y" || e.shiftKey ? store.redo() : store.undo();
    if (!s) return;
    if (s !== current) { trash = false; open(s); } else grid.select(s.sel);
  });
});
addEventListener("pagehide", () => { grid.finish(); void store.flush(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) void store.flush(); });

function sample(): Sheet {
  const s = new Sheet(), y = new Date().getFullYear();
  s.meta = { ...s.meta, title: "Monthly budget", fr: 1, colW: { 0: 150, 1: 110, 2: 110, 3: 110, 4: 70 } };
  const cur = locale.currency, rows: string[][] = [
    ["Expense", "Planned", "Spent", "Left", "Paid"],
    ["Rent", "1800", "1800"], ["Groceries", "600", "472.35"], ["Transport", "150", "96.4"], ["Eating out", "250", "310.8"], ["Subscriptions", "60", "54.97"],
    ["Total", "=SUM(B2:B6)", "=SUM(C2:C6)", "=B7-C7"], [], ["Used so far", "=C7/B7"], ["Over plan", '=TEXTJOIN(", ",TRUE,FILTER(A2:A6,C2:C6>B2:B6,"nothing"))'], ["Year ends", `${y}-12-31`],
  ];
  rows.forEach((row, r) => row.forEach((x, c) => { const cell = cellFrom(x)!; s.cells.set(keyOf(r, c), r > 0 && r < 7 && c > 0 && c < 4 ? { ...cell, s: { nf: "currency", dp: 2, cur, ...(r === 6 ? { b: 1 } : {}) } } : { ...cell, s: r === 0 || r === 6 ? { ...cell.s, b: 1, ...(r === 0 && c ? { al: c === 4 ? "c" : "r" } : {}) } : cell.s }); }));
  for (let r = 1; r < 6; r++) { s.cells.set(keyOf(r, 3), { f: `=B${r + 1}-C${r + 1}`, s: { nf: "currency", dp: 2, cur } }); s.cells.set(keyOf(r, 4), { v: r < 3, s: { nf: "check" } }); }
  s.cells.set(keyOf(8, 1), { f: "=C7/B7", s: { nf: "percent", dp: 0 } });
  return s;
}

setLocale(await platform.region());
const bad = await store.load();
if (bad) toast(`${bad} sheet${bad > 1 ? "s" : ""} could not be read and ${bad > 1 ? "were" : "was"} left as is`);
if (!store.sheets.length && !localStorage.getItem("seen")) store.add(sample());
localStorage.setItem("seen", "1");
open(store.live().find((s) => s.id === localStorage.getItem("last")) ?? visible()[0] ?? null);
if (import.meta.env.DEV) Object.assign(window, { app: { store, grid, open, load, toXlsx } });
