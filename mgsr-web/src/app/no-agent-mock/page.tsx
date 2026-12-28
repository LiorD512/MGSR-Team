'use client';

/**
 * MOCK ONLY (branch mock/no-agent-filters): three ways to lay out the No Agent filters.
 * Static data, no Firebase. Nothing here ships; the chosen option gets built into /no-agent.
 */

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import BritLoader from '@/components/BritLoader';
import BritRail from '@/components/BritRail';
import BritPlatformSwitch from '@/components/BritPlatformSwitch';
import BritFilterSheetPortal from '@/components/BritFilterSheetPortal';
import { NoAgentCard, type NoAgentRow } from '@/components/MenNoAgent';
import { contractBucket } from '@/lib/noAgent/view';

// ───────────────────────── mock data ─────────────────────────
const NOW = Date.now();
const D = 86_400_000;
const PHOTO =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><rect width="72" height="72" fill="#cfc9bb"/><circle cx="36" cy="28" r="12" fill="#a8a190"/><rect x="14" y="44" width="44" height="30" rx="16" fill="#a8a190"/></svg>'
  );

type Seed = [string, string, number, string, string, number, boolean, string | null, number | null, 'blank' | 'no_agent' | 'family', string[], number, string?];
const SEED: Seed[] = [
  ['Daniel Okafor', 'GK', 24, 'Nigeria', '€150k', 150000, true, null, null, 'blank', ['free_agents', 'country_sweep'], 1],
  ['Mateo Ruiz', 'CF', 22, 'Spain', '€125k', 125000, false, 'CD Alba', 5, 'blank', ['country_sweep'], 2],
  ['Luka Petrović', 'CB', 27, 'Serbia', '€250k', 250000, true, null, null, 'no_agent', ['free_agents', 'releases'], 3],
  ['Ibrahim Diallo', 'RW', 21, 'Mali', '€100k', 100000, false, 'AS Kaloum', 14, 'blank', ['country_sweep'], 9],
  ['Tomás Herrera', 'CM', 25, 'Argentina', '€175k', 175000, false, 'Club Atlético Sur', 3, 'family', ['expiring_soon'], 12, 'contacted'],
  ['Nikolai Orlov', 'GK', 29, 'Russia', '€300k', 300000, true, null, null, 'blank', ['free_agents'], 20],
  ['Kwame Mensah', 'LB', 23, 'Ghana', '€100k', 100000, false, 'Tamale City', 10, 'no_agent', ['country_sweep'], 4],
  ['Rafael Souza', 'CF', 26, 'Brazil', '€150k', 150000, false, 'EC Norte', 18, 'blank', ['country_sweep', 'expiring_next'], 2],
  ['Yossi Katz', 'AM', 20, 'Israel', '€150k', 150000, false, 'Hapoel Demo', 6, 'blank', ['expiring_soon', 'contract_finishers'], 5],
  ['Emil Hansen', 'DM', 31, 'Denmark', '€400k', 400000, true, null, null, 'blank', ['free_agents', 'releases'], 30, 'dismissed'],
  ['Andrei Popescu', 'CB', 24, 'Romania', '€200k', 200000, false, 'FC Delta', 2, 'blank', ['expiring_soon'], 7],
  ['Marcos Vidal', 'GK', 22, 'Uruguay', '€125k', 125000, false, 'CA Oeste', 22, 'family', ['market_sweep'], 15],
  ['Samuel Adeyemi', 'CF', 19, 'Nigeria', '€100k', 100000, false, 'Lagos Rovers', 16, 'blank', ['country_sweep'], 1],
  ['Viktor Horvat', 'RB', 28, 'Croatia', '€500k', 500000, false, 'NK Zora', 4, 'blank', ['expiring_soon', 'market_sweep'], 25],
];
const ROWS: NoAgentRow[] = SEED.map(([name, position, age, nationality, mv, mvEur, free, club, months, status, pools, daysAgo, tri], i) => ({
  tmId: String(100 + i),
  tmUrl: `https://www.transfermarkt.com/mock/profil/spieler/${100 + i}`,
  name, position, age, nationality, image: PHOTO,
  marketValue: mv, marketValueEur: mvEur, isFreeAgent: free, club,
  contractEndsAt: months ? NOW + months * 30 * D : null,
  contractExpires: months ? new Date(NOW + months * 30 * D).toLocaleDateString('en-GB') : undefined,
  agentStatus: status, agentRaw: status === 'no_agent' ? 'no agent' : status === 'family' ? 'Relatives' : '',
  pools: pools as NoAgentRow['pools'], firstSeenAt: NOW - daysAgo * D, lastSeenAt: NOW, checkedAt: NOW - 3 * D, isNew: daysAgo <= 7,
  triage: tri ? { status: tri as 'contacted' | 'dismissed', byName: 'Lior', at: NOW - D, note: tri === 'contacted' ? 'Spoke to his brother.' : undefined } : undefined,
}));

