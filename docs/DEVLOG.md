# DEVLOG — self-hosted Excalidraw (create.raindrop.link)

Fork of excalidraw/excalidraw deployed with Atlas on the raindrop host. Goal:
no runtime dependency on excalidraw.com, Firebase/Google, Sentry or Simple
Analytics; our own backend (`../excalidraw-server`, contract in its `API.md`)
at `https://create-api.raindrop.link`; sign-in with sola.day.

## 2026-12-04 — Atlas deployment

- `atlas.yml` + `excalidraw-app/Dockerfile.atlas`. Build config comes from
  Atlas service variables passed as build args (`${{KEY}}`), not from a
  baked-in `.env` (Atlas does not upload `.env*` files anyway).
- Pitfalls: the root `.dockerignore` is an allowlist, so the Dockerfile lives
  in `excalidraw-app/`. BuildKit is capped at 1.5 GB: the build runs with
  `--sourcemap false` and `NODE_OPTIONS=--max-old-space-size=1024`, otherwise
  vite is OOM-killed.
- `.atlas/` (Atlas CLI local state, incl. runtime env) is git-ignored and must
  never be committed.

## 2026-12-04 — Remove tracking and third-party services (branch `selfhost`)

What and why:
- **Simple Analytics**: production `index.html` loaded
  `scripts.simpleanalyticscdn.com` for every visitor. Removed, together with
  the Excalidraw+ auto-redirect script and the Google Fonts preconnects.
  `trackEvent` is a no-op.
- **Sentry**: was wired to excalidraw.com's DSN (only active on
  excalidraw.com hosts, but still bundled). Removed `@sentry/browser`,
  `callsites`; the error boundary logs to the console.
- **Firebase** (room scene persistence in Firestore, image files in Firebase
  Storage): replaced by `data/storage.ts` calling our API —
  `PUT/GET /api/files/{shareLinks|rooms}/<id>/<fileId>` and
  `GET/PUT /api/rooms/<roomId>/scene`. The Firestore transaction is replaced by
  optimistic concurrency: read `rev`, reconcile, `PUT` with that `rev`; on 409
  re-read and retry (max 5). Payloads stay end-to-end encrypted (the room key
  never leaves the URL hash). `firebase` dependency removed.
- **Google Fonts** provider removed (scenes using a `google:` font fall back
  to the default font instead of fetching from Google).
- **Excalidraw+**: removed the export-to-Plus flow and `/excalidraw-plus-export`
  route, promo banner, sidebar promo tabs, Plus links in menu/welcome
  screen/command palette/AI rate-limit messages.
- Share links (`VITE_APP_BACKEND_V2_*`), collab socket
  (`VITE_APP_WS_SERVER_URL`), libraries and AI all point at our API.
  `useHandleLibrary` accepts `#addLibrary=` URLs only from
  `<API>/api/libraries/…` (the package's excalidraw.com allowlist is unchanged
  and no longer used by the app).

## 2026-12-04 — Sola sign-in and "My drawings"

- `auth/auth.ts`: `GET /api/me` on load. Sign-in saves `location.href`
  (with its hash) in localStorage, goes to
  `<API>/auth/sola/login?return_to=<origin>/` and, on return to the bare
  origin within 15 min, restores it with `history.replaceState` before the app
  reads the URL (no hashchange, so a room/share link is opened once). The hash
  never reaches the server.
- `cloud/`: "My drawings" dialog (main menu, welcome screen, command palette):
  list, open, rename, delete, save the current canvas as a new drawing. The
  open drawing's id is kept in localStorage; while one is open and the user is
  signed in and not in a collab session, changes autosave 3 s after the last
  document change (keyed on element versions, file count, background, name).
  Opening a share/collab link detaches the open drawing so it is not
  overwritten. Data is the regular `.excalidraw` JSON (`serializeAsJSON`
  "local", files embedded).
- Overwrite-confirm dialog offers "Save to My drawings" (when signed in)
  instead of "Export to Excalidraw+".

## 2026-12-04 — Fonts and leftovers

- Pitfall found while grepping the build: `scripts/woff2/woff2-vite-plugins.js`
  pointed `EXCALIDRAW_ASSET_PATH`, the font preloads and the Assistant
  font-faces at `excalidraw.nyc3.cdn.digitaloceanspaces.com` first. Now
  `EXCALIDRAW_ASSET_PATH = ["/"]`, preloads are local, `fonts.css` is bundled
  unchanged. `public/404.html` had its own Simple Analytics snippet and Plus
  links — removed. Sitemap/robots use create.raindrop.link.
- Still in the bundle, by design: `esm.sh` as the font loader's last-resort
  fallback (only if a local font fails to load), and user-clicked help links to
  docs.excalidraw.com / GitHub / YouTube / X / Discord. No request goes to
  them unless clicked.

## 2026-12-04 — Build variables

Atlas service variables / build args (all public, they end up in the JS):
`VITE_APP_API_URL`, `VITE_APP_WS_SERVER_URL`, `VITE_APP_BACKEND_V2_GET_URL`,
`VITE_APP_BACKEND_V2_POST_URL`, `VITE_APP_LIBRARY_URL`,
`VITE_APP_LIBRARY_BACKEND`, `VITE_APP_AI_BACKEND`, `VITE_APP_ENABLE_TRACKING`,
`VITE_APP_COLLAPSE_OVERLAY`, `VITE_APP_DEBUG_ENABLE_TEXT_CONTAINER_BOUNDING_BOX`,
`VITE_APP_ENABLE_ESLINT`, `VITE_APP_DISABLE_SENTRY`. `FIREBASE_CONFIG` and
`PLUS_*` are gone. Pitfall: a build arg passed as an empty string overrides
`.env.production` (process env wins in Vite), so every variable must be set in
Atlas.

## Verification (2026-12-04)

- `pnpm test:typecheck` passes; eslint `--max-warnings=0` passes on every
  changed file (eslint 7 crashes on `excalidraw-app/vite.config.mts` with
  "node.params is not iterable" — pre-existing, also on the upstream file).
- `pnpm build:app:docker --sourcemap false` (NODE heap 2 GB) builds. Grepping
  `excalidraw-app/build` for excalidraw.com, firebase, googleapis, gstatic,
  sentry, simpleanalytics, digitaloceanspaces leaves only docs.excalidraw.com
  help links and the esm.sh font fallback.
- Not yet tested in a browser against the live excalidraw-server.
