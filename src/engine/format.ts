import type { Cell, Fmt, Scalar } from "./values.ts";
import { Err } from "./values.ts";

const DAY = 86_400_000;
export const serial = (y: number, m: number, d: number) => {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return t.getTime() / DAY + 25569;
};
export const toDate = (n: number) => new Date(Math.round((n - 25569) * DAY));
export const nowSerial = () => (Date.now() - new Date().getTimezoneOffset() * 60_000) / DAY + 25569;
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Set from the system region: decides what 3/4/2026 means and which currency comes first. */
export const locale = { monthFirst: true, currency: "$" };
export function setLocale(tag: string) {
  const region = /[-_]([A-Z]{2})\b/.exec(tag)?.[1] ?? "US";
  locale.monthFirst = ["US", "PH", "PR"].includes(region);
  locale.currency = ({ BR: "R$", GB: "£", JP: "¥", CN: "¥" } as Record<string, string>)[region]
    ?? (["DE", "FR", "ES", "IT", "PT", "NL", "IE", "AT", "BE", "FI", "GR"].includes(region) ? "€" : "$");
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const NUM_RE = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d*)?(?:[eE][-+]?\d+)?$/;
const plainNumber = (s: string) => (/\d/.test(s) && NUM_RE.test(s) ? +s.replace(/,/g, "") : NaN);

function ymd(y: number, m: number, d: number): number | null {
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return serial(y, m, d);
}
const fullYear = (s: string) => (s.length <= 2 ? +s + (+s < 50 ? 2000 : 1900) : +s);
const monthOf = (s: string) => {
  const i = MONTHS.findIndex((m) => m.toLowerCase() === s.toLowerCase() || m.slice(0, 3).toLowerCase() === s.toLowerCase());
  return i + 1;
};

function parseDay(s: string): number | null {
  let m;
  const thisYear = new Date().getFullYear();
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) return ymd(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})$/.exec(s))) {
    const [a, b] = [+m[1], +m[3]];
    const y = fullYear(m[4]);
    return locale.monthFirst ? ymd(y, a, b) ?? ymd(y, b, a) : ymd(y, b, a) ?? ymd(y, a, b);
  }
  if ((m = /^(\d{1,2})\/(\d{1,2})$/.exec(s))) return locale.monthFirst ? ymd(thisYear, +m[1], +m[2]) : ymd(thisYear, +m[2], +m[1]);
  if ((m = /^([A-Za-z]{3,9})\.? (\d{1,2})(?:,? (\d{4}))?$/.exec(s)) && monthOf(m[1])) return ymd(m[3] ? +m[3] : thisYear, monthOf(m[1]), +m[2]);
  if ((m = /^(\d{1,2})[ -]([A-Za-z]{3,9})\.?(?:,?[ -](\d{4}|\d{2}))?$/.exec(s)) && monthOf(m[2])) return ymd(m[3] ? fullYear(m[3]) : thisYear, monthOf(m[2]), +m[1]);
  return null;
}
function parseTime(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*([ap])m?)?$/i.exec(s);
  if (!m || +m[2] > 59 || +(m[3] ?? 0) > 59) return null;
  let h = +m[1];
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[4].toLowerCase() === "p" ? 12 : 0);
  }
  return (h * 3600 + +m[2] * 60 + +(m[3] ?? 0)) / 86400;
}
export function parseDateTime(s: string): { v: number; nf: "date" | "datetime" | "time" } | null {
  s = s.trim();
  const d = parseDay(s);
  if (d !== null) return { v: d, nf: "date" };
  const t = parseTime(s);
  if (t !== null) return { v: t, nf: "time" };
  const m = /^(.+?)(?:T|,? )(\d{1,2}:\d{2}.*?)Z?$/.exec(s);
  if (m) {
    const day = parseDay(m[1]), time = parseTime(m[2]);
    if (day !== null && time !== null) return { v: day + time, nf: "datetime" };
  }
  return null;
}

export interface Parsed { v?: number | string | boolean; f?: string; nf?: Fmt["nf"]; dp?: number; cur?: string }

