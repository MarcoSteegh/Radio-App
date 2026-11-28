# World Radio Explorer

Een leerproject in React + TypeScript dat een radio-ontdekkingservaring biedt met wereldkaart, live streams en persoonlijke favorieten.

## Productkompas

**Fase:** prototype `v0.1.0`, bedoeld voor self-hosting met één API-replica.

**Hypothese:** als iemand snel een werkende zender wil vinden, helpt een kaart
met gefilterde lijst, directe playback en automatische fallback beter dan een
lijst met links waarvan een deel dood is.

**North-star metric:** `engaged_listen_rate` = sessies met een `play_3min`-event
gedeeld door sessies met `app_open` (laatste 24 uur, via
`/api/admin/observability/summary`). Dit meet of iemand daadwerkelijk luistert,
niet alleen of iemand klikt. Ondersteunende signalen: activatie (`play_start`),
stream-start success rate, Cast success rate, fallback/offline-rate en
p95/availability uit `/api/health`.

**Niet in dit stadium (bewust):** RBAC en MFA. Er is één gedeelde
admin-identiteit voor self-hosting; de auditlog beantwoordt "wat gebeurde er en
vanaf welke host", maar er zijn nog geen rollen of tweede factoren. Wie meerdere
beheerders of compliance-eisen heeft, zet de admin-API achter een
identiteitsproxy (bijv. Authelia/oauth2-proxy) en gebruikt die als tweede factor
in plaats van MFA in de app in te bouwen. Ook horizontale schaling en
AI-aanbevelingen zijn uitgesteld; zie "Deployment-verhaal".

## Features

- Wereldkaart met interactieve radiostations (Leaflet + React-Leaflet).
- Zoeken op station, stad of genre.
- Debounced search voor vloeiende UX tijdens typen.
- Live afspelen via HTML5 audio.
- Favorieten beheren (toevoegen/verwijderen).
- Favorieten persistent in localStorage.
- Favorieten exporteren en importeren als JSON.
- Filters op land, taal en tag.
- Nearby stations op basis van geolocatie.
- Toast meldingen en loading skeletons.

## Tech Stack

- React 19
- TypeScript
- Vite
- Node.js + Express API
- MySQL (lokaal via XAMPP; productie via docker-compose)
- Leaflet
- React-Leaflet
- Zod (gedeeld API-contract tussen server en client)
- ESLint

## Deployment-verhaal

Er is één productiepad: **docker-compose** (Dockerfile bouwt de frontend en
Express selfhost `dist/`). XAMPP/lokale MySQL is uitsluitend voor lokale
development; wijzig `docker-compose.yml` + `Dockerfile` voor
productiewijzigingen, niet een tweede mechanisme.

Bij horizontale schaling (>1 API-replica) deelt de rate limiter state via
Redis: zet `RATE_LIMIT_STORE=redis`, `REDIS_URL=redis://redis:6379`, start de
redis-service met `--profile shared-state` en installeer `ioredis`. Zonder
Redis blijft limiting in-process (single instance). De limiter faalt standaard
OPEN bij een store-storing; `RATE_LIMIT_FAIL_CLOSED=true` geeft dan 503.
De beveiligingsgevoelige limiters (image/audio-proxy en admin-login) falen
altijd CLOSED (503), zodat een store-storing geen open proxy of onbeveiligde
login oplevert.

Ingetrokken admin-tokens (`admin_token_revocations`) en de auth-auditlog
(`admin_auth_audit_log`) staan wél gedeeld in MySQL (migraties 004/005). Alleen
een SHA-256-hash van de token-signature wordt opgeslagen; intrekken op replica A
geldt dus ook op replica B. Als de revocation-store onbereikbaar is, faalt admin
auth closed met `AUDIT_STATE_UNAVAILABLE`/`AUTH_STATE_UNAVAILABLE` (503) in plaats
van een mogelijk ingetrokken token te accepteren.

Andere state blijft bewust process-local en wordt niet gedeeld via Redis:
SLA-metrics, egress-counters, de image-proxy cache en het block-log. Met
meerdere replicas ziet elk proces dus alleen zijn eigen verzoeken en tellers;
gebruik één replica of een externe opslag/aggregatie als dat niet acceptable is.
`instance_id` (hostname:pid) in `/api/health` en de admin-samenvatting maakt
zichtbaar welke replica een antwoord leverde. Migraties draaien onder een MySQL
advisory lock, zodat gelijktijdig startende replicas dezelfde migratie niet
dubbel uitvoeren.

## Scripts

