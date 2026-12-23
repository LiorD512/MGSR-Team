# FM Easy Search (`/fm-easy-search`)

Search the Football Manager player database by club requirements, then get the Transfermarkt profile of each hit.

## Flow

1. Pick an open club request (loads position, age range, fee ceiling x2 as FM value cap) or set conditions by hand:
   position, age, CA, PA, FM value, height, foot, nationality, contract end.
2. `POST /api/fm-easy-search/search` filters the Firestore `FmPlayers` index and ranks hits
   (potential weighs more for under-23s, current ability more for older players). Each hit carries up to 4 "why" reasons.
3. For each hit `GET /api/fm-easy-search/tm-match` finds the Transfermarkt profile with the
   Transfermarkt quick search, scored on name (0-60), age (-20..15) and club (0-25). The result is cached in
   `ScrapingCache` for 30 days. The first 12 cards resolve automatically, the rest on demand.
4. A card can be added to the shortlist (`shortlistAdd`, same as TM Easy Search).

Both API routes require a Firebase ID token (`Authorization: Bearer`).

## Data source: the `FmPlayers` index

FMInside sits behind Cloudflare, which blocks server and datacenter IPs, and its filter endpoint is not stable
(see `FMINSIDE_WOMEN_PLAYER_LOOKUP_FLOW_LOG.md`). The feature therefore searches its own index, loaded from an FM export:

```bash
cd mgsr-web
export GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json
npm run import:fm -- path/to/fm-export.csv --min-ca=100 --min-pa=120 --dry-run   # check the parse first
npm run import:fm -- path/to/fm-export.csv --min-ca=100 --min-pa=120
```

Required columns (any order): `Name`, `Age`, `CA`, `PA`. Optional: `UID`, `Club`, `Nat`, `Position`, `Height`,
`Left Foot`/`Right Foot` (or `Foot`), `Value`, `Contract Expires`, `URL`. See `scripts/samples/fm-players-example.csv`.
Dynamic PA ("-130", "100-130") uses the upper bound. Import is an upsert and never deletes.

## Cost

- Firestore: a search reads at most 3000 docs (about $0.002). Storage for 10k players is a few MB.
- Importing 10k players is about 10k writes (about $0.02).
- Transfermarkt lookups use the existing scraper (no paid API) and add Vercel function time only.
- No AI/LLM calls: the "why" text is built from the FM data.

## Tests

`npm run test:fm` (matching, filtering, CSV parsing, Transfermarkt scoring).