/** Turns what someone typed into a value, with the number format it implies. */
export function parseInput(text: string): Parsed {
  if (text[0] === "=" && text.length > 1) return { f: text };
  if (text[0] === "'") return { v: text.slice(1) };
  const s = text.trim();
  if (!s) return text ? { v: text } : {};
  if (/^(true|false)$/i.test(s)) return { v: s.toLowerCase() === "true" };
  // Keep zip codes, phone numbers and card numbers as written.
  if (/^0\d+$/.test(s) || /^\d{16,}$/.test(s)) return { v: s };
  const decimals = (x: string) => /\.(\d+)/.exec(x)?.[1].length ?? 0;
  const n = plainNumber(s);
  if (Number.isFinite(n)) return s.includes(",") ? { v: n, nf: "number", dp: decimals(s) } : { v: n };
  let m;
  if ((m = /^(.+?)\s*%$/.exec(s))) {
    const p = plainNumber(m[1]);
    if (Number.isFinite(p)) return { v: +(p / 100).toPrecision(15), nf: "percent", dp: decimals(m[1]) };
  }
  const paren = /^\((.+)\)$/.exec(s);
  const body = paren ? paren[1] : s;
  const cm = /^([-+]?)\s*(R\$|US\$|\$|€|£|¥)\s*([-+]?.+)$/.exec(body) ?? /^([-+]?)()(.+?)\s*(€|£)$/.exec(body);
  if (cm) {
    const c = plainNumber(cm[3]);
    if (Number.isFinite(c)) {
      const v = (cm[1] === "-") !== !!paren ? -c : c;
      return { v, nf: "currency", dp: decimals(cm[3]) ? 2 : 0, cur: (cm[2] || cm[4]).replace("US$", "$") };
    }
  }
  if (paren && /[.,]/.test(body) && Number.isFinite(plainNumber(body))) return { v: -plainNumber(body), nf: "number", dp: decimals(body) };
  return parseDateTime(s) ?? { v: text };
}

/** Text to number for arithmetic: "5%", "$3" and dates all count. NaN when it is not one. */
export function textToNumber(s: string): number {
  const t = s.trim();
  if (/^\d+$/.test(t)) return +t;
  const p = parseInput(t);
  return typeof p.v === "number" ? p.v : NaN;
}

export function general(n: number, digits = 15): string {
  if (!Number.isFinite(n)) return "#NUM!";
  const x = +n.toPrecision(digits);
  const a = Math.abs(x);
  if (a !== 0 && (a >= 1e15 || a < 1e-9)) return x.toExponential().replace("e+", "E+").replace("e-", "E-").replace(/(\.\d{8})\d+/, "$1");
  return String(x === 0 ? 0 : x);
}
export const grouped = (n: number, dp: number) => {
  // Nudge so 1.005 rounds to 1.01, as people expect.
  const r = roundTo(n, dp);
  return (r === 0 ? 0 : r).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
};
export function roundTo(n: number, dp: number): number {
  const a = Math.abs(n);
  if (a >= 1e21 || (a < 1e-6 && a > 0)) return Math.round(n * 10 ** dp) / 10 ** dp;
  const shift = (x: number, by: number) => { const [m, e = "0"] = String(x).split("e"); return +`${m}e${+e + by}`; };
  return Math.sign(n) * shift(Math.round(shift(+a.toPrecision(15), dp)), -dp) || 0;
}