- `npm run dev`: start lokale development server.
- `npm run api`: start backend API server op `http://127.0.0.1:3000`.
- `npm run build`: typecheck + productie build.
- `npm run lint`: lint checks.
- `npm test`: unit- en integratietests.
- `npm run preview`: preview van productie build.
- `npm run test:e2e`: Playwright-tests; artifacts gaan naar `test-results-e2e/`.

## Kwaliteit en observability

`shared/contracts.js` is de enige bron van waarheid voor het API-contract.
Server en client importeren dezelfde zod-schemas, zodat veldnamen en coercies
niet uit elkaar kunnen groeien. Een clientresponse die het schema niet haalt,
wordt geweigerd met `INVALID_RESPONSE` in plaats van stil verkeerd te worden
geïnterpreteerd. De app compileert met `strict`, `noUncheckedIndexedAccess` en
`exactOptionalPropertyTypes`.

`src/lib/correlation.ts` geeft elke browsertab één anonieme id. Die id gaat als
`sessionId` mee met analytics-events en error-reports en als `correlation_id`
tag (plus session context) naar Sentry. Er worden geen gebruikersgegevens of
IP-adressen in opgeslagen; de bestaande `session_id`-kolommen en
admin-endpoints blijven ongewijzigd.

De audio-proxy wordt naast mocked unittests ook met echte HTTP-servers getest:
streaming, CORS/preflight, backpressure, byte-limiet en idle-timeout lopen over
echte Express- en Node-sockets.

## Starten

1. Installeer dependencies:

```bash
npm install
```

2. Importeer het schema in MySQL:

```bash
mysql -u root -p radio_app < supabase/schema.sql
```

3. Zet lokale omgevingsvariabelen:

- Frontend `.env.local`:

```bash
VITE_API_BASE_URL=http://127.0.0.1:3000/api
```

- Backend (bijv. `.env` in project root):

```bash
NODE_ENV=development
API_PORT=3000
API_HOST=127.0.0.1
API_CORS_ORIGIN=http://localhost:5173,http://127.0.0.1:5173
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
# Gebruik in productie geen root; maak een dedicated DB-user met alleen de nodige rechten.
MYSQL_USER=root
MYSQL_PASSWORD=
MYSQL_ROOT_PASSWORD=
MYSQL_DATABASE=radio_app
SERVICE_KEY=change-me
IMAGE_PROXY_ALLOWED_HOSTS=
ADMIN_USERNAME=admin
ADMIN_PASSWORD=change-me
ADMIN_TOKEN_SECRET=change-me-to-a-long-random-secret
ADMIN_COOKIE_SECURE=false
VITE_OBSERVABILITY_ENABLED=false
```

Bij `NODE_ENV=production` weigert de server te starten als `SERVICE_KEY`,
`ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_TOKEN_SECRET` of `MYSQL_PASSWORD`
ontbreken of een bekende standaardwaarde hebben (`admin`, `change-me`,
`dev-secret`, `radio`, ...). Ook moet `ADMIN_COOKIE_SECURE=true` zijn.
De localhost-CORS-defaults vervallen in productie; zet `API_CORS_ORIGIN`
expliciet op je publieke frontend-origin. Migraties zijn bij een fataal:
de server stopt dan in plaats van met een halve schema-uitvoering verder te gaan.

4. Start backend API:

```bash
npm run api
```

5. Start development server:

```bash
npm run dev
```

6. Open de URL die Vite toont in de terminal.

## Productie (Docker Compose)

`docker-compose.yml` bouwt de frontend in de Dockerfile en laat Express de
resulterende `dist/` selfhosten; een aparte webserver is niet nodig. Onbekende
`/api/*`-paden antwoorden met JSON (`{"code":"NOT_FOUND","message":"..."}`)
in plaats van de SPA-index.

De DB-poort is alleen op `127.0.0.1` gebonden. Zet vóór `docker compose up` deze
variabelen in je `.env` (compose weigert te starten als ze ontbreken):

```bash
MYSQL_ROOT_PASSWORD=<sterk wachtwoord>
MYSQL_USER=<dedicated db-user, niet root>
MYSQL_PASSWORD=<sterk wachtwoord>
SERVICE_KEY=<willekeurige sleutel>
ADMIN_USERNAME=<admin-gebruiker>
ADMIN_PASSWORD=<sterk wachtwoord>
ADMIN_TOKEN_SECRET=<lange willekeurige secret>
API_CORS_ORIGIN=https://jouwe-domein.example
```

`NODE_ENV=production` en `ADMIN_COOKIE_SECURE=true` staan al in compose. Optioneel:
`MYSQL_DATABASE` (default `radio_app`), `SENTRY_DSN`, `VITE_OBSERVABILITY_ENABLED`.

