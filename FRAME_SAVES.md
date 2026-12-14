# Wildmaker frame saves

Use the matching excalidraw-server change. Set FRAME_ROOMS on the API to the event room ID. Build the app with VITE_APP_FRAME_SAVES=true and the existing VITE_APP_EVENT_ROOM. The room must already have a scene. Other rooms retain their normal saves. The feature is off by default.

Operators should take and verify a fresh database snapshot and allow outstanding legacy requests to finish before switching. No manual export or import is required to migrate server data. After the first patch, clients without parts support cannot read or overwrite the new scene. Keep both the original encrypted scene and the encrypted overlay when restoring a backup. Do not revert to a legacy API after patches have been accepted.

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

## Refresh migration

The first load reads the original encrypted scene and overlays any changes. No conversion or import by the editor is required. A legacy editor sending a newer scene to a connected, authorized client can supply missing edits. Already deleted items and pending local drafts take precedence over older peer data. If an old image is unavailable remotely, an editor can recover matching data in the browser's files-db after verification against the content ID. The unscoped personal canvas is never imported. Old collaboration mode paused local canvas saves. A browser refresh cannot retrieve memory that was never persisted or shared.

Run node scripts/test-legacy-room.mjs against a fresh database with the same local settings as the frame test. It uses a legacy encrypted board, a missing server file with matching local bytes, an unrelated private canvas, an older editor and a reload.

## Operator checklist

1. Check the latest revision and the automated backup. Restore the fresh database dump to an isolated instance, run the additive migration, and compare the original columns, file bytes and backup contents.
2. Upgrade the API before the client. Confirm that existing encrypted snapshots still load. Configure the target room only. Keep both the old and new static assets available. Allow active editors to finish outstanding requests before enabling partial saves.
3. On refresh the client reads both formats, overlays any newer changes, recovers room-scoped drafts and checks old file references. Check the room in a fresh browser and verify the next automatic backup includes all parts. Do not replace the original snapshot with an empty board on startup failure.
4. If the client needs to be reverted after partial saves, keep a reader that understands parts. Stop accepting new changes before reconciliation, preserve a fresh snapshot and check the highest revision. Never replace newer rows with an older dump.
