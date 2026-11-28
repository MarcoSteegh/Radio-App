# Changelog

Alle noemenswaardige wijzigingen in dit project worden hier gedocumenteerd.
Het formaat volgt [Keep a Changelog](https://keepachangelog.com/) en het project
gebruikt [SemVer](https://semver.org/). De actuele versie staat in
`package.json` en wordt via `/api/health` (`version`) ontsloten.

## [Unreleased]

### Changed

- Rate limiting en de image-proxy cache zitten nu achter een pluggable
  store-interface (`server/middleware/rateLimitStore.js`). Standaard blijft de
  state in-process; zet `RATE_LIMIT_STORE=redis` + `REDIS_URL` (en installeer
  `ioredis`) om limiter-state te delen tussen meerdere API-replica's.
- De rate limiter faalt standaard OPEN bij een store-storing (een Redis-uitval
  degradereert limiting in plaats van de API); `RATE_LIMIT_FAIL_CLOSED=true`
  keert dit om en geeft dan 503.
- `StationList`: de dubbele virtualisatie-rendering (favorieten +
  top-resultaten, ±40 regels identieke JSX) samengevoegd tot één memoized
  `VirtualStationRows`-component.
- `useFavorites`: `favoriteIdSet` is nu een afgeleide memoization in de hook
  zelf; `favoritesById` is de enige bron van waarheid.
- Commentaar toegevoegd bij de React Compiler-uitzetting ("use no memo") en de
  `react-hooks/incompatible-library`-uitzondering in `StationList`.
- SLA-metrics normaliseren request-paden (UUID's, hex- en numerieke id's ->
  `:id`), zodat de ring-buffers niet per station/submission groeien.
- Admin-credentials worden als SHA-256-digest constant-time vergeleken in
  plaats van een plaintext-vergelijking met vaste 256-byte buffers; lange
  wachtwoorden worden niet meer afgekapt.
- Migraties draaien onder een MySQL advisory lock op één pooled connection,
  zodat gelijktijdig startende replicas niet dubbel migreren.
- De PWA tile-cache regex dekt nu ook de `a.`/`b.`/`c.`-shards van
  OpenStreetMap; `imageCache.js` volgt dezelfde codeerstijl als de rest van
  `server/`.
- Documentatie verduidelijkt welke state process-local blijft (SLA, token
  revocation, image cache, block-log) en dat beveiligingsgevoelige limiters
  fail-closed zijn.

### Added

- `version`-veld in `/api/health`, afgeleid uit `package.json`.
- `CHANGELOG.md` voor versiebeheer.
- Centrale inline SVG-iconenset (`src/components/Icons.tsx`) vervangt de
  platform-afhankelijke emoji-glyphs (⏸ 🔊 ★ ☆ ↺ ◌ x) in speler en stationslijst.
- PWA offline fallback: navigaties krijgen de precached `offline.html`, met een
  denylist voor `/api/`-requests.

## [0.0.0] – 2026-11-28

### Added

- Eerste werkende versie: wereldkaart met stations, zoeken met debounce,
  favorieten (lokaal + import/export), fallback bij offline streams,
  admin-reviewflow met sessie-auth, image/audio proxy's met SSRF-mitigatie,
  rate limiting, observability-ingest en PWA-shell.
