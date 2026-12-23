/**
 * Import a Football Manager player export (CSV) into the Firestore `FmPlayers` index
 * used by /fm-easy-search.
 *
 * Usage (from mgsr-web/):
 *   export GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json
 *   npx tsx scripts/import-fm-players.ts path/to/fm-players.csv [--min-ca=100] [--min-pa=120] [--dry-run]
 *
 * - Needs columns (any order, aliases accepted): Name, Age, CA, PA. Optional: Club, Nat, Position,
 *   Height, Left Foot / Right Foot (or Foot), Value, Contract, UID, URL.
 * - --min-ca / --min-pa keep a player who clears EITHER bar. Keeps the index (and Firestore cost) small:
 *   ~5-10k players is plenty for scouting.
 * - Upsert only: re-running refreshes existing docs, it never deletes.
 */
import { readFileSync } from 'fs';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { parseFmPlayersCsv } from '../src/lib/fmCsv';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const opt = (name: string) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? Number(a.split('=')[1]) : undefined;
};
const dryRun = args.includes('--dry-run');

if (!file) {
  console.error('Usage: npx tsx scripts/import-fm-players.ts <file.csv> [--min-ca=N] [--min-pa=N] [--dry-run]');
  process.exit(1);
}

async function main() {
  const { players, skipped, missingColumns } = parseFmPlayersCsv(readFileSync(file as string, 'utf8'), {
    minCa: opt('min-ca'),
    minPa: opt('min-pa'),
  });
  if (missingColumns.some((c) => ['name', 'age', 'ca', 'pa'].includes(c))) {
    console.error(`Missing required column(s): ${missingColumns.join(', ')}`);
    process.exit(1);
  }
  if (missingColumns.length) console.warn(`Optional column missing: ${missingColumns.join(', ')}`);
  console.log(`Parsed ${players.length} players, skipped ${skipped.length}`);
  skipped.slice(0, 10).forEach((s) => console.log(`  line ${s.line}: ${s.reason}`));
  console.log('Sample:', JSON.stringify(players[0] ?? null));
  if (dryRun) { console.log('Dry run: nothing written.'); return; }

  initializeApp({ credential: applicationDefault() });
  const db = getFirestore();
  for (let i = 0; i < players.length; i += 400) {
    const batch = db.batch();
    for (const { id, ...data } of players.slice(i, i + 400)) batch.set(db.collection('FmPlayers').doc(id), data);
    await batch.commit();
    console.log(`  wrote ${Math.min(i + 400, players.length)}/${players.length}`);
  }
  const total = (await db.collection('FmPlayers').count().get()).data().count;
  await db.doc('FmPlayersMeta/current').set({ count: total, importedAt: Date.now(), source: file });
  console.log(`Done. Index now holds ${total} players.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
