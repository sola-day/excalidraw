# Wildmaker frame saves

Use the matching excalidraw-server change. Set FRAME_ROOMS on the API to the event room ID. Build the app with VITE_APP_FRAME_SAVES=true and the existing VITE_APP_EVENT_ROOM. The room must already have a scene. Other rooms retain their normal saves. The feature is off by default.

Editors must save or export outstanding edits before switching. After the first patch, clients without parts support cannot read or overwrite the new scene. Keep both the original encrypted scene and the encrypted overlay when restoring a backup. Do not revert to a legacy API after patches have been accepted.

A committed edit creates an encrypted IndexedDB record in the current browser. Each frame uploads only changed elements, including deletion records. The server checks the last seen revision for each element. Acknowledgements remove only the corresponding draft. On reload the same browser opens pending drafts after fetching the cloud snapshot. A concurrent edit to the same element leaves a downloadable local copy. Site data removal, private browser expiry, failure to write IndexedDB, and edits still in an open text editor can prevent recovery. An already lost old-client edit cannot be reconstructed by this feature.

## Browser regression test

Use a fresh local test database and the server in development mode on 127.0.0.1 port 39721 with APP_ORIGIN=http://localhost:5179 and FRAME_ROOMS=aaaaaaaaaaaaaaaaaaaa. The test seeds an empty test room with a synthetic key. Run the following from the repository root in separate terminals. CHROMIUM_PATH may point to a local Chromium executable.

```sh
cd excalidraw-app
VITE_APP_FRAME_SAVES=true VITE_APP_EVENT_ROOM=aaaaaaaaaaaaaaaaaaaa,AAAAAAAAAAAAAAAAAAAAAA VITE_APP_API_URL=http://127.0.0.1:39721 VITE_APP_WS_SERVER_URL=http://127.0.0.1:39721 node_modules/.bin/vite --host localhost --port 5179 --strictPort
```

```sh
node scripts/test-frame-saves.mjs
```
