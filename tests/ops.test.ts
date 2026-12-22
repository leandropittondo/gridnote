import { beforeEach, describe, expect, it, vi } from "vitest";
import { a1, keyOf, parseRef } from "../src/engine/refs.ts";
import { cellFrom, fromCsv, parseDelimited, toCsv, toDelimited, toExcel } from "../src/io.ts";
import * as ops from "../src/ops.ts";
import { Sheet, Store } from "../src/store.ts";

const disk = new Map<string, string>();
vi.stubGlobal("localStorage", { setItem: (k: string, v: string) => disk.set(k, v), removeItem: (k: string) => disk.delete(k) });

let store: Store, s: Sheet;
const at = (ref: string) => { const p = parseRef(ref); return [p.r1!, p.c1!] as const; };
const put = (cells: Record<string, string>, sheet = s) => store.edit(sheet, () => { for (const [ref, t] of Object.entries(cells)) store.set(sheet, ...at(ref), cellFrom(t)); });
const text = (...refs: string[]) => refs.map((r) => store.text(s, ...at(r)));
const f = (ref: string, sheet = s) => sheet.cells.get(keyOf(...at(ref)))?.f;
const snap = () => JSON.stringify(store.sheets.map((x) => [x.meta, [...x.cells].sort((a, b) => a[0] - b[0])]));

beforeEach(() => {
  store = new Store();
  s = store.add();
  put({ A1: "Name", B1: "Qty", A2: "Nut", B2: "30", A3: "Bolt", B3: "10", A4: "Gear", B4: "20", A5: "Total", B5: "=SUM(B2:B4)" });
});

describe("editing", () => {
  it("undoes and redoes exactly", () => {
    const other = store.add();
    put({ A1: "=Stock!B5" }, other);
    store.rename(s, "Stock");
    const before = snap();
    ops.restructureSheet(store, s, "r", 1, 2);
    ops.sort(store, s, { r1: 3, c1: 0, r2: 5, c2: 1 }, 1, 1);
    const after = snap();
    expect(f("A1", other)).toBe("=Stock!B7");
    store.undo(); store.undo();
    expect(snap()).toBe(before);
    store.redo(); store.redo();
    expect(snap()).toBe(after);
  });
  it("renames a sheet inside other sheets' formulas", () => {
    store.rename(s, "Stock");
    const other = store.add();
    put({ A1: "=Stock!B5*2" }, other);
    store.rename(s, "Spare parts");
    expect(f("A1", other)).toBe("='Spare parts'!B5*2");
    expect(store.text(other, 0, 0)).toBe("120");
  });
  it("sorts a table without its header or totals", () => {
    const box = ops.sortable(store, s, ops.region(store, s, 2, 1));
    expect(box).toEqual({ r1: 1, c1: 0, r2: 3, c2: 1 });
    ops.sort(store, s, box, 1, 1);
    expect(text("A2", "A3", "A4", "A5", "B5")).toEqual(["Bolt", "Gear", "Nut", "Total", "60"]);
  });
  it("moves a block and everything pointing at it", () => {
    store.edit(s, () => ops.moveBlock(store, s, { r1: 1, c1: 1, r2: 3, c2: 1 }, 1, 3));
    expect(f("B5")).toBe("=SUM(D2:D4)");
    expect(text("B5", "B2")).toEqual(["60", ""]);
  });
  it("continues patterns when filling", () => {
    put({ D1: "1", D2: "3", E1: "Jan", F1: "Item 09", G1: "2026-01-31", H1: "=B2", G2: "2026-02-28" });
    ops.fill(store, s, { r1: 0, c1: 3, r2: 1, c2: 3 }, { r1: 0, c1: 3, r2: 3, c2: 3 }, () => false);
    ops.fill(store, s, { r1: 0, c1: 4, r2: 0, c2: 5 }, { r1: 0, c1: 4, r2: 2, c2: 5 }, () => false);
    ops.fill(store, s, { r1: 0, c1: 7, r2: 0, c2: 7 }, { r1: 0, c1: 7, r2: 2, c2: 7 }, () => false);
    expect(text("D3", "D4", "E3", "F2", "F3")).toEqual(["5", "7", "Mar", "Item 10", "Item 11"]);
    expect(f("H3")).toBe("=B4");
  });
  it("finishes formulas and keeps cell formats", () => {
    expect(ops.tidyFormula("=sum(b2:b4")).toBe("=SUM(B2:B4)");
    expect(ops.typed("5", { v: 0.1, s: { nf: "percent" } })).toEqual({ v: 0.05, s: { nf: "percent" } });
    expect(ops.typed("7", { v: 1, s: { nf: "currency", cur: "€" } })).toEqual({ v: 7, s: { nf: "currency", cur: "€" } });
    expect(ops.typed("007", { s: { nf: "text" } })).toEqual({ v: "007", s: { nf: "text" } });
    expect(ops.typed("", { v: 1 })).toBeUndefined();
  });
});

describe("files", () => {
  it("saves and reopens a sheet unchanged", () => {
    const again = Sheet.from(JSON.stringify(s));
    expect([...again.cells]).toEqual([...s.cells].sort((a, b) => a[0] - b[0]));
    expect(again.meta).toEqual(s.meta);
  });
  it("round-trips quoted text", () => {
    const rows = [["a\tb", 'say "hi"', "two\nlines"], ["", "x", ""]];
    expect(parseDelimited(toDelimited(rows, "\t"), "\t")).toEqual(rows);
  });
  it("reads CSV with commas, or semicolons and decimal commas", () => {
    const a = fromCsv("id,total\n007,\"1,200.50\"\n", "A"), b = fromCsv("nome;valor\nAna;1.234,56\n", "B");
    expect([a.cells.get(keyOf(1, 0))?.v, a.cells.get(keyOf(1, 1))?.v, b.cells.get(keyOf(1, 1))?.v]).toEqual(["007", 1200.5, 1234.56]);
  });
  it("writes results to CSV", () => expect(new TextDecoder().decode(toCsv(store, s)).split("\n")[4]).toBe("Total,60"));
  it("writes formulas Excel accepts", () => {
    expect(toExcel("=LET(x,XLOOKUP(1,A2:A,B2:B),SORT(x))")).toBe("_xlfn.LET(_xlpm.x,_xlfn.XLOOKUP(1,A2:A1048576,B2:B1048576),_xlfn._xlws.SORT(_xlpm.x))");
    expect(a1(9, 27)).toBe("AB10");
  });
});
