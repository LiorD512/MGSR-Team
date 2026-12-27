/**
 * No-Agent Radar worker (men platform).
 *
 * Finds players whose Transfermarkt "Player agent" row is empty, says "no agent" or says "Relatives",
 * from new pools (TM advanced-search recipes) plus the Release / Contract Finisher caches, and
 * writes them to Firestore NoAgentPlayers. The /no-agent page only reads.
 *
 * Modes
 *   npx tsx _no_agent_worker.ts sweep [--profiles=400] [--searches=120] [--minutes=45]
 *   npx tsx _no_agent_worker.ts dry-run [--profiles=20] [--searches=2] [--pool=country_sweep]   # live TM, in-memory store, no Firebase
 *   npx tsx _no_agent_worker.ts probe                                    # can THIS machine read Transfermarkt? (GET + search POST)
 *   npx tsx _no_agent_worker.ts check <transfermarkt profile url>        # print how one profile is classified
 *
 * Transport (TM_TRANSPORT): 'impit' (default, Chrome-fingerprint client, works from home/office IPs),
 *   'proxy' (through the site's html-proxy: use on Cloud Run / GitHub, whose IPs Transfermarkt blocks), 'fetch'.
 *   NO_AGENT_PROXY_URL   optional http(s) proxy for every TM request (use if a cloud IP range stays blocked)
 *   TM_GAP_MIN_MS / TM_GAP_MAX_MS   pause between requests (default 1500-4000 ms, 2500-6000 on CI)
 *
 * Firebase: FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY, or on Cloud Run
 * (CLOUD_RUN_JOB is set) the job's own service account via Application Default Credentials.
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

const log = (m: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

const SITE_PROXY = 'https://management.britsportgroup.com/api/transfermarkt/html-proxy';

async function installTransport() {
  const mode = process.env.TM_TRANSPORT || 'impit';
  if (mode === 'fetch') {
    log('transport: plain fetch (TM_TRANSPORT=fetch)');
    return;
  }
  if (mode === 'proxy') {
    const proxy = process.env.TM_HTML_PROXY_URL || SITE_PROXY;
    const { setHtmlTransport } = await import('./src/lib/transfermarkt');
    const { makeProxyTransport } = await import('./src/lib/noAgent/transport');
    setHtmlTransport(makeProxyTransport(proxy));
    log(`transport: site html-proxy (${proxy})`);
    return;
  }
  try {
    const { Impit } = await import('impit');
    const proxyUrl = process.env.NO_AGENT_PROXY_URL || undefined;
    const impit = new Impit({ browser: 'chrome131', timeout: 60_000, ...(proxyUrl ? { proxyUrl } : {}) });
    const { setHtmlTransport } = await import('./src/lib/transfermarkt');
    const BASE = 'https://www.transfermarkt.com';
    setHtmlTransport(async (url, init) => {
      const res = init?.postBody
        ? await impit.fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', origin: BASE, referer: `${BASE}/detailsuche/spielerdetail/suche` },
            body: init.postBody,
          })
        : await impit.fetch(url, { headers: { referer: `${BASE}/` } });
      return { status: res.status, ok: res.ok, text: () => res.text() };
    });
    log(`transport: impit (chrome131)${proxyUrl ? ' via proxy' : ''}`);
  } catch (e) {
    log(`transport: impit unavailable (${e instanceof Error ? e.message : e}), using plain fetch`);
  }
}

async function initFirebaseForCloudRun() {
  // On Cloud Run the job's service account is the credential: no key file or secret needed.
  if (!process.env.CLOUD_RUN_JOB || process.env.FIREBASE_PRIVATE_KEY || process.env.FIREBASE_SERVICE_ACCOUNT) return;
  const { getApps, initializeApp, applicationDefault } = await import('firebase-admin/app');
  if (getApps().length) return;
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
  initializeApp({ credential: applicationDefault(), ...(projectId ? { projectId } : {}) });
  log(`firebase: application default credentials${projectId ? ` (${projectId})` : ''}`);
}

async function main() {
  const [mode = 'sweep', target] = process.argv.slice(2);
  await installTransport();

  const { fetchHtmlWithRetry } = await import('./src/lib/transfermarkt');
  const { searchPlayersAdvanced } = await import('./src/lib/tmAdvancedSearch');
  const { runScan, DEFAULT_SCAN_OPTIONS } = await import('./src/lib/noAgent/scan');
  const { readAgentFromHtml, readProfileFacts } = await import('./src/lib/noAgent/agentStatus');
  const { firestoreStore, memoryStore } = await import('./src/lib/noAgent/store');

  if (mode === 'probe') {
    let ok = true;
    for (const [label, fn] of [
      ['profile GET', () => fetchHtmlWithRetry('https://www.transfermarkt.com/hugo/profil/spieler/730708', 1)],
      ['advanced search POST', async () => `${(await searchPlayersAdvanced({ minAge: 18, maxAge: 30, minValue: 100000, maxValue: 150000, freeAgentsOnly: true })).players.length} players`],
    ] as const) {
      try {
        const out = await fn();
        log(`probe ${label}: OK (${typeof out === 'string' && out.length > 40 ? `${out.length} bytes` : out})`);
      } catch (e) {
        ok = false;
        log(`probe ${label}: FAILED (${e instanceof Error ? e.message : e})`);
      }
    }
    log(ok ? 'probe: Transfermarkt is reachable from here' : 'probe: Transfermarkt is BLOCKING this machine/IP range');
    process.exit(ok ? 0 : 2);
  }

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
    ...(mode === 'dry-run' && process.argv.find((a) => a.startsWith('--pool='))
      ? { onlyPool: process.argv.find((a) => a.startsWith('--pool='))!.split('=')[1] as import('./src/lib/noAgent/types').PoolId, skipExistingPools: true }
      : {}),
  };

  let store;
  if (mode === 'dry-run') {
    store = memoryStore();
  } else {
    await initFirebaseForCloudRun();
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
      console.log(`  ${p.agentStatus.padEnd(9)} ${p.name} | ${p.position} | ${p.club ?? 'free'} | ${p.marketValue} | foot=${p.foot ?? '?'} h=${p.height ?? '?'} | ${p.pools.join(',')} | raw="${p.agentRaw}"`);
  }
  // A TM block mid-run is a normal early stop (progress is saved), not a failure.
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
