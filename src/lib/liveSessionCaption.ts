/** Keep the recent stream intact, preferring a whole-word start when trimming. */
export function appendSessionCaption(previous: string, fragment: string, limit = 1200): string {
  const text = previous + fragment;
  if (text.length <= limit) return text;
  const start = text.length - limit;
  const tail = text.slice(start);
  if (/\s/u.test(text[start - 1])) return tail;
  const boundary = tail.search(/\s/u);
  if (boundary >= 0 && boundary < Math.floor(limit / 3)) return tail.slice(boundary + 1);
  // A single exceptionally long token must stay bounded too.
  return /^[\uDC00-\uDFFF]/u.test(tail) ? tail.slice(1) : tail;
}
