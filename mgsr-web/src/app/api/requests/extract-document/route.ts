/**
 * POST /api/requests/extract-document   (men, web)
 *
 * Reads a club "player recruitment requirements" file (PDF / image) with Gemini and returns
 * the club name plus one block per position. It does NOT save anything: the Add Request
 * drawer pre-fills its form from the result and the agent reviews it.
 *
 * Body: { storagePath: string, mimeType: string }. The client uploads the file to
 * `player_docs/_request_imports/{uid}/...` first (this avoids the serverless request body
 * limit), the server downloads it, sends it to Gemini, and deletes it again.
 */
import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI, HarmCategory, HarmBlockThreshold } from '@google/generative-ai';
import { adminAuth, adminBucket } from '@/lib/firebaseAdmin';
import { recordGeminiUsage } from '@/lib/geminiUsage';
import { normalizeExtractedDocument } from '@/lib/requestDocumentImport';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_BYTES = 14 * 1024 * 1024;
const IMPORT_PREFIX = 'player_docs/_request_imports/';
const ALLOWED_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const POSITIONS = ['GK', 'CB', 'RB', 'LB', 'DM', 'CM', 'AM', 'LW', 'RW', 'CF', 'SS'];

const SAFETY_SETTINGS = [
  HarmCategory.HARM_CATEGORY_HARASSMENT,
  HarmCategory.HARM_CATEGORY_HATE_SPEECH,
  HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
  HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
].map((category) => ({ category, threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH }));

const PROMPT = `You read a football club's player recruitment requirements document (slides, PDF or image) and extract it as JSON.
The document belongs to ONE club and has one block per position. Some figures (salary, transfer fee) may appear only once for the whole document or on an overview page: apply document-wide statements to every position they cover.

Return ONLY this JSON object:
{
  "clubName": string,                 // the club that wrote the document, as written (e.g. "FK Žalgiris Vilnius")
  "clubCountry": string | null,       // country of the club in English if the document or the club name makes it clear, else null
  "positions": [
    {
      "position": string,             // ONE of: ${POSITIONS.join(', ')}. Striker/ST/Centre Forward = CF. Defensive midfielder = DM. Attacking midfielder = AM.
      "minAge": number | null,
      "maxAge": number | null,
      "minHeightCm": number | null,   // any stated minimum height in cm, INCLUDING "preferably" / "not mandatory". null when there is none.
      "foot": "left" | "right" | "any", // "left" or "right" ONLY when the document says that foot only / mandatory. "No restrictions", or a preferred foot where the other foot is acceptable = "any".
      "euOnly": boolean,              // true ONLY if an EU passport / EU player is explicitly required
      "salaryMaxMonthlyEur": number | null, // maximum NET monthly salary in euros (e.g. "Up to €10K net / month" = 10000). null if the document gives no salary for this position.
      "transferFeeEur": number | null,      // maximum transfer fee in euros. 0 when the document says no transfer fee / €0 / free agents only. null if the document says nothing about fees.
      "notes": string                 // see below
    }
  ]
}

"notes": a SHORT English summary (max ~400 characters, plain text, no bullet symbols): one sentence on the role/profile, then the key must-have qualities. Also mention anything that matters but has no field: a preferred (non-exclusive) foot, whether the height is mandatory or only preferred, and other conditions such as "loan without loan fee" or "sell-on percentage instead of transfer fee". Write it in English even if the document is in another language.

Rules:
- Only use what is written in the document. Never guess a number. Use null when it is not stated.
- Do not include positions the document does not describe.
- Output valid JSON only, no markdown.`;

type Part = { text?: string; thought?: boolean };

function readJsonText(response: { candidates?: { content?: { parts?: Part[] } }[]; text?: () => string }): string {
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const joined = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text as string).join('').trim();
  let text = joined;
  if (!text) {
    try { text = (response.text?.() ?? '').trim(); } catch { text = ''; }
  }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) text = fenced[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

export async function POST(request: NextRequest) {
  let uid = '';
  let storagePath = '';
  try {
    const authHeader = request.headers.get('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!bearer) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    try {
      uid = (await adminAuth().verifyIdToken(bearer)).uid;
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as { storagePath?: unknown; mimeType?: unknown } | null;
    storagePath = typeof body?.storagePath === 'string' ? body.storagePath : '';
    const mimeType = typeof body?.mimeType === 'string' ? body.mimeType : '';

    // The caller may only read its own import folder.
    if (!storagePath.startsWith(`${IMPORT_PREFIX}${uid}/`) || storagePath.includes('..')) {
      storagePath = '';
      return NextResponse.json({ error: 'Invalid file path' }, { status: 400 });
    }
    if (!ALLOWED_MIME.has(mimeType)) {
      return NextResponse.json({ error: 'Unsupported file type. Use PDF, PNG, JPG or WEBP.' }, { status: 400 });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return NextResponse.json({ error: 'GEMINI_API_KEY not configured' }, { status: 503 });

    const bucket = await adminBucket();
    const file = bucket.file(storagePath);
    const [buffer] = await file.download();
    if (buffer.length > MAX_BYTES) {
      return NextResponse.json({ error: 'File is too large (max 14 MB).' }, { status: 413 });
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: GEMINI_MODEL,
      safetySettings: SAFETY_SETTINGS,
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        thinkingConfig: { thinkingBudget: 2048 },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any,
    });

    let result: Awaited<ReturnType<typeof model.generateContent>>;
    try {
      result = await model.generateContent([
        { inlineData: { mimeType, data: buffer.toString('base64') } },
        { text: PROMPT },
      ]);
    } catch (e) {
      await recordGeminiUsage({ feature: 'requests-import', model: GEMINI_MODEL, failed: true, extra: { mimeType } });
      throw e;
    }
    await recordGeminiUsage({
      feature: 'requests-import',
      model: GEMINI_MODEL,
      usage: result.response.usageMetadata,
      extra: { mimeType, bytes: buffer.length },
    });

    let parsed: unknown;
    try {
      parsed = JSON.parse(readJsonText(result.response as Parameters<typeof readJsonText>[0]));
    } catch {
      return NextResponse.json({ error: 'Could not read the document. Try a clearer file.' }, { status: 422 });
    }

    const doc = normalizeExtractedDocument(parsed, POSITIONS);
    if (!doc.clubName && doc.positions.length === 0) {
      return NextResponse.json({ error: 'No club requirements found in this file.' }, { status: 422 });
    }
    return NextResponse.json(doc);
  } catch (err) {
    console.error('[requests/extract-document]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Failed to read the document.' }, { status: 500 });
  } finally {
    // The uploaded file is only needed for this call.
    if (storagePath) {
      try { await (await adminBucket()).file(storagePath).delete({ ignoreNotFound: true }); } catch { /* best effort */ }
    }
  }
}
