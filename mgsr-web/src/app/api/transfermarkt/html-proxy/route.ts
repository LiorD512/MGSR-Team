import { NextRequest, NextResponse } from 'next/server';
import { fetchHtml } from '@/lib/transfermarkt';
import { isAllowedProxyTarget, MAX_PROXY_POST_BYTES } from '@/lib/tmProxyPolicy';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/**
 * HTML proxy: fetches a Transfermarkt page through the web server's
 * header-generator pipeline (which bypasses Cloudflare TLS fingerprinting)
 * and returns the raw HTML. Used by the Android app as a fallback when
 * direct OkHttp requests are blocked.
 *
 * Only allows transfermarkt.com URLs to prevent open-proxy abuse.
 */
export async function GET(request: NextRequest) {
  try {
    const url = request.nextUrl.searchParams.get('url') || '';
    if (!url) {
      return NextResponse.json({ error: 'Missing url parameter' }, { status: 400 });
    }

    // Security: only allow transfermarkt.com URLs
    const parsed = new URL(url);
    if (!parsed.hostname.includes('transfermarkt.')) {
      return NextResponse.json({ error: 'Only transfermarkt.com URLs are allowed' }, { status: 403 });
    }

    const html = await fetchHtml(url);
    return new NextResponse(html, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  } catch (err) {
    console.error('HTML proxy error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Proxy fetch failed' },
      { status: 502 }
    );
  }
}

/**
 * POST: only Transfermarkt's advanced player search (form-urlencoded body, ?url=...). Used by the
 * No-Agent worker, which runs on IPs Transfermarkt blocks. Anything else is refused.
 */
export async function POST(request: NextRequest) {
  try {
    const url = request.nextUrl.searchParams.get('url') || '';
    if (!isAllowedProxyTarget('POST', url)) {
      return NextResponse.json({ error: 'Only the Transfermarkt player search may be posted to' }, { status: 403 });
    }
    const body = await request.text();
    if (!body || body.length > MAX_PROXY_POST_BYTES) {
      return NextResponse.json({ error: 'Missing or oversized body' }, { status: 400 });
    }
    const html = await fetchHtml(url, { postBody: body });
    return new NextResponse(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  } catch (err) {
    console.error('HTML proxy POST error:', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Proxy fetch failed' }, { status: 502 });
  }
}
