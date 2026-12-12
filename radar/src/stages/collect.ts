import type { Db } from '../db.js';
import { all, one, run } from '../db.js';
import type { RadarConfig } from '../config.js';
import { Http } from '../http.js';
import { discoverFeeds, parseDate, parseFeed, type FeedItem } from '../feeds.js';
import { GN_QUERIES, dueSources, gnUrl, recordSourceEvent, type SourceRow } from '../sources.js';
import { DAY, canonicalUrl, log, norm, now, shortHash, chunk } from '../util.js';
import { latinName } from '../tm.js';
import { clubWordSet } from './clubSearches.js';

// recall-oriented football gate (multilingual stems). Cheap, free, runs BEFORE any LLM call.
const FOOTBALL = ['football', 'soccer', 'fußball', 'fussball', 'calcio', 'fútbol', 'jalkapallo', 'fótbolti', 'voetbal', 'nogomet', 'labdarúgás', 'mercato', 'serie b', 'segunda', 'eredivisie', 'bundesliga',
  'premier league', 'championship', 'league one', 'league two', 'ligue 1', 'ligue 2', 'süper lig', 'hnl', 'superettan', 'allsvenskan', 'eliteserien', 'veikkausliiga', 'virslīga', 'premium liiga',
  'a lyga', 'efbet', 'chance liga', 'niké liga', 'otp bank', 'jupiler', 'keuken kampioen', 'primeira liga', 'liga portugal', 'gol ', 'goal', 'golu', 'gola', 'trener', 'antrenor', 'coach', 'treinador',
  'entrenador', 'allenatore', 'атакант', 'нападател', 'вратар', 'защитник', 'полузащитник', 'portar', 'atacant', 'fundaș', 'mijlocaș', 'bramkarz', 'napastnik', 'obrońca', 'pomocnik',
  'golman', 'napadač', 'vezni', 'branič', 'kaleci', 'forvet', 'stoper', 'teknik direktör', 'atacante', 'zagueiro', 'goleiro', 'avançado', 'aanvaller', 'doelman', 'middenvelder', 'verdediger',
  'attaquant', 'gardien', 'défenseur', 'anfallare', 'målvakt', 'mittfältare', 'striker', 'winger', 'midfielder', 'defender', 'goalkeeper', 'stürmer', 'torwart', 'verteidiger',
  'mittelfeld', 'attaccante', 'portiere', 'difensore', 'centrocampista', 'delantero', 'portero', 'επιθετικ', 'τερματοφύλακ', 'αμυντικ', 'μέσος', 'κόουτς', 'προπονητ', 'fudbal', 'nogomet', 'ποδόσφαιρ', 'ποδοσφαιρ', 'μεταγραφ', 'superliga', 'fotbal', 'piłk', 'pilk', 'ekstraklasa', 'футбол', 'futbol', 'futebol',
  'jalgpall', 'futbolo', 'futbolininkas', 'futbola', 'transfer', 'liga', 'klub', 'club', 'fc ', 'cf ', 'παίκτ', 'ποδοσφαιριστ', 'igrač', 'igrac', 'jucător', 'jucator', 'zawodnik', 'oyuncu', 'jogador', 'играч', 'voetbal', 'fotboll', 'fodbold', 'fotball', 'labdarúg', 'futbalist', 'fotbalist', 'futbollist'];
