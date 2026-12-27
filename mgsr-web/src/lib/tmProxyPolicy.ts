/**
 * What the site's Transfermarkt HTML proxy may fetch.
 *  - GET: any transfermarkt page (unchanged behaviour).
 *  - POST: ONLY the advanced player search, so the proxy cannot be used to post anything else.
 */
export const TM_SEARCH_PATH = '/detailsuche/spielerdetail/suche';

export function isTransfermarktUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && /^(?:[a-z0-9-]+\.)*transfermarkt\.(?:[a-z]{2,3}|co\.uk|com\.[a-z]{2})$/i.test(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

export function isAllowedProxyTarget(method: 'GET' | 'POST', raw: string): boolean {
  const u = isTransfermarktUrl(raw);
  if (!u) return false;
  return method === 'GET' || u.pathname === TM_SEARCH_PATH;
}

/** Largest search body accepted (a real one is ~300 bytes). */
export const MAX_PROXY_POST_BYTES = 4_000;
