/**
 * No-Agent Radar worker (men platform).
 *
 * Finds players whose Transfermarkt "Player agent" row is empty, says "no agent" or "Relatives",
 * from new pools (TM advanced-search recipes) plus the Release / Contract Finisher caches, and
 * writes them to Firestore NoAgentPlayers. The /no-agent page only reads.
 *
 * Modes
 *   npx tsx _no_agent_worker.ts sweep [--profiles=400] [--searches=60] [--minutes=45]
 *   npx tsx _no_agent_worker.ts dry-run [--profiles=20] [--searches=2]   # live TM, in-memory store, no Firebase needed
 *   npx tsx _no_agent_worker.ts check <transfermarkt profile url>        # print how one profile is classified
 *
 * Env (sweep): FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY,
 *              optional TM_HTML_PROXY_URL (GET requests only).
 */
import fs from 'fs';
import path from 'path';

const envPath = path.join(__dirname, '.env.local');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const k = trimmed.slice(0, eq);
    if (!process.env[k]) process.env[k] = trimmed.slice(eq + 1);
  }
}

const arg = (name: string, fallback: number) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  const n = hit ? Number(hit.split('=')[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

async function main() {
  const [mode = 'sweep', target] = process.argv.slice(2);
  const log = (m: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

  const { fetchHtmlWithRetry } = await import('./src/lib/transfermarkt');
  const { searchPlayersAdvanced } = await import('./src/lib/tmAdvancedSearch');
  const { runScan, DEFAULT_SCAN_OPTIONS } = await import('./src/lib/noAgent/scan');
  const { readAgentFromHtml, readProfileFacts } = await import('./src/lib/noAgent/agentStatus');
  const { firestoreStore, memoryStore } = await import('./src/lib/noAgent/store');

  if (mode === 'check') {
    if (!target) throw new Error('usage: check <profile url>');
    const html = await fetchHtmlWithRetry(target);
    console.log(JSON.stringify({ agent: readAgentFromHtml(html), facts: readProfileFacts(html) }, null, 2));
    return;
  }

  const options = {
    ...DEFAULT_SCAN_OPTIONS,
    profileBudget: arg('profiles', mode === 'dry-run' ? 20 : DEFAULT_SCAN_OPTIONS.profileBudget),
    searchBudget: arg('searches', mode === 'dry-run' ? 2 : DEFAULT_SCAN_OPTIONS.searchBudget),
    maxMinutes: arg('minutes', DEFAULT_SCAN_OPTIONS.maxMinutes),
  };

  let store;
  if (mode === 'dry-run') {
    store = memoryStore();
  } else {
    const { adminDb, getFirebaseAdmin } = await import('./src/lib/firebaseAdmin');
    if (!getFirebaseAdmin()) {
      console.error('Missing Firebase credentials (FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY)');
      process.exit(1);
    }
    store = firestoreStore(adminDb());
  }

  const run = await runScan(
    { store, searchPlayers: searchPlayersAdvanced, fetchProfile: (u) => fetchHtmlWithRetry(u), log },
    options
  );
  log(`done: ${JSON.stringify(run)}`);

  if (mode === 'dry-run') {
    const mem = store as ReturnType<typeof memoryStore>;
    for (const p of Array.from(mem.players.values()))
      console.log(`  ${p.agentStatus.padEnd(9)} ${p.name} | ${p.position} | ${p.club ?? 'free'} | ${p.marketValue} | ${p.contractExpires ?? ''} | ${p.pools.join(',')} | raw="${p.agentRaw}"`);
  }
  // A TM block mid-run is a normal early stop (progress is saved), not a failure.
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
