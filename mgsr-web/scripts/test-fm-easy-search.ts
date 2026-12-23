/**
 * Unit tests for FM Easy Search pure logic. Run: npm run test:fm
 */
import assert from 'node:assert/strict';
import {
  EMPTY_FM_FORM, buildReasons, matchesFmForm, pickTmMatch, requestToFmForm, sortFmPlayers,
  type FmPlayer, type FmSearchForm,
} from '../src/lib/fmEasySearch';
import { parseCsv, parseFmPlayersCsv, parseFmPositions, parseMoney } from '../src/lib/fmCsv';

let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed++; console.log(`  ok  ${name}`); };
const form = (o: Partial<FmSearchForm>): FmSearchForm => ({ ...EMPTY_FM_FORM, ...o });
const player = (o: Partial<FmPlayer>): FmPlayer => ({
  id: 'x', name: 'Test Player', age: 21, club: 'Club', nationality: 'Spain', positions: ['CB'], ca: 100, pa: 125, ...o,
});

console.log('request -> form');
test('maps position, age, fee ceiling x2, foot', () => {
  const { form: f, feeCeiling } = requestToFmForm({ position: 'ST', minAge: 20, maxAge: 25, transferFee: '300-600', dominateFoot: 'left' });
  assert.equal(f.position, 'CF');
  assert.equal(f.minAge, '20');
  assert.equal(f.maxAge, '25');
  assert.equal(feeCeiling, 600_000);
  assert.equal(f.maxValue, '1200000');
  assert.equal(f.foot, 'left');
});
test('ageDoesntMatter drops the age limits', () => {
  const { form: f } = requestToFmForm({ position: 'CB', minAge: 20, maxAge: 25, ageDoesntMatter: true });
  assert.equal(f.minAge, '');
  assert.equal(f.maxAge, '');
});

console.log('filtering');
test('age and ability bounds', () => {
  const f = form({ minAge: '19', maxAge: '22', minPa: '120' });
  assert.ok(matchesFmForm(player({}), f));
  assert.ok(!matchesFmForm(player({ age: 23 }), f));
  assert.ok(!matchesFmForm(player({ pa: 119 }), f));
});
test('position aliases: CF accepts ST/SS-listed, RW accepts RM', () => {
  assert.ok(matchesFmForm(player({ positions: ['SS'] }), form({ position: 'CF' })));
  assert.ok(matchesFmForm(player({ positions: ['RM'] }), form({ position: 'RW' })));
  assert.ok(!matchesFmForm(player({ positions: ['LB'] }), form({ position: 'RW' })));
});
test('unknown value/height/foot does not exclude', () => {
  assert.ok(matchesFmForm(player({}), form({ maxValue: '1000000', minHeight: '185', foot: 'left' })));
});
test('known value over the cap excludes', () => {
  assert.ok(!matchesFmForm(player({ valueEur: 2_000_000 }), form({ maxValue: '1000000' })));
});
test('two-footed player passes a foot filter', () => {
  assert.ok(matchesFmForm(player({ foot: 'both' }), form({ foot: 'left' })));
  assert.ok(!matchesFmForm(player({ foot: 'right' }), form({ foot: 'left' })));
});
test('nationality is accent/case-insensitive substring', () => {
  assert.ok(matchesFmForm(player({ nationality: 'Côte d’Ivoire' }), form({ nationality: 'cote' })));
});
test('ranking weights potential for youngsters, current ability for veterans', () => {
  const young = player({ id: 'y', age: 18, ca: 80, pa: 150 });
  const vet = player({ id: 'v', age: 30, ca: 120, pa: 120 });
  assert.equal(sortFmPlayers([vet, young])[0].id, 'y'); // 0.6*150+0.4*80=122 vs 120
});

console.log('reasons');
test('young player with headroom gets a growth reason; max 4 reasons', () => {
  const r = buildReasons(player({ age: 19, ca: 90, pa: 140 }), form({ position: 'CB', minAge: '18', maxAge: '22', foot: 'left' }));
  assert.ok(r.some((x) => x.key === 'fm_easy_why_growth'));
  assert.ok(r.length <= 4);
});