const REQUESTS = [
  { id: 'r1', label: 'Hapoel Petah Tikva · GK · 25-…', pos: 'GK' },
  { id: 'r2', label: 'Maccabi Demo · CF · 20-28', pos: 'CF' },
  { id: 'r3', label: 'Bnei Demo · CB · 22-30', pos: 'CB' },
];

// ───────────────────────── filters ─────────────────────────
type Dim = 'status' | 'contract' | 'position' | 'value' | 'pool' | 'state';
type Sort = 'match' | 'opportunity' | 'newest' | 'value' | 'contract';

const GROUP: Record<string, string> = { GK: 'GK', CB: 'DEF', LB: 'DEF', RB: 'DEF', DM: 'MID', CM: 'MID', AM: 'MID', LW: 'FWD', RW: 'FWD', CF: 'FWD' };
const DIMS: { key: Dim; label: string; opts: [string, string][] }[] = [
  { key: 'status', label: 'Agent row', opts: [['blank', 'No agent listed'], ['no_agent', '"No agent"'], ['family', 'Relatives']] },
  { key: 'contract', label: 'Contract', opts: [['free', 'Free now'], ['6m', 'Ends within 6 months'], ['12m', 'Ends within 12 months'], ['long', 'Longer']] },
  { key: 'position', label: 'Position', opts: [['GK', 'GK'], ['DEF', 'DEF'], ['MID', 'MID'], ['FWD', 'FWD']] },
  { key: 'value', label: 'Value', opts: [['100', '€100K–150K'], ['150', '€150K–500K'], ['500', '€500K+']] },
  { key: 'pool', label: 'Found via', opts: [['free_agents', 'Free agents'], ['expiring_soon', 'Expiring soon'], ['expiring_next', 'Expiring next year'], ['country_sweep', 'Country sweep'], ['market_sweep', 'Mid-value sweep'], ['releases', 'Releases'], ['contract_finishers', 'Contract Finisher']] },
  { key: 'state', label: 'Team status', opts: [['open', 'Not contacted'], ['contacted', 'Contacted'], ['dismissed', 'Dismissed']] },
];
const SORTS: [Sort, string][] = [['match', 'Best match'], ['opportunity', 'Best opportunity'], ['newest', 'Newest'], ['value', 'Market value'], ['contract', 'Contract ends soonest']];

const valueBand = (eur: number) => (eur < 150000 ? '100' : eur < 500000 ? '150' : '500');
const attr = (r: NoAgentRow, d: Dim): string[] => {
  switch (d) {
    case 'status': return [r.agentStatus];
    case 'contract': return [contractBucket(r)];
    case 'position': return [GROUP[r.position ?? ''] ?? '?'];
    case 'value': return [valueBand(r.marketValueEur)];
    case 'pool': return r.pools;
    case 'state': return [r.triage?.status ?? 'open'];
  }
};

type Sel = Record<Dim, Set<string>>;
const DEFAULT_SEL = (): Sel => ({ status: new Set(), contract: new Set(), position: new Set(), value: new Set(), pool: new Set(), state: new Set(['open']) });

