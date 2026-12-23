/** Server-only: verify the Firebase ID token for the FM Easy Search routes (fails closed, like /api/share/create). */
import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, getFirebaseAdmin } from '@/lib/firebaseAdmin';

export async function requireUser(request: NextRequest): Promise<NextResponse | null> {
  const token = request.headers.get('Authorization')?.replace(/^Bearer /, '');
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!getFirebaseAdmin()) return NextResponse.json({ error: 'Server not configured' }, { status: 503 });
  try {
    await adminAuth().verifyIdToken(token);
    return null;
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
}