const dateText = (n: number) => { const d = toDate(n); return `${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}, ${d.getUTCFullYear()}`; };
const timeText = (n: number, sec = false) => {
  const d = toDate(n);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${sec || d.getUTCSeconds() ? ":" + pad(d.getUTCSeconds()) : ""}`;
};
const validDate = (n: number) => n >= 0 && n < 2_958_466;

export function display(v: Scalar, s?: Fmt): string {
  if (v === null) return "";
  if (v instanceof Err) return v.code;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "string") return v;
  switch (s?.nf) {
    case "number": return grouped(v, s.dp ?? 2);
    case "currency": { const t = grouped(Math.abs(v), s.dp ?? 2); return (v < 0 && /[1-9]/.test(t) ? "-" : "") + (s.cur ?? locale.currency) + t; }
    case "percent": return (s.dp === undefined ? general(+(v * 100).toFixed(2)) : grouped(v * 100, s.dp)) + "%";
    case "date": return validDate(v) ? dateText(v) : general(v, 10);
    case "datetime": return validDate(v) ? `${dateText(v)} ${timeText(v)}` : general(v, 10);
    case "time": return validDate(v) ? timeText(v) : general(v, 10);
  }
  return s?.dp !== undefined ? roundTo(v, s.dp).toFixed(s.dp) : general(v, 10);
}

/** What the editor shows for a cell: typing it back gives the same cell. */
export function editText(cell?: Cell): string {
  if (!cell) return "";
  if (cell.f !== undefined) return cell.f;
  const v = cell.v;
  if (v === undefined) return "";
  if (typeof v === "string") return v[0] === "'" || v[0] === "=" || parseInput(v).v !== v ? "'" + v : v;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  const nf = cell.s?.nf;
  if (nf === "percent") return general(v * 100) + "%";
  if ((nf === "date" || nf === "datetime" || nf === "time") && validDate(v)) {
    const day = toDate(v).toISOString().slice(0, 10);
    return nf === "date" ? day : nf === "time" ? timeText(v) : `${day} ${timeText(v)}`;
  }
  return general(v);
}

/** Excel's TEXT() patterns. */
export function textFormat(v: number, pattern: string): string {
  if (/^general$/i.test(pattern)) return general(v);
  const bare = pattern.replace(/"[^"]*"|\\./g, "");
  if (/[ymdhs]/i.test(bare) && !/[0#]/.test(bare)) return datePattern(v, pattern);
  const sections = pattern.split(";");
  let p = sections[0];
  let sign = v < 0 ? "-" : "";
  if (v < 0 && sections[1] !== undefined) { p = sections[1]; sign = ""; }
  else if (v === 0 && sections[2] !== undefined) p = sections[2];
  return sign + numberPattern(Math.abs(v), p);
}
function numberPattern(v: number, p: string): string {
  p = p.replace(/\[[^\]]*\]/g, "").replace(/_./g, " ").replace(/\*./g, "");
  const lit: string[] = [];
  p = p.replace(/"([^"]*)"|\\(.)/g, (_, a, b) => { lit.push(a ?? b); return String.fromCharCode(0xe000 + lit.length - 1); });
  const restore = (s: string) => s.replace(/[\ue000-\uf8ff]/g, (ch) => lit[ch.charCodeAt(0) - 0xe000]);
  const m = /[#0?](?:[#0?,]*[#0?])?(,*)(?:\.([#0?]*))?(,*)(E[+-]0+)?|()\.([#0?]+)(,*)()/.exec(p);
  if (!m) return restore(p);
  const whole = m[0];
  if (p.includes("%")) v *= 100;
  v /= 1000 ** ((m[1] ?? "") + (m[3] ?? m[7] ?? "")).length;
  const frac = m[2] ?? m[6] ?? "";
  const intPart = whole.replace(/\..*|E.*/g, "").replace(/,+$/, "");
  let out: string;
  if (m[4]) {
    const [a, e] = v.toExponential(frac.length).split("e");
    out = `${a}E${+e < 0 ? "-" : m[4][1] === "+" ? "+" : ""}${pad(Math.abs(+e), m[4].length - 2)}`;
  } else {
    let [i, f = ""] = roundTo(v, frac.length).toFixed(frac.length).split(".");
    const min = (intPart.match(/0/g) ?? []).length;
    i = i.replace(/^0+/, "").padStart(min, "0");
    if (intPart.includes(",")) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    let keep = f.length;
    while (keep > 0 && frac[keep - 1] !== "0" && f[keep - 1] === "0") keep--;
    f = f.slice(0, keep);
    out = i + (whole.includes(".") && (f || frac) ? "." + f : "");
  }
  return restore(p.slice(0, m.index) + out + p.slice(m.index + whole.length));
}
function datePattern(v: number, p: string): string {
  const d = toDate(v);
  const ampm = /am\/pm|a\/p/i.test(p);
  const toks = p.match(/"[^"]*"|\\.|\[h+\]|am\/pm|a\/p|y+|m+|d+|h+|s+|[^ymdhsa"\\[]+|./gi) ?? [];
  const isTimeTok = (t?: string) => !!t && /^(\[?h|s)/i.test(t);
  const near = (i: number, step: number) => {
    for (let j = i + step; j >= 0 && j < toks.length; j += step) if (/^[ymdhs[]/i.test(toks[j])) return toks[j];
  };
  return toks.map((t, i) => {
    const l = t.toLowerCase(), n = l.length;
    if (t[0] === '"') return t.slice(1, -1);
    if (t[0] === "\\") return t[1];
    if (/^\[h/.test(l)) return String(Math.floor(v * 24 + 1e-9));
    if (l === "am/pm") return d.getUTCHours() < 12 ? "AM" : "PM";
    if (l === "a/p") return d.getUTCHours() < 12 ? "A" : "P";
    const h = ampm ? d.getUTCHours() % 12 || 12 : d.getUTCHours();
    switch (l[0]) {
      case "y": return n <= 2 ? pad(d.getUTCFullYear() % 100) : String(d.getUTCFullYear());
      case "d": return n === 1 ? String(d.getUTCDate()) : n === 2 ? pad(d.getUTCDate()) : n === 3 ? DAYS[d.getUTCDay()].slice(0, 3) : DAYS[d.getUTCDay()];
      case "h": return n === 1 ? String(h) : pad(h);
      case "s": return n === 1 ? String(d.getUTCSeconds()) : pad(d.getUTCSeconds());
      case "m": {
        const prev = near(i, -1), next = near(i, 1);
        if (n <= 2 && ((prev && /^\[?h/i.test(prev)) || (isTimeTok(next) && next![0].toLowerCase() === "s"))) return n === 1 ? String(d.getUTCMinutes()) : pad(d.getUTCMinutes());
        const mo = d.getUTCMonth();
        return n === 1 ? String(mo + 1) : n === 2 ? pad(mo + 1) : n === 3 ? MONTHS[mo].slice(0, 3) : n === 5 ? MONTHS[mo][0] : MONTHS[mo];
      }
    }
    return t;
  }).join("");
}
