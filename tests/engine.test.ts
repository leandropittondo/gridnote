import { beforeEach, describe, expect, it } from "vitest";
import { Engine, type SheetData } from "../src/engine/engine.ts";
import { mapRefs, parse, restructure, shiftFormula, tokenize } from "../src/engine/parser.ts";
import { display, editText, parseInput, serial, setLocale, textFormat } from "../src/engine/format.ts";
import { keyOf, parseRef } from "../src/engine/refs.ts";
import type { Cell } from "../src/engine/values.ts";
import { Err } from "../src/engine/values.ts";
import { FUNCS } from "../src/engine/functions.ts";

const make = (id: string, name: string, rows: (string | number | boolean | null)[][]): SheetData => {
  const cells = new Map<number, Cell>();
  rows.forEach((row, r) => row.forEach((x, c) => {
    if (x === null) return;
    const p = parseInput(String(x));
    cells.set(keyOf(r, c), p.f ? { f: p.f } : { v: p.v, ...(p.nf ? { s: { nf: p.nf, dp: p.dp, cur: p.cur } } : {}) });
  }));
  return { id, name, cells };
};
const get = (e: Engine, s: SheetData, ref: string) => {
  const p = parseRef(ref), v = e.value(s, p.r1!, p.c1!);
  return v instanceof Err ? v.code : v;
};
const data = [
  ["Item", "Qty", "Price", "Kind"],
  ["Apple", 3, 1.5, "fruit"],
  ["Pear", 5, 2, "fruit"],
  ["Leek", 2, 4, "veg"],
  ["Plum", 10, 0.5, "fruit"],
];
/** Evaluates a formula in F1 beside the sample table. */
const calc = (f: string): any => {
  const s = make("a", "Main", data);
  s.cells.set(keyOf(0, 5), { f: "=" + f });
  const other = make("b", "My Budget", [[100, 200], [300, "=A1*2"]]);
  const e = new Engine(() => [s, other]);
  const size = e.arraySize(s, 0, 5);
  if (!size) return get(e, s, "F1");
  return Array.from({ length: size[0] }, (_, r) => Array.from({ length: size[1] }, (_, c) => { const v = e.value(s, r, 5 + c); return v instanceof Err ? v.code : v; }));
};

beforeEach(() => setLocale("en-US"));

