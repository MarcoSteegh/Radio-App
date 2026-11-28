# World Radio Explorer

Een leerproject in React + TypeScript dat een radio-ontdekkingservaring biedt met wereldkaart, live streams en persoonlijke favorieten.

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

Andere state blijft bewust process-local en wordt niet gedeeld via Redis:
SLA-metrics, ingetrokken admin-tokens, de image-proxy cache en het
block-log. Met meerdere replicas ziet elk proces dus alleen zijn eigen
verzoeken en intrekkingen; gebruik één replica of een externe opslag als dat
niet acceptable is. Migraties draaien onder een MySQL advisory lock, zodat
gelijktijdig startende replicas dezelfde migratie niet dubbel uitvoeren.

## Scripts

- `npm run dev`: start lokale development server.
- `npm run api`: start backend API server op `http://127.0.0.1:3000`.
- `npm run build`: typecheck + productie build.
- `npm run lint`: lint checks.
- `npm test`: unit- en integratietests.
- `npm run preview`: preview van productie build.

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
- `POST /api/admin/refresh`
  - Vernieuwt een geldige admin sessie en revoke't de oude token.
- `POST /api/admin/logout`
  - Revoke't de huidige admin sessie en wist de auth-cookie.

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
