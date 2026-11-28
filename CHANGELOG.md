# Changelog

Alle noemenswaardige wijzigingen in dit project worden hier gedocumenteerd.
Het formaat volgt [Keep a Changelog](https://keepachangelog.com/) en het project
gebruikt [SemVer](https://semver.org/). De actuele versie staat in
`package.json` en wordt via `/api/health` (`version`) ontsloten.

## [Unreleased]

### Added

- Productkompas in `README.md` met `v0.1.0` als self-hosted prototype, één
  producthypothese en `engaged_listen_rate` (`play_3min` / `app_open`) als
  north-star metric in `/api/admin/observability/summary`. RBAC en MFA zijn
  expliciet non-goals.
- Gedeelde admin-token revocation in MySQL (`admin_token_revocations`, migratie
  004). Alleen een SHA-256-hash van de signature wordt opgeslagen; intrekken
  geldt op elke replica en faalt closed (503) als de store onbereikbaar is.
- Auth-auditlog (`admin_auth_audit_log`, migratie 005) voor login-succes,
  login-failure, logout en refresh, met gehashte gebruikersnaam/IP en een
  admin-only endpoint `GET /api/admin/auth/audit?limit=50`.
- `instance_id` (hostname:pid) in `/api/health`, `/api/readyz` en de
  admin-samenvatting, zodat metrics aan één replica te koppelen zijn.
- Egress-tellers voor de audio-proxy (`bytes_egressed`, `byte_caps`,
  `idle_timeouts`, `active_streams`, ...) in `/api/health` en de
  admin-samenvatting, plus nginx/Caddy reverse-proxyvoorbeelden in `README.md`.
- CI secret-scanning (`scripts/check-secrets.mjs`) en
  `npm audit --audit-level=high` als blokkerende stappen.
- Eén gedeeld zod-contract in `shared/contracts.js` voor server en client.
  De API valideert stations en submissions met dezelfde schemas die de client
  gebruikt; een response die niet matcht faalt closed met `INVALID_RESPONSE`.
- Striktere TypeScript-instellingen (`strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`) voor zowel de app- als de node-configuratie.
- Playback in `useAudio` is een discriminated-union-state machine met
  request-id's: late media-events en source-switches kunnen niet langer een
  ongeldige combinatie van `playing`, `buffering` en `autoPlayBlocked` geven.
- Eén anonieme correlatie-id per tab (`src/lib/correlation.ts`), gedeeld door
  `trackEvent`, `trackError` en Sentry (`correlation_id` tag + session context).
- Echte HTTP-integratietests voor de audio-proxy over Express en Node-sockets:
  streaming, CORS/preflight, backpressure, byte-cap en idle-timeout.

### Changed

- Audio-proxy heeft nu per-stream byte- en idle-limieten
  (`AUDIO_PROXY_MAX_BYTES_PER_STREAM`, `AUDIO_PROXY_IDLE_TIMEOUT_MS`,
  `AUDIO_PROXY_MAX_CONCURRENT_STREAMS`) naast de bestaande IP-rate limiting en
  redirect-validatie.
- `verifyAdminToken`, `revokeAdminTokenSignature`, `requireAdminAuth` en de
  admin-authroutes zijn async; logout/refresh geven 503 als revocation of audit
  niet kan worden weggeschreven.
- Dependency-updates via `npm audit fix`: High/Critical (o.a. `proxy-addr` en
  `vite`) zijn weg; 4 moderate dev-only findings blijven in
  `vite-plugin-pwa` -> `workbox-build` -> `glob`/`minimatch`.
- `zod` is een directe dependency; handmatige, uiteengegroeide validators voor
  stations en submissions zijn vervangen door het gedeelde contract.
- Analytics-events gebruiken de gedeelde correlatie-id als `sessionId`; de
  bestaande databasekolommen en admin-endpoints blijven ongewijzigd.

## [0.1.0] – 2026-11-28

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
- Documentatie verduidelijkt welke state process-local blijft (SLA, egress,
  image cache, block-log), welke gedeeld is (token revocation, auth-auditlog)
  en dat beveiligingsgevoelige limiters fail-closed zijn.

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