## Data Source

- Station metadata en stream URLs worden opgehaald via de publieke Radio Browser API.
- Station data wordt lokaal opgeslagen in MySQL via de API-laag.

## Admin API

Admin review endpoints gebruiken login + server-side sessiecookie (httpOnly).

- `POST /api/admin/login`
  - Body: `{ "username": "...", "password": "..." }`
  - Response: `{ "authenticated": true, "expiresAt": 123456789 }`
- `GET /api/admin/auth-status`: status van de sessie (ook zonder auth-middleware).
- `POST /api/admin/refresh`
  - Vernieuwt een geldige admin sessie en revoke't de oude token (gedeeld in MySQL).
- `POST /api/admin/logout`
  - Revoke't de huidige admin sessie en wist de auth-cookie.
- `GET /api/admin/auth/audit?limit=50`: recente `login_success`, `login_failure`,
  `logout` en `refresh` (max 200). Gebruikersnaam en IP zijn gehasht.

Login, logout, refresh en mislukte logins worden gelogd in
`admin_auth_audit_log`. Als de audit-store een succesvolle actie niet kan
wegschrijven, antwoordt de server 503 (`AUDIT_UNAVAILABLE`) in plaats van de
actie ongemerkt te laten slagen. RBAC en MFA zijn bewust non-goals (zie
"Productkompas").

- `GET /api/admin/submissions?status=pending|approved|all&offset=0&limit=100`
  - Haalt ingestuurde stations op voor review.
- `PATCH /api/admin/submissions/:id`
  - Body: `{ "approved": true }` of `{ "approved": false }`.
  - Bij `approved: true` vult de database-trigger automatisch de `stations` tabel.

Deze endpoints vereisen een geldige admin sessiecookie.

`POST /api/admin/stations/bulk-upsert` blijft beveiligd met `x-service-key` voor importscripts.
- `POST /api/admin/stations/bulk-upsert`
  - Verwacht array met station objects, gebruikt door `scripts/import-stations.mjs`.

## API Hardening

- `POST /api/submissions` heeft basis rate limiting op IP:
  - `SUBMISSION_RATE_LIMIT_WINDOW_MS` (default `60000`)
  - `SUBMISSION_RATE_LIMIT_MAX` (default `5`)
- Fouten van de backend volgen een consistente shape:
  - `{ "code": "SOME_ERROR_CODE", "message": "..." }`

## Favicon Proxy Cache

- `GET /api/image-proxy` gebruikt een in-memory cache voor favicon responses.
- Cache tuning via env vars:
  - `IMAGE_PROXY_CACHE_TTL_MS` (default `600000`)
  - `IMAGE_PROXY_CACHE_MAX_ITEMS` (default `500`)

## Image Proxy Security

- `GET /api/image-proxy` blokkeert localhost/private netwerk targets (SSRF mitigatie).
- Redirects worden handmatig gevolgd (maximaal 3 hops); élke hop wordt opnieuw
  gevalideerd, dus een publieke URL die naar `127.0.0.1` doorstuurt wordt geblokkeerd
  vóór de tweede request.
- Alleen raster-content is toegestaan: `image/png`, `image/jpeg`, `image/gif`,
  `image/webp` en `image/avif`. `image/svg+xml` wordt geweigerd (415).
- Optionele host allowlist via `IMAGE_PROXY_ALLOWED_HOSTS` (comma-separated).
  - Ondersteunt exacte hosts en wildcard suffixes zoals `*.example.com`.
- Aparte rate limiting op image proxy:
  - `IMAGE_PROXY_RATE_LIMIT_WINDOW_MS` (default `60000`)
  - `IMAGE_PROXY_RATE_LIMIT_MAX` (default `120`)

`GET /api/audio-proxy` gebruikt dezelfde redirect-validatie: maximaal 3 hops,
elke hop opnieuw gecheckt op private/lokale adressen en alleen http/https.

### Egress-limieten

De audio-proxy is een open relay, dus naast IP-rate limiting en maximaal 20
gelijktijdige streams gelden er harde grenzen per stream:

- `AUDIO_PROXY_MAX_BYTES_PER_STREAM` (default `26214400` = 25 MiB, `0` = onbeperkt).
- `AUDIO_PROXY_IDLE_TIMEOUT_MS` (default `20000`): geen upstream-data binnen
  deze tijd beëindigt de stream.
- `AUDIO_PROXY_MAX_CONCURRENT_STREAMS` (default `20`).