console.log('transfermarkt match');
const cand = (playerName: string, playerAge: string, currentClub: string) => ({ tmProfile: `https://tm/${playerName}`, playerName, playerAge, currentClub });
test('exact name + age + club = high', () => {
  const m = pickTmMatch({ name: 'Lamine Yamal', age: 18, club: 'Barcelona' }, [cand('Lamine Yamal', '18', 'FC Barcelona')]);
  assert.equal(m?.confidence, 'high');
});
test('picks the right homonym by age', () => {
  const m = pickTmMatch({ name: 'João Silva', age: 22, club: 'Braga' }, [cand('Joao Silva', '35', 'Porto'), cand('João Silva', '22', 'SC Braga')]);
  assert.equal(m?.candidate.playerAge, '22');
});
test('club changed since the FM snapshot still matches on name+age (medium)', () => {
  const m = pickTmMatch({ name: 'Marco Rossi', age: 24, club: 'Genoa' }, [cand('Marco Rossi', '24', 'Torino')]);
  assert.equal(m?.confidence, 'medium');
});
test('FM snapshot one year old still matches', () => {
  const m = pickTmMatch({ name: 'Marco Rossi', age: 24, club: 'Genoa' }, [cand('Marco Rossi', '25', 'Genoa')]);
  assert.ok(m && m.confidence !== 'low');
});
test('different person (same surname only, wrong age) is rejected', () => {
  assert.equal(pickTmMatch({ name: 'Marco Rossi', age: 24, club: 'Genoa' }, [cand('Paolo Rossi', '38', 'Retired')]), null);
});
test('initial + surname matches', () => {
  const m = pickTmMatch({ name: 'J. Smith', age: 20, club: 'Leeds' }, [cand('John Smith', '20', 'Leeds United')]);
  assert.ok(m);
});

console.log('csv');
test('positions: FM notation -> our codes', () => {
  assert.deepEqual(parseFmPositions('D (RC), WB (R), DM'), ['CB', 'RB', 'DM']);
  assert.deepEqual(parseFmPositions('AM (RL), ST (C)'), ['LW', 'RW', 'CF']);
  assert.deepEqual(parseFmPositions('GK'), ['GK']);
  assert.deepEqual(parseFmPositions('CB, ST'), ['CB', 'CF']);
});
test('money', () => {
  assert.equal(parseMoney('€1.5M'), 1_500_000);
  assert.equal(parseMoney('€750K'), 750_000);
  assert.equal(parseMoney('€1M - €2M'), 2_000_000);
  assert.equal(parseMoney('1,200,000'), 1_200_000);
});
test('quoted cells, CRLF, semicolon delimiter', () => {
  const rows = parseCsv('Name;Age\r\n"Doe; John";20\r\n');
  assert.deepEqual(rows, [['Name', 'Age'], ['Doe; John', '20']]);
});
test('parse full export with aliases, dynamic PA and skips', () => {
  const csv = [
    'UID,Name,Age,Club,Nat,Position,CA,PA,Height,Left Foot,Right Foot,Value,Contract Expires',
    '1,"Silva, Ana Jr",19,Benfica,Portugal,"D (C), DM",95,-130,188,12,18,€2.5M,30/6/2028',
    '2,Pedro Gil,24,Girona,Spain,AM (R),110,115,176,5,20,€900K,2027',
    '3,,22,X,Y,GK,50,60,190,10,10,€1M,2027',
    '1,Dup Player,20,X,Y,GK,50,60,190,10,10,€1M,2027',
  ].join('\n');
  const r = parseFmPlayersCsv(csv);
  assert.equal(r.players.length, 2);
  assert.equal(r.skipped.length, 2);
  const [ana, pedro] = r.players;
  assert.equal(ana.name, 'Silva, Ana Jr');
  assert.equal(ana.pa, 130);
  assert.deepEqual(ana.positions, ['CB', 'DM']);
  assert.equal(ana.valueEur, 2_500_000);
  assert.equal(ana.contractYear, 2028);
  assert.equal(ana.heightCm, 188);
  assert.equal(pedro.foot, 'right');
  assert.deepEqual(pedro.positions, ['RW']);
});
test('min-ca / min-pa keep a player who clears either bar', () => {
  const csv = 'Name,Age,CA,PA\nA,20,130,130\nB,17,70,150\nC,25,90,90\n';
  const r = parseFmPlayersCsv(csv, { minCa: 120, minPa: 140 });
  assert.deepEqual(r.players.map((p) => p.name), ['A', 'B']);
});
test('missing required column is reported', () => {
  const r = parseFmPlayersCsv('Name,Age,CA\nA,20,100\n');
  assert.ok(r.missingColumns.includes('pa'));
  assert.equal(r.players.length, 0);
});

console.log(`\n${passed} passed`);