// signal vocabulary = recall/priority aid ONLY (never the decision; spec R6.2)
const SIGNAL = ['transfer lista', 'ne računa', 'otpis', 'prekomandovan', 'raskid', 'raskin', 'napušta', 'napusta', 'izlazn', 'nije u planovima', 'odbio', 'ističe ugovor', 'pozajm', 'posudb', 'posuđen',
  'εκτός πλάνων', 'εκτός ομάδας', 'λύση συνεργασίας', 'λύση συμβολαίου', 'δανεισμ', 'αποχωρ', 'δεν υπολογίζ', 'θέλει να φύγει', 'διαθέσιμος', 'ελεύθερος',
  'exclus din lot', 'neplătit', 'salarii restante', 'reziliere', 'împrumut', 'liber de contract', 'nu mai intră', 'vrea să plece', 'conflict cu', 'contract expir', 'transferabil', 'pus pe lista',
  'lista transferowa', 'odsunięt', 'na wylocie', 'rozwiązani', 'wypożycz', 'nie ma przyszłości', 'konflikt z', 'chce odejść', 'kończy mu się kontrakt', 'poza kadrą', 'poza składem',
  'разтрогва', 'извън групата', 'под наем', 'свободен агент', 'напуска', 'иска да напусне', 'kadro dışı', 'kiralık', 'fesih', 'ayrılmak', 'transfer listesi', 'sözleşmesi bitiyor',
  'fora dos planos', 'rescisão', 'emprestad', 'dispensad', 'quer sair', 'conflito com', 'nepriklauso', 'paskolin', 'nutraukia', 'nutraukė', 'išeina', 'palieka', 'iznomā', 'atstāj', 'līgums beidzas', 'lahkub', 'laenule',
  'buiten de selectie', 'contract ontbonden', 'mag vertrekken', 'zijspoor', 'petad', 'inte i planerna', 'får lämna', 'bryter kontrakt', 'ikke i planerne', 'ophæver', 'må forlade', 'ikke i planene', 'får forlate',
  'kikerült', 'szerződésbontás', 'távozhat', 'kölcsön', 'nepočítá', 'vyřazen', 'ukončení smlouvy', 'hostování', 'nepočíta', 'vyradený', 'rozviazanie', 'hosťovanie', 'jashtë planeve', 'zgjidhje kontrate', 'largohet', 'huazim',
  'out of plans', 'frozen out', 'on loan', 'wants to leave', 'transfer list', 'terminate', 'free agent'];

/** news-search sources read per run (club searches + country searches); ~260 exist and each is due every 6-12 h, so ~90 per 3-hour run covers them */
const GN_PER_RUN = 90;
const TIER_W: Record<string, number> = { A: 3, B: 2, C: 1, D: 0 };
const STATS_SITE = /transfermarkt|fotmob|sofascore|soccerway|worldfootball|besoccer|footystats|soccerdonna|fbref|ogol|zerozero|sportsmole odds|flashscore\.com\/team|^facebook$|^instagram$|^youtube$|^tiktok$|^x$|^twitter$/i;
export interface CollectStats { sources: number; ok: number; failed: number; items: number; inserted: number; noDate: number; tooOld: number; notFootball: number; duplicates: number; notModified: number; searchesRun?: number; searchesDeferred?: number; blocked?: number }

export async function collect(db: Db, cfg: RadarConfig, http: Http, deadline: number): Promise<CollectStats> {
  const st: CollectStats = { sources: 0, ok: 0, failed: 0, items: 0, inserted: 0, noDate: 0, tooOld: 0, notFootball: 0, duplicates: 0, notModified: 0 };
  const due = await dueSources(db, 500);
  st.sources = due.length;
  clubWords = await clubWordSet(db);
  // two lanes: news searches all hit news.google.com (small RSS answers, one request every few seconds, one by one) while direct outlets run in parallel groups.
  // Google answers 429 when it gets ~100+ searches in one burst, so a run reads at most `GN_PER_RUN` searches (the most overdue first); the rest keep their
  // turn for the next run. A 429 stops the lane at once: no source is blamed for it and nothing is retried until the host back-off has passed.
  const gn = due.filter((s) => s.host === 'news.google.com').slice(0, GN_PER_RUN), direct = due.filter((s) => s.host !== 'news.google.com');
  st.searchesDeferred = Math.max(0, due.filter((s) => s.host === 'news.google.com').length - gn.length); st.searchesRun = 0; st.blocked = 0;
  const lane = async (list: SourceRow[], size: number, isGn = false) => {
    for (const group of chunk(list, size)) {
      if (Date.now() > deadline) { log.warn('collect: run budget reached, remaining sources wait for next run'); break; }
      if (isGn && (await http.isBlocked('news.google.com'))) { st.searchesDeferred = (st.searchesDeferred ?? 0) + list.length - (st.searchesRun ?? 0); log.warn('collect: news.google.com is in back-off - the remaining searches wait for the next run'); break; }
      await Promise.all(group.map((s) => scanSource(db, cfg, http, s, st)));
      if (isGn) st.searchesRun = (st.searchesRun ?? 0) + group.length;
    }
  };
  await Promise.all([lane(direct, cfg.http.concurrency), lane(gn, 1, true)]);
  return st;
}

let clubWords = new Set<string>();
/** Football evidence for items of general / multi-sport feeds: football words, transfer words or a club name of a covered league. */
function isFootball(text: string): boolean {
  if (FOOTBALL.some((k) => text.includes(norm(k))) || /\bfc\b|\bfk\b|\bsk\b|\bnk\b|\bac\b/.test(text)) return true;
  if (SIGNAL.some((k) => text.includes(norm(k)))) return true;
  for (const w of latinName(text).split(' ')) if (w.length >= 4 && clubWords.has(w)) return true;
  return false;
}