describe("formulas", () => {
  const D = (y: number, m: number, d: number) => serial(y, m, d);
  const cases: [string, unknown][] = [
    ["1+2*3", 7], ["(1+2)*3", 9], ["-2^2", 4], ["2^3^2", 64], ["50%*10", 5], ["1/0", "#DIV/0!"], ['"a"&"b"&1', "ab1"], ["0.1+0.2=0.3", false],
    ["1=1", true], ['"A"="a"', true], ["1<>2", true], ["2>=2", true], ["0.3-0.2-0.1", 0], ["5-", "#NAME?"], ["NOPE(1)", "#NAME?"], ['"x"+1', "#VALUE!"], ['"5"+1', 6],
    ["SUM(B2:B5)", 20], ["SUM(B:B)", 20], ["SUM(B2:B)", 20], ["SUM(B2,B3,1)", 9], ["SUM(2:2)", 4.5], ["AVERAGE(B2:B5)", 5], ["COUNT(A:D)", 8], ["COUNTA(A:A)", 5], ["MAX(B:B)", 10], ["MIN(B:B)", 2],
    ["MEDIAN(B2:B5)", 4], ["ROUND(2.345,2)", 2.35], ["ROUND(1.005,2)", 1.01], ["ROUND(-2.5,0)", -3], ["ROUND(1234,-2)", 1200], ["ROUNDUP(2.1,0)", 3], ["ROUNDDOWN(-2.9,0)", -2], ["INT(-2.5)", -3],
    ["MOD(-3,2)", 1], ["MOD(5.5,0.5)", 0], ["CEILING(7,5)", 10], ["FLOOR(7,5)", 5], ["MROUND(7,5)", 5], ["FACT(5)", 120], ["COMBIN(5,2)", 10], ["GCD(12,18)", 6], ["LCM(4,6)", 12], ["SUMPRODUCT(B2:B5,C2:C5)", 27.5], ["SUMPRODUCT((D2:D5=\"fruit\")*B2:B5)", 18],
    ['SUMIF(D2:D5,"fruit",B2:B5)', 18], ['SUMIF(B2:B5,">3")', 15], ['COUNTIF(A:A,"P*")', 2], ['COUNTIF(D:D,"<>fruit")', 2], ['SUMIFS(B:B,D:D,"fruit",C:C,">=1.5")', 8], ['AVERAGEIF(D:D,"fruit",B:B)', 6], ['COUNTIFS(D:D,"fruit",B:B,">4")', 2], ['MAXIFS(B:B,D:D,"veg")', 2],
    ['IF(B2>2,"many","few")', "many"], ['IF(B2>5,"many")', false], ["IFERROR(1/0,9)", 9], ["IFERROR(5,9)", 5], ['IFNA(MATCH("x",A:A,0),"none")', "none"], ["IFS(FALSE,1,TRUE,2)", 2], ['SWITCH(2,1,"a",2,"b","c")', "b"], ['SWITCH(9,1,"a","z")', "z"], ["AND(TRUE,1)", true], ["OR(FALSE,0)", false], ["NOT(TRUE)", false], ["XOR(TRUE,TRUE)", false],
    ['VLOOKUP("Pear",A:C,3,FALSE)', 2], ['VLOOKUP("zzz",A2:C5,3,FALSE)', "#N/A"], ["VLOOKUP(4,{1,10;3,30;5,50},2)", 30], ['INDEX(B:B,MATCH("Leek",A:A,0))', 2], ['XLOOKUP("Plum",A:A,B:B)', 10], ['XLOOKUP("no",A:A,B:B,"none")', "none"], ["XLOOKUP(4,B2:B5,A2:A5,,-1)", "Apple"], ["XLOOKUP(4,B2:B5,A2:A5,,1)", "Pear"], ["HLOOKUP(\"Qty\",A1:D5,3,FALSE)", 5], ["MATCH(4,{1,3,5})", 2], ["CHOOSE(2,\"a\",\"b\")", "b"],
    ["SUM(OFFSET(B1,1,0,2,1))", 8], ['SUM(INDIRECT("B2:B3"))', 8], ["ROWS(A1:B7)", 7], ["COLUMNS(A1:B7)", 2], ["ROW()", 1], ["COLUMN()", 6], ["ROW(B7)", 7], ["ADDRESS(2,3)", "$C$2"], ["SUM(B2:INDEX(B:B,3))", 8],
    ["'My Budget'!A1", 100], ["'My Budget'!B2+1", 201], ["SUM('My Budget'!A:B)", 800], ["Missing!A1", "#REF!"],
    ['TEXTJOIN(", ",TRUE,A2:A4)', "Apple, Pear, Leek"], ['LEFT("hello",2)', "he"], ['RIGHT("hello",2)', "lo"], ['MID("hello",2,3)', "ell"], ['LEN("héllo")', 5], ['PROPER("ana maria")', "Ana Maria"], ['TRIM("  a   b ")', "a b"], ['SUBSTITUTE("a-b-c","-","+",2)', "a-b+c"], ['FIND("l","hello")', 3], ['SEARCH("L","hello")', 3], ['TEXTBEFORE("a@b.c","@")', "a"], ['TEXTAFTER("a.b.c",".",-1)', "c"], ['REGEXEXTRACT("inv 42","\\d+")', "42"], ['REPT("ab",3)', "ababab"], ['VALUE("$1,234.50")', 1234.5], ['EXACT("a","A")', false],
    ['TEXT(1234.5,"#,##0.00")', "1,234.50"], ['TEXT(0.256,"0.0%")', "25.6%"], ['TEXT(DATE(2026,3,5),"yyyy-mm-dd")', "2026-03-05"], ['TEXT(DATE(2026,3,5),"dddd, mmmm d")', "Thursday, March 5"], ['TEXT(0.5,"h:mm AM/PM")', "12:00 PM"], ['TEXT(-5,"0;(0)")', "(5)"], ['TEXT(5,"000")', "005"],
    ["DATE(2026,12,21)", D(2026, 12, 21)], ["DATE(2026,14,1)", D(2027, 2, 1)], ["YEAR(DATE(2026,12,21))", 2026], ["EDATE(DATE(2026,1,31),1)", D(2026, 2, 28)], ["EOMONTH(DATE(2028,1,5),1)", D(2028, 2, 29)], ["DATEDIF(DATE(2020,1,15),DATE(2026,1,14),\"Y\")", 5], ["DATEDIF(DATE(2026,1,31),DATE(2026,3,1),\"M\")", 1], ["WEEKDAY(DATE(2026,12,21))", 2], ["ISOWEEKNUM(DATE(2027,1,1))", 53], ["NETWORKDAYS(DATE(2026,12,21),DATE(2026,12,31))", 9], ["WORKDAY(DATE(2026,12,18),1)", D(2026, 12, 21)], ['DATEVALUE("2026-12-21")', D(2026, 12, 21)], ["DAYS(DATE(2026,3,1),DATE(2026,2,1))", 28],
    ["LET(x,5,y,x*2,x+y)", 15], ["LAMBDA(x,x+1)(4)", 5], ["LET(f,LAMBDA(a,a*a),f(4))", 16], ["REDUCE(0,B2:B5,LAMBDA(a,b,a+b))", 20], ["LET(f,LAMBDA(me,n,IF(n<2,1,n*me(me,n-1))),f(f,5))", 120],
    ["SEQUENCE(3)", [[1], [2], [3]]], ["SEQUENCE(2,2)", [[1, 2], [3, 4]]], ['FILTER(A2:B5,D2:D5="veg")', "Leek"], ['ROWS(FILTER(A2:A5,D2:D5="fruit"))', 3], ['FILTER(A2:A5,D2:D5="x","none")', "none"], ["B2:B5*2", [[6], [10], [4], [20]]], ["SORT(B2:B5,1,-1)", [[10], [5], [3], [2]]], ["SORT(B2:B5,1,FALSE)", [[10], [5], [3], [2]]], ["SORTBY(A2:A5,B2:B5)", [["Leek"], ["Apple"], ["Pear"], ["Plum"]]], ["UNIQUE(D2:D5)", [["fruit"], ["veg"]]], ["TRANSPOSE(B2:B3)", [[3, 5]]], ["MAP(B2:B3,LAMBDA(x,x*10))", [[30], [50]]], ["BYROW(B2:C3,SUM)", [[4.5], [7]]], ["BYCOL(B2:C5,LAMBDA(c,MAX(c)))", [[10, 4]]], ["SCAN(0,B2:B5,LAMBDA(a,b,a+b))", [[3], [8], [10], [20]]], ["SUMIF(D2:D5,UNIQUE(D2:D5),B2:B5)", [[18], [2]]], ["TAKE(B2:B5,-2)", [[2], [10]]], ["HSTACK(B2:B3,C2:C3)", [[3, 1.5], [5, 2]]], ["VSTACK({1,2},{3,4})", [[1, 2], [3, 4]]], ["{1,2;3,4}", [[1, 2], [3, 4]]], ['TEXTSPLIT("a,b;c,d",",",";")', [["a", "b"], ["c", "d"]]], ["LARGE(B2:B5,{1,2})", [[10, 5]]], ["MMULT({1,2;3,4},{5;6})", [[17], [39]]], ["IF(B2:B3>4,1,0)", [[0], [1]]], ["TOROW(B2:B3)", [[3, 5]]],
    ["ISBLANK(Z9)", true], ["ISNUMBER(B2)", true], ["ISTEXT(A2)", true], ["ISERROR(1/0)", true], ["ISNA(NA())", true], ["ISFORMULA(F1)", true], ["ISFORMULA(A1)", false], ["COUNTBLANK(A6:A8)", 3], ["SUM(B2:B5;1)", 21],
    ['HEX2DEC("FF")', 255], ["BITAND(5,3)", 1], ["STDEV({1,2,3,4})", Math.sqrt(5 / 3)], ["RANK(5,B2:B5)", 2], ["SUBTOTAL(9,B2:B5)", 20], ["LOG10(1000)", 3], ["LOG(8,2)", 3], ["PERCENTILE({1,2,3,4,5},0.5)", 3], ["CORREL({1,2,3},{2,4,6})", 1], ["FORECAST(4,{2,4,6},{1,2,3})", 8], ['DSUM(A1:D5,"Qty",H1:H2)', 20],
  ];
  it.each(cases)("=%s", (f, want) => {
    let got = calc(f);
    if (typeof want === "string" && Array.isArray(got)) got = got[0][0];
    if (typeof want === "number") expect(got).toBeCloseTo(want, 9);
    else expect(got).toEqual(want);
  });
  it("does loans and returns", () => {
    expect(calc("PMT(0.05/12,360,200000)")).toBeCloseTo(-1073.6432, 3);
    expect(calc("FV(0.05/12,120,-100)")).toBeCloseTo(15528.2279, 3);
    expect(calc("PV(0.05,10,-100)")).toBeCloseTo(772.1735, 3);
    expect(calc("NPER(0.01,-100,1000)")).toBeCloseTo(10.5886, 3);
    expect(calc("RATE(360,-1073.6432,200000)")).toBeCloseTo(0.05 / 12, 8);
    expect(calc("IPMT(0.05/12,1,360,200000)")).toBeCloseTo(-833.3333, 3);
    expect(calc("PPMT(0.05/12,1,360,200000)")).toBeCloseTo(-240.3099, 3);
    expect(calc("IRR({-100,30,40,50,20})")).toBeCloseTo(0.1533, 2);
    expect(calc("NPV(0.1,{-100,60,70})")).toBeCloseTo(11.27, 1);
    expect(calc("NORM.DIST(1,0,1,TRUE)")).toBeCloseTo(0.8413447, 6);
    expect(calc("EFFECT(0.05,12)")).toBeCloseTo(0.0511619, 6);
  });
  it("knows a lot of functions", () => expect(FUNCS.size).toBeGreaterThan(380));
});

