import { FUNCS } from "./functions.ts";

/** What autocomplete shows. Functions missing here still work and are offered by name. */
const TEXT = `
SUM(value1, [value2, …])|Adds numbers
AVERAGE(value1, [value2, …])|Mean of numbers
COUNT(value1, [value2, …])|How many are numbers
COUNTA(value1, [value2, …])|How many are not empty
COUNTBLANK(range)|How many are empty
COUNTUNIQUE(value1, [value2, …])|How many different values
MIN(value1, [value2, …])|Smallest number
MAX(value1, [value2, …])|Largest number
MEDIAN(value1, [value2, …])|Middle number
MODE(value1, [value2, …])|Most common number
PRODUCT(value1, [value2, …])|Multiplies numbers
SUMIF(range, criterion, [sum_range])|Adds cells that match
SUMIFS(sum_range, range1, criterion1, [range2, criterion2, …])|Adds cells that match every criterion
COUNTIF(range, criterion)|Counts cells that match
COUNTIFS(range1, criterion1, [range2, criterion2, …])|Counts rows that match every criterion
AVERAGEIF(range, criterion, [average_range])|Mean of cells that match
AVERAGEIFS(average_range, range1, criterion1, …)|Mean of cells that match every criterion
MAXIFS(max_range, range1, criterion1, …)|Largest that matches
MINIFS(min_range, range1, criterion1, …)|Smallest that matches
SUMPRODUCT(array1, [array2, …])|Multiplies row by row, then adds
SUBTOTAL(function_code, range1, …)|Aggregate chosen by code: 9 is SUM, 1 is AVERAGE
ROUND(value, [places])|Rounds to a number of decimals
ROUNDUP(value, [places])|Rounds away from zero
ROUNDDOWN(value, [places])|Rounds toward zero
MROUND(value, multiple)|Rounds to the nearest multiple
CEILING(value, [multiple])|Rounds up to a multiple
FLOOR(value, [multiple])|Rounds down to a multiple
INT(value)|Rounds down to a whole number
TRUNC(value, [places])|Drops decimals
ABS(value)|Without the sign
MOD(dividend, divisor)|Remainder
POWER(base, exponent)|Raises to a power
SQRT(value)|Square root
EXP(exponent)|e to a power
LN(value)|Natural logarithm
LOG(value, [base])|Logarithm, base 10 unless given
RAND()|Random number from 0 to 1
RANDBETWEEN(low, high)|Random whole number
SEQUENCE(rows, [columns], [start], [step])|List of numbers in order
IF(test, then, [else])|One value or another
IFS(test1, value1, [test2, value2, …])|Value for the first true test
SWITCH(value, case1, result1, …, [default])|Result for the matching case
IFERROR(value, [fallback])|Replaces errors
IFNA(value, [fallback])|Replaces #N/A
AND(test1, [test2, …])|True when all are true
OR(test1, [test2, …])|True when any is true
NOT(test)|Flips true and false
LET(name1, value1, …, result)|Names values to reuse
LAMBDA(name1, …, result)|Makes a function
MAP(array1, …, lambda)|Runs a function on each value
REDUCE(initial, array, lambda)|Combines an array into one value
SCAN(initial, array, lambda)|Running result, like a running total
BYROW(array, lambda)|One result per row
BYCOL(array, lambda)|One result per column
XLOOKUP(key, lookup_range, result_range, [if_missing], [match_mode], [search_mode])|Finds a value and returns its match
VLOOKUP(key, range, column, [approximate])|Finds a row by its first column. Use FALSE for exact
HLOOKUP(key, range, row, [approximate])|Finds a column by its first row
INDEX(range, row, [column])|Value at a position
MATCH(key, range, [type])|Position of a value. Use 0 for exact
XMATCH(key, range, [match_mode], [search_mode])|Position of a value
CHOOSE(index, option1, …)|Option by number
OFFSET(start, rows, columns, [height], [width])|Range a distance away
INDIRECT(text)|Reference written as text
ROW([cell])|Row number
COLUMN([cell])|Column number
ROWS(range)|Number of rows
COLUMNS(range)|Number of columns
FILTER(range, condition, [if_empty])|Rows that match
SORT(range, [column], [order])|Sorts rows. Order is 1 or -1
SORTBY(range, by_range, [order])|Sorts by another range
UNIQUE(range)|Without repeats
TRANSPOSE(range)|Swaps rows and columns
TAKE(range, rows, [columns])|First rows, or last if negative
DROP(range, rows, [columns])|Without the first rows
HSTACK(range1, range2, …)|Joins side by side
VSTACK(range1, range2, …)|Joins one above the other
CHOOSECOLS(range, column1, …)|Only these columns
TOCOL(range)|Everything in one column
CONCAT(value1, [value2, …])|Joins text
TEXTJOIN(separator, skip_empty, value1, …)|Joins text with a separator
TEXTSPLIT(text, column_separator, [row_separator])|Splits text into cells
SPLIT(text, separator)|Splits text into cells
TEXTBEFORE(text, separator, [instance])|Text before a separator
TEXTAFTER(text, separator, [instance])|Text after a separator
LEFT(text, [count])|First characters
RIGHT(text, [count])|Last characters
MID(text, start, count)|Characters from the middle
LEN(text)|Number of characters
UPPER(text)|Capital letters
LOWER(text)|Small letters
PROPER(text)|Capitalizes Each Word
TRIM(text)|Removes extra spaces
SUBSTITUTE(text, find, replace, [instance])|Replaces text
REPLACE(text, start, count, new)|Replaces by position
FIND(find, text, [start])|Position, matching case
SEARCH(find, text, [start])|Position, ignoring case
TEXT(value, pattern)|Number or date as text: "0.00", "yyyy-mm-dd"
VALUE(text)|Text as a number
REPT(text, times)|Repeats text
REGEXMATCH(text, pattern)|Whether a pattern matches
REGEXEXTRACT(text, pattern)|First match of a pattern
REGEXREPLACE(text, pattern, replacement)|Replaces every match
TODAY()|Today's date
NOW()|Date and time now
DATE(year, month, day)|A date
YEAR(date)|Year of a date
MONTH(date)|Month, 1 to 12
DAY(date)|Day of the month
WEEKDAY(date, [type])|Day of the week, 1 is Sunday
ISOWEEKNUM(date)|Week of the year
EDATE(date, months)|Same day, months away
EOMONTH(date, months)|Last day of a month
DATEDIF(start, end, unit)|Time between dates: "D", "M" or "Y"
DAYS(end, start)|Days between dates
NETWORKDAYS(start, end, [holidays])|Working days between dates
WORKDAY(start, days, [holidays])|Date some working days away
TIME(hour, minute, second)|A time of day
HOUR(time)|Hour, 0 to 23
MINUTE(time)|Minute, 0 to 59
YEARFRAC(start, end, [basis])|Years between dates, with a fraction
PMT(rate, periods, present_value, [future_value], [type])|Payment on a loan
IPMT(rate, period, periods, present_value)|Interest part of a payment
PPMT(rate, period, periods, present_value)|Principal part of a payment
FV(rate, periods, payment, [present_value])|Future value of savings
PV(rate, periods, payment, [future_value])|What future payments are worth today
NPER(rate, payment, present_value)|Number of payments needed
RATE(periods, payment, present_value)|Interest rate per period
NPV(rate, value1, …)|Net present value
IRR(values)|Internal rate of return
XNPV(rate, values, dates)|Net present value on dates
XIRR(values, dates)|Rate of return on dates
STDEV(value1, …)|Standard deviation of a sample
VAR(value1, …)|Variance of a sample
LARGE(range, k)|k-th largest
SMALL(range, k)|k-th smallest
RANK(value, range, [ascending])|Position by size
PERCENTILE(range, fraction)|Value at a percentile
QUARTILE(range, quarter)|Value at a quartile
CORREL(range_y, range_x)|Correlation, -1 to 1
SLOPE(range_y, range_x)|Slope of the best line
FORECAST(x, range_y, range_x)|Predicts from the best line
ISBLANK(value)|Whether empty
ISNUMBER(value)|Whether a number
ISTEXT(value)|Whether text
ISERROR(value)|Whether an error
HYPERLINK(url, [label])|A link`;

export interface Doc { name: string; args: string[]; about: string }
export const DOCS = new Map<string, Doc>(TEXT.trim().split("\n").map((line) => {
  const [sig, about] = line.split("|");
  const [, name, args] = /^([^(]+)\((.*)\)$/.exec(sig)!;
  return [name, { name, args: args ? args.split(/, (?![^[]*\])/) : [], about }];
}));

export function suggest(prefix: string): Doc[] {
  const p = prefix.toUpperCase();
  const known = [...DOCS.values()].filter((d) => d.name.startsWith(p));
  known.sort((a, b) => (a.name === p ? -1 : b.name === p ? 1 : 0));
  const rest = p.length < 2 ? [] : [...FUNCS.keys()].filter((n) => n.startsWith(p) && !DOCS.has(n)).sort().map((name) => ({ name, args: [], about: "" }));
  return [...known, ...rest].slice(0, 8);
}
