import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";

import ExcalidrawApp from "./App";
import { restoreUrlAfterSignIn } from "./auth/auth";
import { importRoomKeyFromUrl } from "./collab/roomAccess";

// the entry's JavaScript and CSS loaded and ran (`scripts/stats/perf.mjs`)
performance.mark("excalidraw:app-start");

// back from sign-in: restore the url (incl. hash) the user left from, before
// the app reads it
restoreUrlAfterSignIn();

// event-board host / editor link (`?key=…`): remember the key in this browser
importRoomKeyFromUrl();

// event board: the bare site root opens one fixed collab room, so everyone
// who visits lands on the same board (links with a hash or path keep working)
const eventRoom = import.meta.env.VITE_APP_EVENT_ROOM?.trim();
if (
  eventRoom &&
  window.location.pathname === "/" &&
  !window.location.hash &&
  !window.location.search
) {
  window.history.replaceState(null, "", `/#room=${eventRoom}`);
}

window.__EXCALIDRAW_SHA__ = import.meta.env.VITE_APP_GIT_SHA;
const rootElement = document.getElementById("root")!;
const root = createRoot(rootElement);
registerSW();
root.render(
  <StrictMode>
    <ExcalidrawApp />
  </StrictMode>,
);