describe("recalculation", () => {
  const engine = (rows: any[][]) => { const s = make("a", "Main", rows); return { s, e: new Engine(() => [s]) }; };
  it("follows a chain of 50,000 cells", () => {
    const { s, e } = engine([[1]]);
    for (let r = 1; r < 50_000; r++) s.cells.set(keyOf(r, 0), { f: `=A${r}+1` });
    expect(e.value(s, 49_999, 0)).toBe(50_000);
  });
  it("reports circular references", () => {
    const { s, e } = engine([["=B1", "=C1", "=A1"], ["=A2"], ["=SUM(A1:A3)"]]);
    for (const c of ["A1", "B1", "C1", "A2", "A3"]) expect(get(e, s, c)).toBe("#CIRC!");
  });
  it("reports a circle longer than the recursion limit", () => {
    const { s, e } = engine([["=A500"]]);
    for (let r = 1; r < 500; r++) s.cells.set(keyOf(r, 0), { f: `=A${r}+1` });
    expect(get(e, s, "A300")).toBe("#CIRC!");
  });
  it("spills, blocks and reads spilled cells", () => {
    const { s, e } = engine([["=SEQUENCE(3)", "=SUM(A1:A3)", "=A3*2", "=SUM(A1#)", "=A1#*2"]]);
    expect(["A2", "A3", "B1", "C1", "D1", "E3"].map((c) => get(e, s, c))).toEqual([2, 3, 6, 6, 6, 6]);
    s.cells.set(keyOf(2, 0), { v: "in the way" });
    e.invalidate();
    expect([get(e, s, "A1"), get(e, s, "A2")]).toEqual(["#SPILL!", null]);
  });
  it("spills that depend on spills settle in any order", () => {
    const { s, e } = engine([["=SORT(B1:B3,1,-1)", "=C1:C3+1", "=SEQUENCE(3)"]]);
    expect(["A1", "A2", "A3"].map((c) => get(e, s, c))).toEqual([4, 3, 2]);
  });
  it("sums 20,000 rows against a column quickly", () => {
    const { s, e } = engine([[]]);
    for (let r = 0; r < 20_000; r++) { s.cells.set(keyOf(r, 0), { v: r % 50 }); s.cells.set(keyOf(r, 1), { f: `=A${r + 1}*2` }); }
    for (let r = 0; r < 50; r++) s.cells.set(keyOf(r, 2), { f: `=SUMIF(A:A,${r},B:B)` });
    const t = performance.now();
    for (let r = 0; r < 50; r++) expect(e.value(s, r, 2)).toBe(r * 2 * 400);
    expect(performance.now() - t).toBeLessThan(2500);
  });
  it("carries number formats into results", () => {
    const { s, e } = engine([["$5", "2026-01-31", "10%"], ["$6"]]);
    expect(e.inferFormat(s, "=SUM(A1:A2)")?.nf).toBe("currency");
    expect(e.inferFormat(s, "=A1*C1")?.nf).toBe("currency");
    expect(e.inferFormat(s, "=B1+1")?.nf).toBe("date");
    expect(e.inferFormat(s, "=B1-B1")).toBeUndefined();
  });
});

