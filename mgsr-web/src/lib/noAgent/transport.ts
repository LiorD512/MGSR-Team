/**
 * Transport that sends every Transfermarkt request through the site's html-proxy
 * (https://management.britsportgroup.com/api/transfermarkt/html-proxy). Cloud Run and GitHub IP ranges
 * get HTTP 202 from Transfermarkt; the site's own IP does not, which is why every other worker in this
 * repo reads TM through it. A TM block behind the proxy comes back as a 502 whose message holds the
 * upstream status; it is turned back into that status here so the scan treats it as a block and waits.
 */
import type { HtmlTransport } from '../transfermarkt';

export function makeProxyTransport(proxyUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 60_000): HtmlTransport {
  return async (url, init) => {
    const target = `${proxyUrl}${proxyUrl.includes('?') ? '&' : '?'}url=${encodeURIComponent(url)}`;
    const res = await fetchImpl(
      target,
      init?.postBody
        ? { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: init.postBody, signal: AbortSignal.timeout(timeoutMs) }
        : { headers: { accept: 'text/html,application/xhtml+xml' }, signal: AbortSignal.timeout(timeoutMs) }
    );
    if (res.ok) return { status: 200, ok: true, text: () => res.text() };
    const body = await res.text().catch(() => '');
    if (/circuit breaker/i.test(body)) return { status: 503, ok: false, text: async () => body };
    const upstream = body.match(/HTTP (\d{3})/);
    return { status: upstream ? Number(upstream[1]) : res.status, ok: false, text: async () => body };
  };
}
