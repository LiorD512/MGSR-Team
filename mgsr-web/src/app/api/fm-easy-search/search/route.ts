/**
 * POST /api/fm-easy-search/search
 * Body: FmSearchForm. Returns FM profiles from the Firestore FM index that match the form.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/fmEasyAuth';
import { searchFmIndex } from '@/lib/fmIndexServer';
import { FmInsideBlockedError, searchFmInsideLive } from '@/lib/fmInsideLive';
import { buildReasons, EMPTY_FM_FORM, isEmptyFmForm, FM_POSITIONS, type FmSearchForm } from '@/lib/fmEasySearch';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** Keep only known keys with the right type: the body is untrusted. */
function sanitizeForm(raw: unknown): FmSearchForm {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const form: FmSearchForm = { ...EMPTY_FM_FORM };
  for (const key of Object.keys(EMPTY_FM_FORM) as (keyof FmSearchForm)[]) {
    const v = src[key];
    if (key === 'position') {
      form.position = typeof v === 'string' && (FM_POSITIONS as readonly string[]).includes(v) ? v : null;
    } else if (key === 'foot') {
      form.foot = v === 'left' || v === 'right' || v === 'both' ? v : null;
    } else if (typeof v === 'string' || typeof v === 'number') {
      (form[key] as string) = String(v).slice(0, 40);
    }
  }
  return form;
}

export async function POST(request: NextRequest) {
  const denied = await requireUser(request);
  if (denied) return denied;

  const body = await request.json().catch(() => null);
  const form = sanitizeForm(body?.form ?? body);
  if (isEmptyFmForm(form)) return NextResponse.json({ error: 'Set at least one filter' }, { status: 400 });

  const source = body?.source === 'index' ? 'index' : 'live';

  try {
    if (source === 'live') {
      const live = await searchFmInsideLive(form, 60);
      return NextResponse.json({
        source,
        players: live.players.map((p) => ({ ...p, reasons: buildReasons(p, form) })),
        total: live.total,
        scanned: live.debug.rowsParsed,
        truncated: false,
        indexCount: null,
        indexImportedAt: null,
        debug: live.debug,
      });
    }
    const res = await searchFmIndex(form, 60);
    return NextResponse.json({
      source,
      players: res.players.map((p) => ({ ...p, reasons: buildReasons(p, form) })),
      total: res.total,
      scanned: res.scanned,
      truncated: res.truncated,
      indexCount: res.meta?.count ?? null,
      indexImportedAt: res.meta?.importedAt ?? null,
    });
  } catch (err) {
    console.error('[fm-easy-search] search failed:', err);
    if (err instanceof FmInsideBlockedError) return NextResponse.json({ error: err.message, blocked: true }, { status: 502 });
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Search failed' }, { status: 500 });
  }
}
