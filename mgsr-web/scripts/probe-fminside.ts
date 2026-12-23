/**
 * Run FMInside live search from your own machine and print what happened.
 *   npm run probe:fm                      -> lists the filter fields of fminside.net/players
 *   npm run probe:fm -- --pos=CB --max-age=21 --min-pa=120   -> runs a live search, prints mapping + first hits
 * If this fails with HTTP 403 your IP is blocked by Cloudflare (try without VPN / datacenter).
 */
import { probeFmInside, searchFmInsideLive } from '../src/lib/fmInsideLive';
import { EMPTY_FM_FORM, type FmSearchForm } from '../src/lib/fmEasySearch';

const arg = (n: string) => process.argv.slice(2).find((a) => a.startsWith(`--${n}=`))?.split('=')[1] ?? '';

async function main() {
  const form: FmSearchForm = {
    ...EMPTY_FM_FORM,
    position: arg('pos') || null,
    minAge: arg('min-age'), maxAge: arg('max-age'),
    minCa: arg('min-ca'), minPa: arg('min-pa'),
    nationality: arg('nat'),
  };
  const searching = Object.values(form).some((v) => v);
  if (!searching) {
    const fields = await probeFmInside();
    console.log(`${fields.length} filter fields:`);
    for (const f of fields) console.log(`- ${f.name} [${f.type}] ${f.label}${f.options ? `  options: ${f.options.slice(0, 8).map((o) => `${o.value}=${o.label}`).join(' | ')}${f.options.length > 8 ? ' ...' : ''}` : ''}`);
    return;
  }
  const r = await searchFmInsideLive(form, 10);
  console.log('debug:', JSON.stringify({ ...r.debug, sampleRow: undefined }, null, 2));
  console.log(`matched ${r.total}; first rows:`);
  for (const p of r.players) console.log(`  ${p.name} (${p.age}) ${p.club} ${p.positions.join('/')} CA ${p.ca} PA ${p.pa}`);
  if (!r.players.length) console.log('sample row HTML:\n', r.debug.sampleRow);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
