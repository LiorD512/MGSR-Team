import { NextRequest, NextResponse } from 'next/server';
import { guardMatchday } from '@/lib/matchday/v2/guard';
import { generateMatchdayV2 } from '@/lib/matchday/v2/pipeline';
import { MatchdayError } from '@/lib/matchday/pipeline';
import type { MatchdayV2Input } from '@/lib/matchday/v2/types';

export const dynamic = 'force-dynamic';
// AI cutout + kit swap + pose + sky can each take time; allow headroom.
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  const caller = await guardMatchday(request, 'generate');
  if (caller instanceof NextResponse) return caller;

  let body: MatchdayV2Input;
  try {
    body = (await request.json()) as MatchdayV2Input;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!body?.playerName || !body?.club) {
    return NextResponse.json({ error: 'playerName and club are required' }, { status: 400 });
  }
  if (!body?.design) {
    return NextResponse.json({ error: 'design is required' }, { status: 400 });
  }

  const failure = (err: unknown): { error: string; code?: string; status: number } => {
    if (err instanceof MatchdayError) {
      const status = err.code === 'NO_MATCH' ? 404 : err.code === 'NO_PLAYER_PHOTO' ? 422 : 502;
      return { error: err.message, code: err.code, status };
    }
    console.error('[matchday v2] generate error:', err);
    return { error: err instanceof Error ? err.message : 'MATCHDAY generation failed', status: 500 };
  };

  // Opt-in streaming (`?stream=1`): newline-delimited JSON with real progress events,
  // then the result (or an error). Streamed responses are not subject to the 4.5 MB
  // body limit of a normal serverless response. Without the flag nothing changes.
  if (request.nextUrl.searchParams.get('stream') === '1') {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (o: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(o)}\n`));
        try {
          const result = await generateMatchdayV2(body, (index) => send({ type: 'stage', index }));
          send({ type: 'result', data: result });
        } catch (err) {
          const f = failure(err);
          send({ type: 'error', error: f.error, code: f.code });
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, {
      headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
    });
  }

  try {
    const result = await generateMatchdayV2(body);
    return NextResponse.json(result);
  } catch (err) {
    const f = failure(err);
    return NextResponse.json({ error: f.error, ...(f.code ? { code: f.code } : {}) }, { status: f.status });
  }
}