describe("rewriting", () => {
  it("round-trips tokens", () => { const f = `=IF('My ''x'''!A1>1.5e3,"a""b", $B$2:C3) + LOG10(A1) % @`; expect(tokenize(f).map((t) => t.s).join("")).toBe(f); });
  it("shifts copies", () => {
    expect(shiftFormula("=A1+$B$2+C$3+SUM(A:A)", 1, 1)).toBe("=B2+$B$2+D$3+SUM(B:B)");
    expect(shiftFormula("=A1", -1, 0)).toBe("=#REF!");
    expect(shiftFormula('="A1"&LOG10(A1)', 1, 0)).toBe('="A1"&LOG10(A2)');
  });
  it("follows inserted and deleted rows and columns", () => {
    const own = (s?: string) => s === undefined;
    expect(restructure("=SUM(A2:A5)+Other!A9", own, "r", 2, 1)).toBe("=SUM(A2:A6)+Other!A9");
    expect(restructure("=SUM(A2:A5)", own, "r", 1, -1)).toBe("=SUM(A2:A4)");
    expect(restructure("=SUM(A2:A5)", own, "r", 4, -3)).toBe("=SUM(A2:A4)");
    expect(restructure("=A3", own, "r", 2, -1)).toBe("=#REF!");
    expect(restructure("=B:B+C1", own, "c", 0, 2)).toBe("=D:D+E1");
  });
  it("renames sheets", () => expect(mapRefs("=Old!A1+B2", (r) => (r.sheet === "Old" ? { ...r, sheet: "New one" } : r))).toBe("='New one'!A1+B2"));
  it("rejects nonsense", () => { for (const f of ["=", "=1+", "=(1", "=SUM(1", "=1 2", "=)"]) expect(parse(f)).toBeNull(); });
});

