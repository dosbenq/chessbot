// Page counting with Vercel Web Analytics (#390). The header calls startMeasuring() once per page.
//
// What is sent is the page's path and nothing from the rest of its address: links inside the site
// carry chess positions, game numbers and mistake types there. Vercel's script adds the site the
// visitor came from, and Vercel works out the country, device and browser. It sets no cookies.
// privacy.html says all this to visitors, so change both together.

export const SCRIPT = '/_vercel/insights/script.js';

/** True on the live site and its previews. The script exists only there, not on localhost or in the prototype. */
export const isOurHost = (hostname) => /^(www\.)?gapfinder[a-z0-9-]*\.(vercel\.app|com)$/.test(hostname);

/** The visitor's browser asks sites not to count them (Do Not Track, or Global Privacy Control). */
export const asksNotToCount = (nav) => nav.doNotTrack === '1' || nav.globalPrivacyControl === true;

/** The address with its query and fragment removed, and the start page under one name. */
export function cleanUrl(address) {
  const u = new URL(address);
  return u.origin + u.pathname.replace(/\/index\.html$/, '/');
}

/**
 * Edits every event before Vercel's script sends it. Anything but a page view is dropped, and so is
 * a second view of the same page: some pages rewrite their own address while you use them.
 */
export function createBeforeSend() {
  let last = null;
  return (event) => {
    if (event.type !== 'pageview') return null;
    const url = cleanUrl(event.url);
    if (url === last) return null;
    last = url;
    return { ...event, url };
  };
}

/** Adds Vercel's script to the page. Returns whether it did. A blocked script changes nothing else. */
export function startMeasuring(win = window) {
  if (!isOurHost(win.location.hostname) || asksNotToCount(win.navigator)) return false;
  if (win.document.querySelector(`script[src="${SCRIPT}"]`)) return false;
  win.va = win.va || function va(...args) { (win.vaq = win.vaq || []).push(args); };
  win.va('beforeSend', createBeforeSend());
  // Browsers also put the page's address in a header of every request. Send only the site's name there.
  const referrer = win.document.createElement('meta');
  referrer.name = 'referrer';
  referrer.content = 'strict-origin';
  const script = win.document.createElement('script');
  script.src = SCRIPT;
  script.defer = true;
  win.document.head.append(referrer, script);
  return true;
}
