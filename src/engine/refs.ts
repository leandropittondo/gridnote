export const MAX_COLS = 1024;
export const MAX_ROWS = 100_000;

export const keyOf = (r: number, c: number) => r * MAX_COLS + c;
export const rowOf = (k: number) => Math.floor(k / MAX_COLS);
export const colOf = (k: number) => k % MAX_COLS;

export function colName(c: number): string {
  let s = "";
  for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
  return s;
}
export function colIndex(s: string): number {
  let n = 0;
  for (const ch of s.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}
export const a1 = (r: number, c: number) => colName(c) + (r + 1);

/** A reference as written. A null row or column means that side is open: A:A, 1:1, A2:A. */
export interface Ref {
  sheet?: string;
  r1: number | null; c1: number | null; r2: number | null; c2: number | null;
  ar1: boolean; ac1: boolean; ar2: boolean; ac2: boolean;
  single: boolean;
}

const PART = /^(\$?)([A-Za-z]{1,3})?(\$?)(\d+)?$/;
function part(s: string) {
  const m = PART.exec(s)!;
  // "$5" puts its dollar in the first group when there is no column.
  const col = m[2] ? colIndex(m[2]) : null;
  const row = m[4] ? +m[4] - 1 : null;
  return { col, row, ac: !!m[2] && !!m[1], ar: m[2] ? !!m[3] : !!m[1] || !!m[3] };
}

export function parseRef(text: string): Ref {
  let sheet: string | undefined;
  const bang = text.lastIndexOf("!");
  if (bang >= 0) {
    sheet = text.slice(0, bang);
    if (sheet[0] === "'") sheet = sheet.slice(1, -1).replace(/''/g, "'");
    text = text.slice(bang + 1);
  }
  const [x, y] = text.split(":");
  const p = part(x);
  if (y === undefined) {
    return { sheet, r1: p.row, c1: p.col, r2: p.row, c2: p.col, ar1: p.ar, ac1: p.ac, ar2: p.ar, ac2: p.ac, single: true };
  }
  const q = part(y);
  const ref: Ref = { sheet, r1: p.row, c1: p.col, r2: q.row, c2: q.col, ar1: p.ar, ac1: p.ac, ar2: q.ar, ac2: q.ac, single: false };
  if (ref.r1 !== null && ref.r2 !== null && ref.r1 > ref.r2) [ref.r1, ref.r2, ref.ar1, ref.ar2] = [ref.r2, ref.r1, ref.ar2, ref.ar1];
  if (ref.c1 !== null && ref.c2 !== null && ref.c1 > ref.c2) [ref.c1, ref.c2, ref.ac1, ref.ac2] = [ref.c2, ref.c1, ref.ac2, ref.ac1];
  return ref;
}

export const quoteSheet = (name: string) =>
  /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) && !/^([A-Za-z]{1,3}\d+|true|false)$/i.test(name) ? name : `'${name.replace(/'/g, "''")}'`;

export function refText(ref: Ref): string {
  const side = (r: number | null, c: number | null, ar: boolean, ac: boolean) =>
    (c === null ? "" : (ac ? "$" : "") + colName(c)) + (r === null ? "" : (ar ? "$" : "") + (r + 1));
  const first = side(ref.r1, ref.c1, ref.ar1, ref.ac1);
  const body = ref.single ? first : first + ":" + side(ref.r2, ref.c2, ref.ar2, ref.ac2);
  return (ref.sheet === undefined ? "" : quoteSheet(ref.sheet) + "!") + body;
}