describe("typing", () => {
  it.each([
    ["42", { v: 42 }], ["-1,234.5", { v: -1234.5, nf: "number", dp: 1 }], ["12.5%", { v: 0.125, nf: "percent", dp: 1 }], ["$1,200", { v: 1200, nf: "currency", dp: 0, cur: "$" }], ["R$ 10.50", { v: 10.5, nf: "currency", dp: 2, cur: "R$" }], ["-$5", { v: -5, nf: "currency", dp: 0, cur: "$" }],
    ["007", { v: "007" }], ["'5", { v: "5" }], ["true", { v: true }], ["hello", { v: "hello" }], ["1,2,3", { v: "1,2,3" }], ["=A1", { f: "=A1" }], ["=", { v: "=" }], ["", {}], [".", { v: "." }], ["e5", { v: "e5" }], ["-", { v: "-" }],
    ["2026-12-21", { v: serial(2026, 12, 21), nf: "date" }], ["Dec 21, 2026", { v: serial(2026, 12, 21), nf: "date" }], ["3/4/2026", { v: serial(2026, 3, 4), nf: "date" }], ["2026-02-30", { v: "2026-02-30" }], ["14:30", { v: 14.5 / 24, nf: "time" }], ["2:30 pm", { v: 14.5 / 24, nf: "time" }],
  ])("%s", (text, want) => expect(parseInput(text)).toEqual(want));
  it("reads day-first dates outside the US", () => { setLocale("en-BR"); expect(parseInput("3/4/2026").v).toBe(serial(2026, 4, 3)); });
  it("edits what was typed", () => {
    for (const t of ["42", "12.5%", "007", "'5", "2026-12-21", "2026-12-21 14:30", "TRUE", "'=x", "0.1"]) {
      const p = parseInput(t);
      expect(editText({ v: p.v, s: { nf: p.nf } })).toBe(t);
    }
  });
  it("displays", () => {
    expect(display(1 / 3)).toBe("0.3333333333");
    expect(display(0.1 + 0.2)).toBe("0.3");
    expect(display(-1234.5, { nf: "currency", cur: "$" })).toBe("-$1,234.50");
    expect(display(0.125, { nf: "percent", dp: 1 })).toBe("12.5%");
    expect(display(serial(2026, 12, 21), { nf: "date" })).toBe("Dec 21, 2026");
    expect(display(1e20)).toBe("1E+20");
    expect(textFormat(1234567, "0.0,,\"M\"")).toBe("1.2M");
  });
});
