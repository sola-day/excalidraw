/**
 * Paths, besides `/`, that the app is served on.
 *
 * Adding a path here lets the service worker serve the cached app for it
 * (see `navigateFallbackAllowlist` in vite.config.mts). The host must serve
 * the app for it too, or the path is a 404: add a matching rewrite to
 * `/index.html` in the root vercel.json (tests/appRoutes.test.ts checks it).
 */
export const APP_ROUTES: Readonly<Record<string, string>> = {
  /** a cloud drawing: /d/<drawing id> (see cloud/drawingUrl.ts) */
  drawing: "/d/(.*)",
};