async function scanSource(db: Db, cfg: RadarConfig, http: Http, s: SourceRow, st: CollectStats) {
  const interval = Math.max(15, s.base_interval_min) * 60_000;
  try {
    let items: FeedItem[] = [];
    let feedUrl = s.feed_url;
    const prov = s.provenance ? JSON.parse(s.provenance) : {};
    if (prov.kind === 'GNEWS') {
      const g = GN_QUERIES.find((x) => x.cc === prov.cc);
      // first scan covers the intake window only (R22.2); later scans look back one run-interval plus 2 days of overlap (dedupe makes overlap free)
      // RADAR_BACKFILL=1 (commit message [radar-backfill]) re-reads the whole intake window once, e.g. after new countries were added
      const days = s.last_success_at && process.env.RADAR_BACKFILL !== '1' ? cfg.pipeline.runEveryDays + 2 : cfg.pipeline.intakeDays;
      feedUrl = gnUrl(prov.q, prov.cc, prov.lang, Math.min(days, 30));
      const r = await http.get(feedUrl, { ignoreRobots: true });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      items = parseFeed(r.text).map((it) => {
        const m = it.title.match(/ - ([^-]+)$/);
        return { ...it, title: it.title.replace(/ - [^-]+$/, ''), outlet: it.outlet || (m ? m[1].trim() : 'Google News') };
      }).filter((it) => !STATS_SITE.test(it.outlet ?? '')); // database / stats pages are not news
      void g;
    } else {
      if (!feedUrl) {
        for (const cand of (await discoverFeeds(http, s.host)).slice(0, 5)) {
          try {
            const r = await http.get(cand);
            if (r.status === 200 && parseFeed(r.text).length) { feedUrl = cand; break; }
          } catch { /* next */ }
        }
        if (!feedUrl) {
          await run(db, `UPDATE sources SET access_limitation='NO_FEED_FOUND', last_error=?, last_scan_at=?, next_scan_at=?, consecutive_failures=consecutive_failures+1, updated_at=? WHERE id=?`,
            ['No RSS/Atom feed found (alternative: HTML listing or manual add)', now(), now() + 24 * 3_600_000, now(), s.id]);
          st.failed++; return;
        }
        await run(db, 'UPDATE sources SET feed_url=? WHERE id=?', [feedUrl, s.id]);
      }
      const r = await http.get(feedUrl, { etag: s.etag, lastModified: s.last_modified });
      if (r.notModified) { st.notModified++; await run(db, 'UPDATE sources SET last_scan_at=?, last_success_at=?, next_scan_at=?, consecutive_failures=0 WHERE id=?', [now(), now(), now() + interval, s.id]); st.ok++; return; }
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      items = parseFeed(r.text);
      await run(db, 'UPDATE sources SET etag=?, last_modified=? WHERE id=?', [r.etag ?? null, r.lastModified ?? null, s.id]);
    }

    const tier = (s.tier_override || s.tier) as string;
    const minTs = now() - cfg.pipeline.intakeDays * DAY;
    let inserted = 0; let newest = 0; let seen = 0; let gated = 0;
    for (const it of items) {
      st.items++;
      if (!it.title || !it.link) continue;
      // R22.5 date integrity: publication date from the feed; first-seen fallback only for sources already scanned successfully
      let ts = parseDate(it.date);
      if (!ts) { if (s.last_success_at) ts = now(); else { st.noDate++; continue; } }
      if (ts < minTs || ts > now() + 3_600_000) { st.tooOld++; continue; }
      newest = Math.max(newest, ts);

      const text = norm(`${it.title} ${it.snippet}`);
      // football-only feeds (football sections, football sites) and news searches skip the word gate; the AI triage decides
      const football = prov.kind === 'GNEWS' || !!s.football_only || isFootball(text);
      seen++;
      if (!football) { st.notFootball++; gated++; continue; }

      const canon = canonicalUrl(it.link);
      const id = shortHash(canon);
      const contentHash = shortHash(norm(it.title).slice(0, 140));
      const dup = await one(db, 'SELECT 1 FROM articles WHERE id = ? OR (content_hash = ? AND published_at > ?)', [id, contentHash, minTs]);
      if (dup) { st.duplicates++; continue; }

      const lex = SIGNAL.filter((k) => text.includes(norm(k))).length;
      const ageDays = (now() - ts) / DAY;
      const priority = (TIER_W[tier] ?? 1) + Math.min(lex, 3) * 2 + (prov.kind === 'GNEWS' ? 1 : 0) + Math.max(0, 1 - ageDays / 30);
      const lang = (s.languages ? JSON.parse(s.languages)[0] : null) ?? null;
      await run(db, `INSERT OR IGNORE INTO articles (id, source_id, outlet, canonical_url, link, title_orig, excerpt, lang, country, published_at, collected_at, content_hash, state, gate_score, priority, headline_only)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [id, s.id, it.outlet || s.name, canon, it.link, it.title, it.snippet || null, lang, s.country, ts, now(), contentHash, 'COLLECTED', lex, priority, s.headline_only]);
      inserted++;
    }
    st.inserted += inserted; st.ok++;
    if (s.status === 'BROKEN') {
      await run(db, `UPDATE sources SET status='APPROVED', status_reason='recovered: answers again', status_changed_at=?, status_changed_by='system' WHERE id=? AND status_changed_by='system'`, [now(), s.id]);
      await recordSourceEvent(db, s.id, 'STATUS_RECOVERED', 'system', 'answered again');
    }
    await run(db, `UPDATE sources SET last_scan_at=?, last_success_at=?, next_scan_at=?, consecutive_failures=0, last_error=NULL, items_collected=items_collected+?, last_article_at=COALESCE(NULLIF(?,0), last_article_at),
      access_limitation=NULL, items_seen=items_seen+?, items_gated=items_gated+?, updated_at=? WHERE id=?`, [now(), now(), now() + interval, inserted, newest, seen, gated, now(), s.id]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // The host refused (429 / 403 / 503 -> back-off) or is already in back-off: that is the HOST's state, not a broken source. Do not count it, do not mark the source
    // BROKEN; it is simply tried again after the back-off (plus a random spread so 200 sources do not all come back in the same minute).
    if (/is in back-off|HTTP (429|403|503)\b/.test(msg)) {
      st.blocked = (st.blocked ?? 0) + 1;
      const until = (await one<{ blocked_until: number }>(db, 'SELECT blocked_until FROM host_state WHERE host = ?', [s.host]))?.blocked_until ?? 0;
      await run(db, `UPDATE sources SET last_scan_at=?, next_scan_at=?, last_error=?, updated_at=? WHERE id=?`, [now(), Math.max(until, now()) + 10 * 60_000 + Math.floor(Math.random() * 3 * 3_600_000), msg.slice(0, 300), now(), s.id]);
      return;
    }
    st.failed++;
    const fails = s.consecutive_failures + 1;
    const backoff = Math.min(24 * 3_600_000, interval * 2 ** Math.min(fails, 6));
    await run(db, `UPDATE sources SET last_scan_at=?, next_scan_at=?, consecutive_failures=?, last_error=?, updated_at=? WHERE id=?`, [now(), now() + backoff, fails, msg.slice(0, 300), now(), s.id]);
    if (fails >= 5 && s.status !== 'BROKEN') {
      // BROKEN sources are retried every 3 days (see dueSources) and come back on their own when they answer again
      await run(db, `UPDATE sources SET status='BROKEN', status_reason=?, status_changed_at=?, status_changed_by='system', next_scan_at=? WHERE id=?`, [`${fails} consecutive failures: ${msg.slice(0, 120)}`, now(), now() + 3 * 24 * 3_600_000, s.id]);
      await recordSourceEvent(db, s.id, 'STATUS_BROKEN', 'system', msg);
    }
    log.warn(`source ${s.host} failed`, { fails, msg: msg.slice(0, 120) });
  }
}

/** Items waiting longer than analysisExpiryDays are dropped from the queue (counted as skipped for budget reasons). */
export async function expireQueue(db: Db, cfg: RadarConfig): Promise<number> {
  const cutoff = now() - cfg.pipeline.analysisExpiryDays * DAY;
  const r = await run(db, `UPDATE articles SET state='SKIPPED', skip_reason='QUEUE_EXPIRED' WHERE state='COLLECTED' AND collected_at < ? AND body_read = 0`, [cutoff]);
  return r.rowsAffected;
}
export async function queueDepth(db: Db): Promise<number> {
  const r = await all<{ n: number }>(db, `SELECT COUNT(*) AS n FROM articles WHERE state='COLLECTED'`);
  return Number(r[0]?.n ?? 0);
}