Tellers (`streams_started`, `streams_completed`, `streams_failed`, `byte_caps`,
`idle_timeouts`, `upstream_errors`, `client_aborts`, `bytes_egressed`,
`active_streams`) staan in `/api/health` onder `egress` en in
`/api/admin/observability/summary`. Ze zijn process-local; scrape elke replica
als je meerdere instanties draait.

## Reverse proxy (nginx / Caddy)

Express selfhost de frontend, maar een TLS-terminerende reverse proxy wordt
aanbevolen. Belangrijk: `X-Forwarded-For` moet **alleen** van je eigen proxy
komen. Zet in de app `TRUST_PROXY=true` (of `TRUST_FORWARDED_FOR=true`) en laat
de proxy bestaande headers overschrijven, zodat een client zijn eigen
rate-limit-key niet kan spoofen. Voor de audio-proxy moet buffering uit, anders
wordt een live stream gebufferd en lijkt de idle-timeout ten onrechte af te lopen.

nginx (fragment):

```nginx
location /api/audio-proxy {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 60s;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Caddy (fragment):

```caddyfile
example.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Forwarded-For {client_ip}
        flush_interval -1
    }
}
```

Beperk daarnaast op infra-niveau het aantal verbindingen per IP (nginx
`limit_conn`/`limit_req`, Caddy `rate_limit`) zodat de limiter niet de enige
verdediging is. Zet `API_CORS_ORIGIN` op de publieke origin en laat
`ADMIN_COOKIE_SECURE=true` staan; de cookie is `SameSite=Lax` en `HttpOnly`.

## SLA-metrics

De SLA-middleware (`server/middleware/sla.js`) houdt per endpoint een
ring-buffer bij van de laatste 2000 requests binnen 24 uur en levert daarop
availability, p95-latency en een error-budget aan `/api/health` en
`/api/admin/observability/summary` (target: 99,5%). Paden worden genormaliseerd
(UUID's, hex- en numerieke id's worden `:id`), zodat elke route één bucket
krijgt in plaats van één per station of submission. Deze metrics zijn
process-local (zie "Deployment-verhaal").

## Observability

- Events worden door de frontend gebatch (`POST /api/observability/events` met
  `{ "events": [...] }`); de server accepteert zowel batches als één los event.
  Maximaal 20 events per batch, antwoord `202 { "accepted": <aantal> }`.
- Eenmalige transportfouten schakelen de client niet permanent uit; de volgende
  batch probeert het opnieuw.
- In development is observability standaard uit, in productie standaard aan.
  Overschrijven met `VITE_OBSERVABILITY_ENABLED=true|false`.

## JSON import/export formaat (favorieten)

- Export levert een array van station objecten op.
- Import verwacht dezelfde structuur.
- Ongeldige items worden genegeerd door sanitization.

Voorbeeld:

```json
[
  {
    "stationuuid": "abc123",
    "name": "Example FM",
    "country": "Netherlands",
    "state": "",
    "favicon": "",
    "url_resolved": "https://example.com/stream",
    "language": "dutch",
    "tags": "pop,news",
    "votes": 0,
    "clickcount": 0,
    "geo_lat": 52.37,
    "geo_long": 4.9
  }
]
```

## Opmerkingen

- Niet elke publieke stream is altijd online.
- Geolocatie vereist browsertoestemming.
- Dit project is bedoeld voor persoonlijk leren en experimenteren.

## Roadmap

- Station health checks: periodiek stream URLs valideren en offline stations automatisch verbergen.
- Audio UX: volume normalisatie en fade-in/fade-out tussen stations.
- Favorites UX: drag-and-drop sortering en pinnen van favoriete stations.
- Zoekkwaliteit: fuzzy search en score-gebaseerde ranking.
- PWA: installeerbare app met basis offline shell.
- Theming: light/dark mode toggle met persistente voorkeur.
- Testdekking: unit tests voor sanitization/import en integratietests voor filterflows.

## Rate limit configuratie (gecentraliseerd)

Alle API-rate limits gebruiken één gedeelde limiter met een pluggable store
(`server/middleware/rateLimitStore.js`; in-memory of Redis, zie
"Deployment-verhaal"). Voor de audio proxy:

- `AUDIO_PROXY_RATE_LIMIT_WINDOW_MS` (default `60000`)
- `AUDIO_PROXY_RATE_LIMIT_MAX` (default `30`)

Rate-limit keys zijn standaard gebaseerd op `req.ip`. Alleen als de server
achter een vertrouwde reverse proxy staat, `X-Forwarded-For` meenemen via
`TRUST_PROXY=true` (of alias `TRUST_FORWARDED_FOR=true`). Bij het negeren van
deze optie kan een client zijn limiter-key niet vervalsen.
