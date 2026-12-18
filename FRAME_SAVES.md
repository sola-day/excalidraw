# Wildmaker frame saves

Use the matching excalidraw-server change. Set FRAME_ROOMS on the API to the event room ID. Build the app with VITE_APP_FRAME_SAVES=true and the existing VITE_APP_EVENT_ROOM. The room must already have a scene. Other rooms retain their normal saves. The feature is off by default.

Operators should take and verify a fresh database snapshot and allow outstanding legacy requests to finish before switching. No manual export or import is required to migrate server data. After the first patch, clients without parts support cannot read or overwrite the new scene. Keep both the original encrypted scene and the encrypted overlay when restoring a backup. Do not revert to a legacy API after patches have been accepted.

A committed edit creates an encrypted IndexedDB record in the current browser. Each frame uploads only changed elements, including deletion records. The server checks the last seen revision for each element. Acknowledgements remove only the corresponding draft. On reload the same browser opens pending drafts after fetching the cloud snapshot. Automatic repairs from legacy peers and cached images have their own upload batches. Their retries and conflicts do not control the editor’s save indicator or unload prompt. A confirmed save covers the current editor’s pending batch. A pending edit made during upload is queued for another acknowledgement.

If a concurrent writer changed the same element, the client reads the committed version. An identical version and nonce confirm a previous upload. For active edits, the editor tracks which properties changed in the durable event. On a collision it replays those properties on the latest server element and retries with the new revision. A later accepted operation on the same ordinary property wins. The competing snapshot is retained locally. This is client-side reconciliation with element-level optimistic concurrency. Each encrypted upload still contains the affected elements. Reloaded drafts cannot override a newer value of the same field. Changes involving deletion, links, frame membership or replacement image files are excluded from automatic rebasing. For competing changes that cannot be combined, the server version remains on the board and the encrypted draft stays in this browser. The main menu offers 本机编辑记录 for inspecting local records without replacing the shared board. Older drafts lack an origin flag, so the list can include legacy peer edits. They retry in the background and remain available in local history until acknowledged. Even repeated failures of these uploads cannot replace the confirmation for a fresh edit. The normal retry indicator still applies to explicitly personal drafts. A missing image without local bytes in an unmarked draft stays in the local record instead of blocking subsequent edits. Site data removal, private browser expiry, failure to write IndexedDB, and edits still in an open text editor can prevent recovery. An already lost old-client edit cannot be reconstructed by this feature.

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

### Optional event room image previews

Build the frontend with `VITE_APP_ROOM_PREVIEWS=true` alongside the normal
frame room settings. After Vite finishes, from the repository root run
`node scripts/build-room-previews.mjs` with the same `VITE_APP_EVENT_ROOM`
and `VITE_APP_API_URL` in the environment and Playwright Chromium installed
(or set `CHROMIUM_PATH`). The optional first argument overrides the output
path `excalidraw-app/build/room-previews.bin`. Serve this AES-GCM encrypted file
at /room-previews.bin alongside the matching frontend. Keep the room key and
generated assets out of git. Regenerate on release to cover newly added images
and remove obsolete previews. This reads the board and never uploads files.

Only saved, uncropped images with successful previews are eligible. The editor
keeps previews out of the file store. Visible images request originals at 35%
zoom or 700 device pixels, and exports request originals independently.
New images, missing packs and decode failures use normal original loading.
Disable the flag and rebuild to revert without touching board data.

For a browser check, use the isolated legacy-room test setup with a fresh
database, enable the preview flag in Vite and run
`node scripts/test-room-previews.mjs`. It serves its own encrypted fixture.
