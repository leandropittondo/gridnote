import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { display, general, parseInput, toDate } from "./engine/format.ts";
import { mapRefs, shiftFormula, tokenize } from "./engine/parser.ts";
import { MAX_COLS, MAX_ROWS, a1, colOf, keyOf, parseRef, rowOf } from "./engine/refs.ts";
import { type Cell, Err, type Fmt, type Scalar, hasContent } from "./engine/values.ts";
import { Sheet, type Store } from "./store.ts";

export function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [[]];
  let field = "", quoted = false, started = false;
  const push = () => { rows[rows.length - 1].push(field); field = ""; started = false; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !started) { quoted = true; started = true; }
    else if (ch === sep) push();
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; push(); rows.push([]); }
    else { field += ch; started = true; }
  }
  push();
  if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") rows.pop();
  return rows;
}
export const toDelimited = (rows: string[][], sep: string) =>
  rows.map((row) => row.map((x) => (x.includes(sep) || /["\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x)).join(sep)).join("\n");

export function cellFrom(text: string): Cell | undefined {
  const p = parseInput(text);
  if (p.f) return { f: p.f };
  if (p.v === undefined) return undefined;
  return p.nf ? { v: p.v, s: { nf: p.nf, ...(p.dp !== undefined ? { dp: p.dp } : {}), ...(p.cur ? { cur: p.cur } : {}) } } : { v: p.v };
}

export function fromCsv(text: string, title: string): Sheet {
  text = text.replace(/^\ufeff/, "");
  const head = text.slice(0, 5000).split("\n").slice(0, 5).join("\n");
  const sep = [",", ";", "\t"].map((c) => [c, head.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const sheet = new Sheet();
  sheet.meta.title = title;
  parseDelimited(text, sep).slice(0, MAX_ROWS).forEach((row, r) => row.slice(0, MAX_COLS).forEach((x, c) => {
    // Files separated by semicolons write decimals with a comma.
    if (sep === ";" && /^-?(\d{1,3}(\.\d{3})+|\d+),\d+$/.test(x.trim())) x = x.trim().replace(/\./g, "").replace(",", ".");
    const cell = cellFrom(x);
    if (cell) sheet.cells.set(keyOf(r, c), cell);
  }));
  fitColumns(sheet);
  return sheet;
}
const fitColumns = (s: Sheet) => {
  const w: Record<number, number> = {};
  for (const [k, cell] of s.cells) if (cell.v !== undefined) { const c = colOf(k); w[c] = Math.max(w[c] ?? 0, display(cell.v, cell.s).length); }
  for (const [c, n] of Object.entries(w)) if (n * 7 + 20 > 100) s.meta.colW[+c] = Math.min(320, n * 7 + 20);
};

const plain = (v: Scalar, s?: Fmt): string => {
  if (typeof v !== "number") return display(v);
  if (s?.nf === "date") return toDate(v).toISOString().slice(0, 10);
  if (s?.nf === "datetime") return toDate(v).toISOString().slice(0, 16).replace("T", " ");
  if (s?.nf === "time") return display(v, s);
  return general(v);
};
export function toCsv(store: Store, s: Sheet): Uint8Array {
  const { r, c } = store.engine.extent(s);
  const rows = Array.from({ length: r + 1 }, (_, y) => Array.from({ length: c + 1 }, (_, x) => plain(store.value(s, y, x), store.style(s, y, x))));
  return strToU8("\ufeff" + toDelimited(rows, ",") + "\n");
}

// Excel

const xml = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** Functions Excel stores with a prefix because they came after the file format. */
const NEW = new Set(`XLOOKUP XMATCH UNIQUE SEQUENCE RANDARRAY SORTBY LET LAMBDA MAP REDUCE SCAN BYROW BYCOL MAKEARRAY TAKE DROP CHOOSECOLS CHOOSEROWS HSTACK VSTACK TOCOL TOROW
WRAPROWS WRAPCOLS EXPAND TEXTSPLIT TEXTBEFORE TEXTAFTER TEXTJOIN CONCAT IFS SWITCH MAXIFS MINIFS IFNA XOR DAYS ISOWEEKNUM NUMBERVALUE UNICODE UNICHAR FORMULATEXT ISFORMULA
STDEV.S STDEV.P VAR.S VAR.P PERCENTILE.INC PERCENTILE.EXC QUARTILE.INC QUARTILE.EXC RANK.EQ RANK.AVG MODE.SNGL NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV T.DIST T.INV FORECAST.LINEAR
CEILING.MATH FLOOR.MATH PDURATION RRI REGEXTEST REGEXEXTRACT REGEXREPLACE`.split(/\s+/));
const GOOGLE: Record<string, string> = { REGEXMATCH: "REGEXTEST", FLATTEN: "TOCOL", POW: "POWER" };
export function toExcel(f: string): string {
  return tokenize(f).slice(1).map((t) => {
    if (t.t === "func") {
      const n = GOOGLE[t.s.toUpperCase()] ?? t.s.toUpperCase();
      return n === "FILTER" || n === "SORT" ? "_xlfn._xlws." + n : NEW.has(n) ? "_xlfn." + n : n;
    }
    if (t.t === "name" && !/^(true|false)$/i.test(t.s)) return "_xlpm." + t.s;
    if (t.t === ";" && !/\{/.test(f)) return ",";
    // Excel has no open range like A2:A.
    if (t.t === "ref") return mapRefs("=" + t.s, (r) => (r.r1 !== null && r.r2 === null ? { ...r, r2: 1_048_575 } : r)).slice(1);
    return t.s;
  }).join("");
}
const fromExcel = (f: string) => "=" + f.replace(/_xlfn\.(_xlws\.)?|_xlpm\./g, "");

function formatCode(s: Fmt): string | null {
  const dec = (d: number) => (d ? "." + "0".repeat(d) : "");
  switch (s.nf) {
    case "number": return "#,##0" + dec(s.dp ?? 2);
    case "currency": { const c = `"${s.cur ?? "$"}"#,##0${dec(s.dp ?? 2)}`; return `${c};-${c}`; }
    case "percent": return "0" + dec(s.dp ?? 0) + "%";
    case "date": return "yyyy-mm-dd";
    case "datetime": return "yyyy-mm-dd hh:mm";
    case "time": return "hh:mm";
    case "text": return "@";
  }
  return s.dp !== undefined ? "0" + dec(s.dp) : null;
}
function fmtFromCode(code: string): Fmt {
  const bare = code.split(";")[0].replace(/"[^"]*"|\\.|\[(?!h|\$)[^\]]*\]/gi, "");
  const dp = /0\.(0+)/.exec(bare)?.[1].length ?? 0;
  if (/^general$/i.test(bare) || !bare) return {};
  if (bare === "@") return { nf: "text" };
  if (/%/.test(bare)) return { nf: "percent", dp };
  const cur = /(R\$|\$|€|£|¥)/.exec(code)?.[1];
  if (cur && /0/.test(bare)) return { nf: "currency", dp, cur };
  if (/[yd]/i.test(bare) || (/m/i.test(bare) && !/[hs]/i.test(bare))) return { nf: /h/i.test(bare) ? "datetime" : "date" };
  if (/h|s/i.test(bare)) return { nf: "time" };
  if (/#,##0/.test(bare)) return { nf: "number", dp };
  return /0/.test(bare) ? { dp } : {};
}

const COLORS: Record<string, string> = {
  red: "D93A3A", orange: "C9690E", yellow: "9C7A00", green: "1F8A54", blue: "2468D6", purple: "8347C9", gray: "7A7A80",
  "bg-red": "FBDADA", "bg-orange": "FCE3CB", "bg-yellow": "FBF0B9", "bg-green": "D3EFDD", "bg-blue": "D6E6FC", "bg-purple": "E9DDF8", "bg-gray": "E9E9EC",
};

export function toXlsx(store: Store, root: Sheet): Uint8Array {
  // Bring along the sheets this one refers to, so its formulas still work.
  const sheets = [root];
  for (const s of sheets) for (const cell of s.cells.values()) if (cell.f?.includes("!")) for (const t of tokenize(cell.f)) {
    const name = t.t === "ref" ? parseRef(t.s).sheet?.toLowerCase() : undefined;
    const other = name && store.live().find((x) => x.name.toLowerCase() === name);
    if (other && !sheets.includes(other)) sheets.push(other);
  }
  const used = new Set<string>(), names = new Map<string, string>();
  for (const s of sheets) {
    const base = s.name.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 28) || "Sheet";
    let n = base;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} ${i}`;
    used.add(n.toLowerCase());
    names.set(s.name.toLowerCase(), n);
  }
  const fonts = ['<font><sz val="11"/><name val="Calibri"/></font>'], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const codes: string[] = [], xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const intern = (list: string[], x: string) => { let i = list.indexOf(x); if (i < 0) i = list.push(x) - 1; return i; };
  const styleCache = new Map<string, number>();
  const styleId = (s?: Fmt): number => {
    if (!s) return 0;
    const key = JSON.stringify(s);
    let id = styleCache.get(key);
    if (id !== undefined) return id;
    const rgb = (c: string) => "FF" + (COLORS[c] ?? c.replace("#", "").toUpperCase());
    const font = intern(fonts, `<font>${s.b ? "<b/>" : ""}${s.i ? "<i/>" : ""}${s.s ? "<strike/>" : ""}${s.u ? "<u/>" : ""}<sz val="11"/>${s.fg ? `<color rgb="${rgb(s.fg)}"/>` : ""}<name val="Calibri"/></font>`);
    const fill = s.bg ? intern(fills, `<fill><patternFill patternType="solid"><fgColor rgb="${rgb(s.bg)}"/></patternFill></fill>`) : 0;
    const code = formatCode(s), num = code ? 164 + intern(codes, code) : 0;
    const align = s.al || s.w ? `<alignment${s.al ? ` horizontal="${{ l: "left", c: "center", r: "right" }[s.al]}"` : ""}${s.w ? ' wrapText="1"' : ""}/>` : "";
    id = intern(xfs, `<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"${align ? ` applyAlignment="1">${align}</xf>` : "/>"}`);
    styleCache.set(key, id);
    return id;
  };
  const files: Record<string, Uint8Array> = {};
  sheets.forEach((s, i) => {
    const rows = new Map<number, string[]>();
    const keys = new Set([...s.cells.keys(), ...store.engine.spilled(s)]);
    for (const k of [...keys].sort((a, b) => a - b)) {
      const r = rowOf(k), c = colOf(k), cell = s.cells.get(k), v = store.value(s, r, c), style = styleId(store.style(s, r, c));
      let f = "";
      if (cell?.f !== undefined) {
        const size = store.engine.arraySize(s, r, c);
        const text = xml(toExcel(mapRefs(cell.f, (ref) => (ref.sheet === undefined ? ref : { ...ref, sheet: names.get(ref.sheet.toLowerCase()) ?? ref.sheet }))));
        f = size ? `<f t="array" ref="${a1(r, c)}:${a1(r + size[0] - 1, c + size[1] - 1)}">${text}</f>` : `<f>${text}</f>`;
      }
      const at = `<c r="${a1(r, c)}"${style ? ` s="${style}"` : ""}`;
      const body = v === null ? (f ? `>${f}</c>` : "/>")
        : typeof v === "number" ? `>${f}<v>${v}</v></c>`
        : typeof v === "boolean" ? ` t="b">${f}<v>${v ? 1 : 0}</v></c>`
        : v instanceof Err ? ` t="e">${f}<v>${xml(v.code)}</v></c>`
        : f ? ` t="str">${f}<v>${xml(v)}</v></c>` : ` t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
      if (!rows.has(r)) rows.set(r, []);
      rows.get(r)!.push(at + body);
    }
    const { fr, fc, colW, rowH } = s.meta;
    const pane = fr || fc ? `<pane${fc ? ` xSplit="${fc}"` : ""}${fr ? ` ySplit="${fr}"` : ""} topLeftCell="${a1(fr, fc)}" activePane="${fr && fc ? "bottomRight" : fr ? "bottomLeft" : "topRight"}" state="frozen"/>` : "";
    const cols = Object.entries(colW).sort((a, b) => +a[0] - +b[0]).map(([c, w]) => `<col min="${+c + 1}" max="${+c + 1}" width="${(w / 7).toFixed(2)}" customWidth="1"/>`).join("");
    const body = [...rows].map(([r, cells]) => `<row r="${r + 1}"${rowH[r] ? ` ht="${rowH[r] * 0.75}" customHeight="1"` : ""}>${cells.join("")}</row>`).join("");
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(`${HEAD}<worksheet ${NS}><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>${cols ? `<cols>${cols}</cols>` : ""}<sheetData>${body}</sheetData></worksheet>`);
  });
  const list = sheets.map((s) => names.get(s.name.toLowerCase())!);
  const CT = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
  files["[Content_Types].xml"] = strToU8(`${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${CT}styles+xml"/>${list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT}worksheet+xml"/>`).join("")}</Types>`);
  files["_rels/.rels"] = strToU8(`${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RNS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  files["xl/workbook.xml"] = strToU8(`${HEAD}<workbook ${NS} xmlns:r="${RNS}"><sheets>${list.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`);
  files["xl/_rels/workbook.xml.rels"] = strToU8(`${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${RNS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId0" Type="${RNS}/styles" Target="styles.xml"/></Relationships>`);
  files["xl/styles.xml"] = strToU8(`${HEAD}<styleSheet ${NS}>${codes.length ? `<numFmts count="${codes.length}">${codes.map((c, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xml(c)}"/>`).join("")}</numFmts>` : ""}<fonts count="${fonts.length}">${fonts.join("")}</fonts><fills count="${fills.length}">${fills.join("")}</fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  return zipSync(files);
}

const BUILTIN: Record<number, string> = { 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 14: "yyyy-mm-dd", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm", 19: "h:mm:ss", 20: "h:mm", 21: "h:mm:ss", 22: "yyyy-mm-dd h:mm", 37: "#,##0", 38: "#,##0", 39: "#,##0.00", 40: "#,##0.00", 44: "$#,##0.00", 49: "@" };

export function fromXlsx(bytes: Uint8Array, title: string, freeName: (n: string) => string): Sheet[] {
  const zip = unzipSync(bytes);
  const doc = (path: string) => (zip[path] ? new DOMParser().parseFromString(strFromU8(zip[path]), "application/xml") : null);
  const all = (n: Document | Element | null | undefined, tag: string): Element[] => (n ? [...n.getElementsByTagNameNS("*", tag)] : []);
  const kid = (n: Element | undefined, tag: string) => (n ? [...n.children].find((x) => x.localName === tag) : undefined);
  const book = doc("xl/workbook.xml");
  if (!book) throw new Error("not an Excel workbook");
  const rels = new Map(all(doc("xl/_rels/workbook.xml.rels"), "Relationship").map((r) => [r.getAttribute("Id"), r.getAttribute("Target")!]));
  const phonetic = (t: Element) => t.parentElement?.localName === "rPh";
  const strings = all(doc("xl/sharedStrings.xml"), "si").map((si) => all(si, "t").filter((t) => !phonetic(t)).map((t) => t.textContent).join(""));

  const styles = doc("xl/styles.xml");
  const custom = new Map(all(styles, "numFmt").map((n) => [+n.getAttribute("numFmtId")!, n.getAttribute("formatCode")!]));
  const list = (group: string) => [...(all(styles, group)[0]?.children ?? [])];
  const on = (n: Element | undefined, tag: string) => { const x = kid(n, tag); return !!x && !["0", "false", "none"].includes(x.getAttribute("val") ?? ""); };
  const named = new Map(Object.entries(COLORS).map(([k, v]) => [v, k]));
  const color = (n: Element | undefined) => { const rgb = n?.getAttribute("rgb")?.slice(-6).toUpperCase(); return rgb ? named.get(rgb) ?? "#" + rgb : undefined; };
  const fonts = list("fonts"), fills = list("fills");
  const xfs = list("cellXfs").map((x): Fmt | undefined => {
    const id = +(x.getAttribute("numFmtId") ?? 0), font = fonts[+(x.getAttribute("fontId") ?? 0)], fill = kid(fills[+(x.getAttribute("fillId") ?? 0)], "patternFill"), al = kid(x, "alignment");
    const s: Fmt = fmtFromCode(custom.get(id) ?? BUILTIN[id] ?? "General");
    if (on(font, "b")) s.b = 1;
    if (on(font, "i")) s.i = 1;
    if (on(font, "u")) s.u = 1;
    if (on(font, "strike")) s.s = 1;
    const fg = color(kid(font, "color")), bg = fill?.getAttribute("patternType") === "solid" ? color(kid(fill, "fgColor")) : undefined;
    if (fg && fg !== "#000000") s.fg = fg;
    if (bg && bg !== "#FFFFFF") s.bg = bg;
    const h = al?.getAttribute("horizontal");
    if (h === "left" || h === "center" || h === "right") s.al = h[0] as "l" | "c" | "r";
    if (al?.getAttribute("wrapText") === "1") s.w = 1;
    return Object.keys(s).length ? s : undefined;
  });

  const tabs = all(book, "sheet"), epoch = ["1", "true"].includes(all(book, "workbookPr")[0]?.getAttribute("date1904") ?? "") ? 1462 : 0;
  const titles = new Map<string, string>(), out: Sheet[] = [], taken = new Set<string>();
  for (const tab of tabs) {
    const name = tab.getAttribute("name")!;
    let t = freeName(tabs.length === 1 ? title : name);
    for (let i = 2; taken.has(t.toLowerCase()); i++) t = `${name} ${i}`;
    taken.add(t.toLowerCase());
    titles.set(name.toLowerCase(), t);
  }
  for (const tab of tabs) {
    const target = rels.get(tab.getAttributeNS(RNS, "id"))?.replace(/^\/?(xl\/)?/, "xl/"), ws = target ? doc(target) : null;
    if (!ws) continue;
    const s = new Sheet(), shared = new Map<string, { f: string; r: number; c: number }>();
    const covered = new Set<number>();
    s.meta.title = titles.get(tab.getAttribute("name")!.toLowerCase())!;
    for (const el of all(ws, "c")) {
      const ref = parseRef(el.getAttribute("r")!), r = ref.r1!, c = ref.c1!;
      if (r >= MAX_ROWS || c >= MAX_COLS) continue;
      const type = el.getAttribute("t"), raw = kid(el, "v")?.textContent ?? null, fEl = kid(el, "f"), style = xfs[+(el.getAttribute("s") ?? 0)];
      const cell: Cell = {};
      if (style) cell.s = style;
      let f = fEl?.textContent || null;
      const si = fEl?.getAttribute("si");
      if (si && fEl!.getAttribute("t") === "shared") {
        if (f) shared.set(si, { f, r, c });
        else { const m = shared.get(si); if (m) f = shiftFormula("=" + m.f, r - m.r, c - m.c).slice(1); }
      }
      if (f && fEl?.getAttribute("t") === "array") {
        const a = parseRef(fEl.getAttribute("ref") ?? el.getAttribute("r")!);
        for (let y = a.r1!; y <= a.r2!; y++) for (let x = a.c1!; x <= a.c2!; x++) if (y !== r || x !== c) covered.add(keyOf(y, x));
      }
      if (f) cell.f = mapRefs(fromExcel(f), (x) => (x.sheet === undefined ? x : { ...x, sheet: titles.get(x.sheet.toLowerCase()) ?? x.sheet }));
      else if (covered.has(keyOf(r, c))) { /* filled by the array formula */ }
      else if (type === "s") cell.v = strings[+raw!];
      else if (type === "inlineStr") cell.v = all(kid(el, "is"), "t").map((t) => t.textContent).join("");
      else if (type === "b") cell.v = raw === "1";
      else if (type === "str" || type === "e") cell.v = raw ?? undefined;
      else if (type === "d" && raw) Object.assign(cell, cellFrom(raw));
      else if (raw !== null && raw !== "") cell.v = +raw + (epoch && /^date/.test(style?.nf ?? "") ? epoch : 0);
      if (hasContent(cell) || cell.s) s.cells.set(keyOf(r, c), cell);
    }
    for (const col of all(ws, "col")) {
      const w = Math.round(+(col.getAttribute("width") ?? 0) * 7);
      if (w) for (let c = +col.getAttribute("min")! - 1; c < Math.min(+col.getAttribute("max")!, 200); c++) s.meta.colW[c] = Math.max(24, w);
    }
    const pane = all(ws, "pane")[0];
    if (pane?.getAttribute("state") === "frozen") { s.meta.fr = Math.min(20, +(pane.getAttribute("ySplit") ?? 0)); s.meta.fc = Math.min(10, +(pane.getAttribute("xSplit") ?? 0)); }
    out.push(s);
  }
  return out;
}
