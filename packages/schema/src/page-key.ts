/**
 * The key one card page is known by (S-43, S-51, S-37): the URL without fragment, tracking
 * parameters or trailing slash, host in lower case. /cards/gold, /cards/gold/ and
 * /cards/gold?utm_source=x#fees are the same page. Used both to collapse a run's finds and to
 * match a find to a published card's canonical URL.
 */
export function cardPageKey(raw: string): string {
  const url = new URL(raw);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|gclid$|fbclid$|msclkid$)/i.test(key)) url.searchParams.delete(key);
  }
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}