function useFilters() {
  const [sel, setSel] = useState<Sel>(DEFAULT_SEL);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('opportunity');
  const [requestId, setRequestId] = useState<string | null>(null);

  const pass = (r: NoAgentRow, skip?: Dim) => {
    if (search.trim() && !`${r.name} ${r.club ?? ''} ${r.nationality ?? ''}`.toLowerCase().includes(search.trim().toLowerCase())) return false;
    const req = REQUESTS.find((x) => x.id === requestId);
    if (req && r.position !== req.pos) return false;
    return (Object.keys(sel) as Dim[]).every((d) => d === skip || sel[d].size === 0 || attr(r, d).some((v) => sel[d].has(v)));
  };
  const count = (d: Dim, key: string) => ROWS.filter((r) => pass(r, d) && attr(r, d).includes(key)).length;

  const rows = useMemo(() => {
    const req = REQUESTS.find((x) => x.id === requestId);
    const list = ROWS.filter((r) => pass(r)).map((r) => (req ? { ...r, match: fakeMatch(r) } : { ...r, match: undefined }));
    const end = (r: NoAgentRow) => (r.isFreeAgent ? -Infinity : r.contractEndsAt ?? Infinity);
    const s = sort === 'match' && !req ? 'opportunity' : sort;
    return list.sort((a, b) =>
      s === 'match' ? (b.match?.score ?? 0) - (a.match?.score ?? 0)
      : s === 'newest' ? b.firstSeenAt - a.firstSeenAt
      : s === 'value' ? b.marketValueEur - a.marketValueEur
      : end(a) === end(b) ? b.marketValueEur - a.marketValueEur : end(a) < end(b) ? -1 : 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, search, sort, requestId]);

  const toggle = (d: Dim, key: string) => setSel((p) => { const n = new Set(p[d]); n.has(key) ? n.delete(key) : n.add(key); return { ...p, [d]: n }; });
  const only = (d: Dim, key: string | null) => setSel((p) => ({ ...p, [d]: key ? new Set([key]) : new Set<string>() }));
  const clearDim = (d: Dim) => setSel((p) => ({ ...p, [d]: d === 'state' ? new Set(['open']) : new Set() }));
  const clearAll = () => { setSel(DEFAULT_SEL()); setSearch(''); setRequestId(null); };
  const chips = (Object.keys(sel) as Dim[]).flatMap((d) => {
    if (d === 'state' && sel.state.size === 1 && sel.state.has('open')) return [];
    const def = DIMS.find((x) => x.key === d)!;
    return Array.from(sel[d]).map((k) => ({ dim: d, key: k, text: `${def.label}: ${def.opts.find((o) => o[0] === k)?.[1]}` }));
  });
  return { sel, toggle, only, clearDim, clearAll, search, setSearch, sort, setSort, requestId, setRequestId, rows, count, chips, total: ROWS.length };
}
type F = ReturnType<typeof useFilters>;

function fakeMatch(r: NoAgentRow): NonNullable<NoAgentRow['match']> {
  const score = 52 + ((Number(r.tmId) * 17) % 44);
  return {
    requestId: 'x', playerId: r.tmId, score, bucket: score >= 80 ? 'strong' : score >= 60 ? 'good' : 'stretch', confidence: 0.7, positionFit: 'primary',
    reasons: [r.isFreeAgent ? 'free_agent' : 'contract_12m', 'age_in_range', 'budget_in_band', 'primary_position'], warnings: score < 60 ? ['foot_unknown'] : [],
    components: { position: 100, budget: 70, availability: 70, level: null, form: null, age: 100, salary: null, foot: null }, mandate: false, offered: null, feedback: null,
    level: null, levelClub: null, monthsInactive: null, heightCm: null, minHeight: null,
  } as unknown as NonNullable<NoAgentRow['match']>;
}

// ───────────────────────── small parts ─────────────────────────
const SearchBox = ({ f }: { f: F }) => (
  <label className="fx-search">
    <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
    <input value={f.search} onChange={(e) => f.setSearch(e.target.value)} placeholder="Search player, club or nationality" />
    {f.search && <button type="button" onClick={() => f.setSearch('')} aria-label="Clear">×</button>}
  </label>
);
const RequestSelect = ({ f }: { f: F }) => (
  <select className="fx-select" value={f.requestId ?? ''} onChange={(e) => { f.setRequestId(e.target.value || null); f.setSort(e.target.value ? 'match' : 'opportunity'); }} aria-label="Match to a request">
    <option value="">Match to a request…</option>
    {REQUESTS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
  </select>
);
const SortSelect = ({ f }: { f: F }) => (
  <label className="fx-sort">
    <span>Sort</span>
    <select value={f.sort} onChange={(e) => f.setSort(e.target.value as Sort)}>
      {SORTS.filter(([k]) => k !== 'match' || f.requestId).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  </label>
);
const Chips = ({ f, hide }: { f: F; hide?: Dim }) =>
  f.chips.filter((c) => c.dim !== hide).length === 0 && !f.requestId ? null : (
    <div className="fx-chips">
      {f.requestId && <button className="fx-chip req" onClick={() => { f.setRequestId(null); f.setSort('opportunity'); }}>Request: {REQUESTS.find((r) => r.id === f.requestId)?.label} <i>×</i></button>}
      {f.chips.filter((c) => c.dim !== hide).map((c) => <button key={c.dim + c.key} className="fx-chip" onClick={() => f.toggle(c.dim, c.key)}>{c.text} <i>×</i></button>)}
      <button className="fx-clear" onClick={f.clearAll}>Clear all</button>
    </div>
  );
const Check = ({ on }: { on: boolean }) => <span className={`fx-box${on ? ' on' : ''}`}>{on ? '✓' : ''}</span>;

function Options({ f, d }: { f: F; d: (typeof DIMS)[number] }) {
  return (
    <>
      {d.opts.map(([k, l]) => (
        <button key={k} type="button" className="fx-opt" onClick={() => f.toggle(d.key, k)}>
          <Check on={f.sel[d.key].has(k)} /><span>{l}</span><span className="c">{f.count(d.key, k)}</span>
        </button>
      ))}
    </>
  );
}

// ───────────────────────── Option A: dropdown bar ─────────────────────────
function OptionA({ f }: { f: F }) {
  const [open, setOpen] = useState<Dim | null>(null);
  return (
    <section className="fx-wrap">
      {open && <div className="fx-scrim" onClick={() => setOpen(null)} />}
      <div className="fx-row">
        <SearchBox f={f} />
        <RequestSelect f={f} />
      </div>
      <div className="fx-row">
        {DIMS.map((d) => (
          <div className="fx-dd" key={d.key}>
            <button type="button" className={`fx-btn${f.sel[d.key].size && !(d.key === 'state' && f.sel.state.size === 1 && f.sel.state.has('open')) ? ' on' : ''}`} onClick={() => setOpen(open === d.key ? null : d.key)} aria-expanded={open === d.key}>
              {d.label}
              {f.sel[d.key].size > 0 && <b className="n">{f.sel[d.key].size}</b>}
              <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="3"><path d="m6 9 6 6 6-6" /></svg>
            </button>
            {open === d.key && (
              <div className="fx-pop">
                <Options f={f} d={d} />
                <div className="fx-pop-foot"><button onClick={() => f.clearDim(d.key)}>Reset</button><button className="ok" onClick={() => setOpen(null)}>Done</button></div>
              </div>
            )}
          </div>
        ))}
        <span className="fx-grow" />
        <SortSelect f={f} />
      </div>
      <Chips f={f} />
    </section>
  );
}

// ───────────────────────── Option B: side panel ─────────────────────────
function OptionB({ f, children }: { f: F; children: React.ReactNode }) {
  const [closed, setClosed] = useState<Record<string, boolean>>({ pool: true, value: true, position: false });
  return (
    <div className="fx-split">
      <aside className="fx-side">
        <div className="fx-side-head"><b>Filters</b><button onClick={f.clearAll}>Reset</button></div>
        {DIMS.map((d) => (
          <div className="fx-acc" key={d.key}>
            <button type="button" className="fx-acc-h" onClick={() => setClosed((p) => ({ ...p, [d.key]: !p[d.key] }))} aria-expanded={!closed[d.key]}>
              <span>{d.label}</span>
              {f.sel[d.key].size > 0 && <b className="n">{f.sel[d.key].size}</b>}
              <em>{closed[d.key] ? '+' : '−'}</em>
            </button>
            {!closed[d.key] && <div className="fx-acc-b"><Options f={f} d={d} /></div>}
          </div>
        ))}
      </aside>
      <div className="fx-main">
        <section className="fx-wrap">
          <div className="fx-row"><SearchBox f={f} /><RequestSelect f={f} /><SortSelect f={f} /></div>
          <Chips f={f} />
        </section>
        {children}
      </div>
    </div>
  );
}

// ───────────────────────── Option C: toolbar + drawer ─────────────────────────
function OptionC({ f }: { f: F }) {
  const [open, setOpen] = useState(false);
  const active = f.chips.filter((c) => c.dim !== 'state').length;
  const stateOpts = DIMS.find((d) => d.key === 'state')!.opts;
  return (
    <section className="fx-wrap">
      <div className="fx-row">
        <SearchBox f={f} />
        <RequestSelect f={f} />
      </div>
      <div className="fx-row">
        <div className="fx-seg" role="group" aria-label="Team status">
          {stateOpts.map(([k, l]) => (
            <button key={k} className={f.sel.state.size === 1 && f.sel.state.has(k) ? 'on' : ''} onClick={() => f.only('state', k)}>
              {l} <span>{f.count('state', k)}</span>
            </button>
          ))}
          <button className={f.sel.state.size === 0 ? 'on' : ''} onClick={() => f.only('state', null)}>All</button>
        </div>
        <span className="fx-grow" />
        <SortSelect f={f} />
        <button className={`fx-btn solid${active ? ' on' : ''}`} onClick={() => setOpen(true)}>
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 4h18M6 12h12M10 20h4" /></svg>
          Filters{active > 0 && <b className="n">{active}</b>}
        </button>
      </div>
      <Chips f={f} hide="state" />
      {/* Portaled to <body>: .brit-room is position:fixed + scrollable, so a fixed drawer inside it would anchor to the room's full scroll height. */}
      <BritFilterSheetPortal active isRtl={false}>
      <div className={`fx-scrim dim${open ? ' open' : ''}`} onClick={() => setOpen(false)} />
      <aside className={`fx-drawer${open ? ' open' : ''}`} aria-hidden={!open}>
        <div className="fx-drawer-head"><b>Filters</b><button onClick={() => setOpen(false)} aria-label="Close">×</button></div>
        <div className="fx-drawer-body">
          {DIMS.filter((d) => d.key !== 'state').map((d) => (
            <div className="fx-group" key={d.key}>
              <h4>{d.label}</h4>
              <div className="fx-pills">
                {d.opts.map(([k, l]) => (
                  <button key={k} className={f.sel[d.key].has(k) ? 'on' : ''} onClick={() => f.toggle(d.key, k)}>{l}<span>{f.count(d.key, k)}</span></button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="fx-drawer-foot"><button onClick={f.clearAll}>Reset</button><button className="ok" onClick={() => setOpen(false)}>Show {f.rows.length} players</button></div>
      </aside>
      </BritFilterSheetPortal>
    </section>
  );
}

// ───────────────────────── page ─────────────────────────
const VARIANTS = {
  a: { name: 'A · Dropdown bar', blurb: 'Two slim rows. Each filter is a button with a menu (tick several). What is active shows as removable chips. About 100 px tall instead of 330.' },
  b: { name: 'B · Side panel', blurb: 'Filters live in a fixed panel on the left that never pushes the list down. Sections fold open and shut. Best for heavy filtering, the list gets two columns.' },
  c: { name: 'C · Toolbar + drawer', blurb: 'One toolbar: search, request, team status as tabs, sort, and a Filters button that slides a panel in from the side. The same pattern as the phone.' },
} as const;

export default function NoAgentFilterMock() {
  const { user, loading } = useAuth();
  const router = useRouter();
  useEffect(() => { if (!loading && !user) router.replace('/login'); }, [user, loading, router]);
  const f = useFilters();
  const [v, setV] = useState<keyof typeof VARIANTS>('a');
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('v');
    if (q === 'a' || q === 'b' || q === 'c') setV(q);
  }, []);
  const pick = (k: keyof typeof VARIANTS) => { setV(k); const u = new URL(window.location.href); u.searchParams.set('v', k); window.history.replaceState(null, '', u.toString()); };

  const list = (
    <>
      <p className="brit-result-count">Showing {f.rows.length} of {f.total} players</p>
      {f.rows.length === 0 ? <div className="brit-empty">No players match these filters.</div> : (
        <div className="brit-ln-feed">
          {f.rows.map((r) => <NoAgentCard key={r.tmId} row={r} isInShortlist={false} isAdding={false} onAddToShortlist={() => {}} onSetTriage={() => {}} onClearTriage={() => {}} />)}
        </div>
      )}
    </>
  );

  if (loading || !user) return <BritLoader fullPage={true} />;

  return (
    <div className="brit-room" dir="ltr" lang="en">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="brit-app">
        <BritRail active="no-agent" />
        <div className="brit-main">
          <header className="brit-topbar">
            <div>BRIT / <strong>NO AGENT</strong> / FILTER DESIGN MOCK</div>
            <div className="brit-actions"><BritPlatformSwitch /></div>
          </header>
          <main className="brit-canvas">
            <div className="fx-mockbar">
              <div className="fx-mockbar-t">MOCK · static data, nothing is saved</div>
              <div className="fx-tabs">
                {(Object.keys(VARIANTS) as (keyof typeof VARIANTS)[]).map((k) => (
                  <button key={k} className={v === k ? 'on' : ''} onClick={() => pick(k)}>{VARIANTS[k].name}</button>
                ))}
              </div>
              <p>{VARIANTS[v].blurb}</p>
            </div>

            <section className="brit-signals brit-signals-4 fx-signals">
              <div className="brit-signal"><label>Open players</label><strong>{ROWS.length}</strong><small>No agency on Transfermarkt</small></div>
              <div className="brit-signal"><label>Free agents</label><strong>{ROWS.filter((r) => r.isFreeAgent).length}</strong><small>No club, no agent</small></div>
              <div className="brit-signal"><label>New this week</label><strong className="brit-ln-saved-num">{ROWS.filter((r) => r.isNew).length}</strong><small>First seen in the last 7 days</small></div>
              <div className="brit-signal"><label>Contacted</label><strong>{ROWS.filter((r) => r.triage?.status === 'contacted').length}</strong><small>Someone on the team reached out</small></div>
            </section>

            {v === 'a' && <><OptionA f={f} />{list}</>}
            {v === 'b' && <OptionB f={f}>{list}</OptionB>}
            {v === 'c' && <><OptionC f={f} />{list}</>}
          </main>
        </div>
      </div>
    </div>
  );
}

const CSS = `
.brit-room .fx-mockbar{margin:0 0 20px;padding:14px 16px;border:1px dashed var(--gold);background:var(--card)}
.brit-room .fx-mockbar-t{font:9px/1 var(--mono);letter-spacing:.1em;color:var(--gold);margin-bottom:10px}
.brit-room .fx-tabs{display:flex;gap:8px;flex-wrap:wrap}
.brit-room .fx-tabs button{padding:11px 16px;border:1px solid var(--line);background:#fff;font:600 11px/1 var(--mono);text-transform:uppercase;letter-spacing:.05em;cursor:pointer;color:var(--ink)}
.brit-room .fx-tabs button.on{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.brit-room .fx-mockbar p{margin:10px 0 0;font:12px/1.5 var(--body);color:var(--muted);max-width:820px}
.brit-room .fx-signals{margin-bottom:22px}
.brit-room .fx-signals .brit-signal strong{font-size:34px}

.brit-room .fx-wrap{position:relative;margin:0 0 18px;display:flex;flex-direction:column;gap:10px}
.brit-room .fx-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.brit-room .fx-grow{flex:1}
.brit-room .fx-search{flex:1 1 320px;display:flex;align-items:center;gap:10px;height:44px;padding:0 14px;border:1px solid var(--line);background:#fff}
.brit-room .fx-search svg{width:15px;height:15px;stroke:var(--muted);flex:none}
.brit-room .fx-search input{flex:1;min-width:0;border:0;background:transparent;outline:none;font:12px/1 var(--mono);text-transform:uppercase;letter-spacing:.04em;color:var(--ink)}
.brit-room .fx-search button{width:22px;height:22px;border:1px solid var(--line);background:transparent;color:var(--muted);cursor:pointer}
.brit-room .fx-select{flex:0 1 340px;height:44px;padding:0 12px;border:1px solid var(--line);background:#fff;font:11px/1 var(--mono);text-transform:uppercase;letter-spacing:.03em;color:var(--ink)}
.brit-room .fx-sort{display:inline-flex;align-items:center;gap:8px;font:9px/1 var(--mono);text-transform:uppercase;color:var(--muted)}
.brit-room .fx-sort select{height:40px;padding:0 10px;border:1px solid var(--line);background:#fff;font:11px/1 var(--mono);text-transform:uppercase;color:var(--ink)}

.brit-room .fx-btn{height:40px;padding:0 14px;display:inline-flex;align-items:center;gap:8px;border:1px solid var(--line);background:#fff;font:600 10px/1 var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--ink);cursor:pointer;transition:.12s}
.brit-room .fx-btn:hover{border-color:var(--gold-soft)}
.brit-room .fx-btn.on{border-color:var(--gold);background:var(--gold-soft)}
.brit-room .fx-btn.solid{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.brit-room .fx-btn.solid.on{background:var(--gold);border-color:var(--gold);color:var(--ink)}
.brit-room .n{display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--ink);color:var(--paper);font:600 9px/1 var(--mono)}
.brit-room .fx-btn.solid .n{background:var(--paper);color:var(--ink)}

.brit-room .fx-dd{position:relative}
.brit-room .fx-scrim{position:fixed;inset:0;z-index:40;background:transparent}
.brit-room .fx-scrim.dim{background:rgba(17,17,15,.45);opacity:0;pointer-events:none;transition:.2s;z-index:80}
.brit-room .fx-scrim.dim.open{opacity:1;pointer-events:auto}
.brit-room .fx-pop{position:absolute;z-index:50;top:calc(100% + 6px);inset-inline-start:0;min-width:270px;max-height:380px;overflow:auto;background:#fff;border:1px solid var(--line);box-shadow:0 18px 44px rgba(17,17,15,.16);padding:6px}
.brit-room .fx-opt{width:100%;display:flex;align-items:center;gap:11px;padding:10px;border:0;background:transparent;text-align:start;font:13px/1.2 var(--body);color:var(--ink);cursor:pointer}
.brit-room .fx-opt:hover{background:rgba(17,17,15,.045)}
.brit-room .fx-opt .c{margin-inline-start:auto;font:10px/1 var(--mono);color:var(--muted)}
.brit-room .fx-box{width:16px;height:16px;flex:none;display:grid;place-items:center;border:1px solid #b9b3a4;background:#fff;font:700 11px/1 var(--body);color:var(--paper)}
.brit-room .fx-box.on{background:var(--ink);border-color:var(--ink)}
.brit-room .fx-pop-foot{position:sticky;bottom:-6px;display:flex;justify-content:space-between;gap:8px;margin:6px -6px -6px;padding:10px;background:#fff;border-top:1px solid var(--line)}
.brit-room .fx-pop-foot button,.brit-room .fx-side-head button,.brit-room .fx-drawer-foot button{padding:9px 14px;border:1px solid var(--line);background:#fff;font:600 9px/1 var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--ink);cursor:pointer}
.brit-room .fx-pop-foot .ok,.brit-room .fx-drawer-foot .ok{background:var(--ink);border-color:var(--ink);color:var(--paper)}

.brit-room .fx-chips{display:flex;flex-wrap:wrap;gap:7px;align-items:center}
.brit-room .fx-chip{display:inline-flex;align-items:center;gap:8px;padding:7px 10px;border:1px solid var(--gold-soft);background:var(--gold-soft);font:10px/1 var(--mono);text-transform:uppercase;color:var(--ink);cursor:pointer}
.brit-room .fx-chip i{font-style:normal;font-size:13px;line-height:.7}
.brit-room .fx-chip.req{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.brit-room .fx-clear{padding:7px 4px;border:0;background:none;font:10px/1 var(--mono);text-transform:uppercase;text-decoration:underline;color:var(--muted);cursor:pointer}

.brit-room .fx-split{display:grid;grid-template-columns:268px minmax(0,1fr);gap:26px;align-items:start}
.brit-room .fx-side{position:sticky;top:14px;border:1px solid var(--line);background:#fff;max-height:calc(100vh - 28px);overflow:auto}
.brit-room .fx-side-head{display:flex;justify-content:space-between;align-items:center;padding:14px 14px 12px;border-bottom:1px solid var(--line)}
.brit-room .fx-side-head b{font:500 17px/1 var(--display);text-transform:uppercase}
.brit-room .fx-acc{border-bottom:1px solid var(--line)}
.brit-room .fx-acc:last-child{border-bottom:0}
.brit-room .fx-acc-h{width:100%;display:flex;align-items:center;gap:8px;padding:13px 14px;border:0;background:transparent;font:600 10px/1 var(--mono);text-transform:uppercase;letter-spacing:.07em;color:var(--ink);cursor:pointer;text-align:start}
.brit-room .fx-acc-h span{flex:1}
.brit-room .fx-acc-h em{font-style:normal;color:var(--gold);font-size:15px}
.brit-room .fx-acc-b{padding:0 6px 10px}
.brit-room .fx-main{min-width:0}

.brit-room .fx-seg{display:inline-flex;border:1px solid var(--line);background:#fff}
.brit-room .fx-seg button{padding:0 14px;height:40px;border:0;border-inline-end:1px solid var(--line);background:transparent;font:600 10px/1 var(--mono);text-transform:uppercase;letter-spacing:.05em;color:var(--ink);cursor:pointer}
.brit-room .fx-seg button:last-child{border-inline-end:0}
.brit-room .fx-seg button span{margin-inline-start:6px;color:var(--muted);font-weight:400}
.brit-room .fx-seg button.on{background:var(--ink);color:var(--paper)}
.brit-room .fx-seg button.on span{color:var(--gold-soft)}
.brit-room .fx-drawer{position:fixed;top:0;bottom:0;inset-inline-end:0;width:min(420px,100vw);z-index:90;display:flex;flex-direction:column;background:var(--paper,#f4f1ea);border-inline-start:1px solid var(--line);box-shadow:-20px 0 50px rgba(17,17,15,.2);transform:translateX(105%);transition:transform .25s ease}
.brit-room .fx-drawer.open{transform:none}
.brit-room .fx-drawer-head{display:flex;justify-content:space-between;align-items:center;padding:18px 20px;border-bottom:1px solid var(--line);background:#fff}
.brit-room .fx-drawer-head b{font:500 22px/1 var(--display);text-transform:uppercase}
.brit-room .fx-drawer-head button{width:32px;height:32px;border:1px solid var(--line);background:#fff;font-size:20px;cursor:pointer}
.brit-room .fx-drawer-body{flex:1;overflow:auto;padding:6px 20px 20px}
.brit-room .fx-group h4{margin:20px 0 10px;font:600 9px/1 var(--mono);text-transform:uppercase;letter-spacing:.1em;color:var(--muted)}
.brit-room .fx-pills{display:flex;flex-wrap:wrap;gap:7px}
.brit-room .fx-pills button{padding:10px 12px;border:1px solid var(--line);background:#fff;font:10px/1 var(--mono);text-transform:uppercase;color:var(--ink);cursor:pointer}
.brit-room .fx-pills button span{margin-inline-start:7px;color:var(--muted)}
.brit-room .fx-pills button.on{background:var(--gold-soft);border-color:var(--gold)}
.brit-room .fx-drawer-foot{display:flex;gap:10px;justify-content:space-between;padding:14px 20px;border-top:1px solid var(--line);background:#fff}
.brit-room .fx-drawer-foot .ok{flex:1;padding:14px}

@media(max-width:1000px){.brit-room .fx-split{grid-template-columns:1fr}.brit-room .fx-side{position:static;max-height:none}.brit-room .fx-select{flex:1 1 100%}}
`;
