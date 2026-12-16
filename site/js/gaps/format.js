// Number formatting that matches Python's (#207, story CB-15).
//
// Python's f"{x:.2f}" and round(x, 4) round the exact binary value, and a value that is
// exactly half way goes to the even digit (f"{0.125:.2f}" is "0.12", f"{2.5:.0f}" is "2").
// JavaScript's toFixed rounds those halves up, so a reason sentence could differ from the
// Python's by one digit. These two functions give Python's answers.

/** Python's format(x, f".{digits}f"). */
export function fixed(x, digits) {
  if (!Number.isFinite(x)) return String(x);
  const negative = x < 0 || Object.is(x, -0);
  // toFixed(100) is the exact decimal expansion for every double that matters here.
  const [whole, frac = ''] = Math.abs(x).toFixed(100).split('.');
  const kept = frac.slice(0, digits);
  const rest = frac.slice(digits);
  let scaled = BigInt(whole + kept);
  const half = rest[0] >= '5';
  const exactHalf = rest[0] === '5' && /^0*$/.test(rest.slice(1));
  if (half && !(exactHalf && scaled % 2n === 0n)) scaled += 1n;
  let text = scaled.toString().padStart(digits + 1, '0');
  if (digits > 0) text = `${text.slice(0, text.length - digits)}.${text.slice(text.length - digits)}`;
  return (negative ? '-' : '') + text;
}

/** Python's round(x, digits) for a float. */
export const round = (x, digits) => Number(fixed(x, digits));
