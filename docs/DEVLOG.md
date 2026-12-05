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

## 2026-12-04 第二到四期前端：团队、文件夹、搜索、版本历史、持久协作、评论、演示

服务端接口见 excalidraw-server/API.md，这一批全部是前端改动。

**团队与空间**（cloud/CloudDrawingsDialog.tsx、cloud/TeamSettings.tsx、cloud/InviteHandler.tsx）
- "My drawings" 顶部加了空间切换（Personal 加上各个团队）、"New team"，以及团队的 "Team settings"。
- 团队设置可以改名（admin 及以上）；成员列表里可以改角色、移除成员，规则与服务端一致：只有 owner 能任命或管理 admin，owner 本身不能被改动。还可以生成邀请链接（选角色、复制）、退出团队（非 owner）、删除团队（owner，需要输入团队名确认）。
- 打开 `#invite=<token>` 链接时：未登录先提示用 Sola 登录，复用已有的"保存 URL 再跳转登录"流程，登录回来链接还在；已登录则提示"Join <团队> as <角色>?"，接受后清掉 hash，打开 My drawings 并切到该团队。

**文件夹与搜索**
- 左侧是文件夹树（服务端返回扁平列表，客户端拼成树），另有 "All drawings" 和 "Not in a folder" 两项。可以新建、重命名、移动文件夹（目标列表会排除自己和子孙，避免成环）、删除文件夹；每个画布可以用下拉框移到某个文件夹。
- 搜索框走 `workspaceId=all&q=`，在所有空间里搜索，结果带空间名标签，输入后 300ms 再请求。
- "Save to cloud" 存到当前选中的空间和文件夹。
- viewer 看不到任何写操作。以 viewer 身份打开画布时会进入只读模式（viewModeEnabled），不会自动保存。

**状态重构**（cloud/cloudState.ts）
- 打开的画布现在记录 workspaceId、role，以及是否在团队协作房间里。
- 踩坑：第一期里打开另一张画布时，替换画布内容会触发 onChange，可能把新内容自动保存进上一张画布（debounce 期间 current 还没切换）。现在打开或恢复时先取消已排队的保存，并在替换期间暂停自动保存。
- 团队画布在协作时，本地存储会暂停（LocalData.pauseSave）；viewer 的本地副本也不可靠。所以刷新页面后，这两类画布会从服务端重新打开，并重新加入协作房间。个人画布保持第一期的行为：使用本地副本。
- 退出登录时关闭当前画布并离开房间。保存时遇到 404 或 403（画布被删除、被移出团队）会自动关闭画布，继续本地编辑。

**版本历史**（cloud/VersionHistory.tsx）
- 列表显示时间、作者和大小。预览是把那个版本用 exportScene 渲染成 SVG 放进对话框，不另起一个编辑器。
- 支持"恢复"（会先保存当前编辑，服务端也会先给当前内容做快照，所以可以撤回）和"立即保存版本"。
- 恢复时用 replaceSceneAsEdit：同 id 的元素版本号设为比现有值更大，当前有但旧版本里没有的元素标记删除。这样在协作中恢复时，其他人那边的合并结果也会以恢复后的内容为准。如果直接用旧版本的元素，它们的版本号更低，会被对端忽略。

**持久协作**（cloudState.openCloudDrawing）
- editor 及以上打开团队画布时，先 POST /api/drawings/:id/collab 拿到固定的房间号和 key，再用 Collab 的 startCollaboration 进入房间（程序调用，不改 URL hash）。房间里已有的内容（其他人的当前画面，或房间存储的副本）和云端保存的版本用 reconcileElements 合并后放到画布上。
- 协作期间自动保存照常运行，每个 editor 都会保存，服务端以最后写入为准，协作层保证大家内容一致。
- 这类会话的协作按钮改为打开 My drawings（显示 "Live with your team"），命令面板里隐藏 "Stop session"。关闭或切换画布时离开房间。个人画布不进协作。

**评论**（cloud/Comments.tsx，侧边栏 "comments" 标签）
- 显示评论线程（作者、时间、内容、回复），可以回复、标记已解决或重新打开（作者或 editor）、删除自己的评论，已解决的评论默认折叠。
- "Pin to canvas"：点一下画布记录画布坐标。打开评论标签时，钉子会显示在画布上，跟随平移和缩放（onScrollChange 加窗口 resize）；点钉子会高亮对应的线程并滚动到它，线程上的编号可以把视图移到钉子位置。
- 评论标签打开期间每 15 秒刷新一次（页面不可见时跳过）。Ctrl/Cmd+Enter 发送评论。

**演示**（presentation/Presentation.tsx）
- 主菜单和命令面板里有 "Present"。每个 frame 是一页，按名称自然排序，同名的按 y、x 排序。
- 演示时进入全屏、只读加禅模式，开启 frame 裁剪并隐藏标题和边框，用 setViewport fit:"contain" 让每页铺满屏幕，并隐藏编辑器界面（body.is-presenting）。底部有半透明的上一页/下一页/页码/退出控件（portal 到 body）。
- 快捷键：←/→/↑/↓/空格/PageUp/PageDown/Home/End/Esc，在捕获阶段拦截，避免触发编辑器的快捷键。退出全屏时自动结束演示，并恢复之前的状态。
- "Export slides as PDF"：每个 frame 用 exportScene 导出 2 倍 PNG，放进一个打印窗口，每页一张图、横向，调用 window.print()，由浏览器"另存为 PDF"。选这个方案是因为不引入 PDF 库、包不变大，清晰度由 2 倍渲染保证。打印窗口在点击时同步打开，避免被弹窗拦截。
- 没有 frame 时用 toast 提示先加 frame。

**验证**
- `pnpm test:typecheck` 通过；改动的文件 eslint --max-warnings=0 通过。
- `pnpm build:app:docker --sourcemap false`（Node 堆 2GB）构建成功。
- `pnpm vitest run excalidraw-app` 4 个文件 6 个测试全部通过。

**还没验证**：还没有在浏览器里对着线上服务端实际跑过，特别是：
- 团队画布的多人实时协作，以及其中的图片
- 刷新后重新进入房间
- 钉子在各种缩放下的位置
- 演示的全屏行为（Safari）
- 打印出的 PDF 分页

## 2026-12-04 修复：个人素材库预览图被压扁

**问题**：jiangplus 反馈（Mac 截图）个人素材库里的素材显示成一根窄长条。
**原因**：`.library-unit__dragger > svg` 保留了 SVG 的 width/height 属性（自然尺寸，通常大于 55px），靠 `flex-grow` + `max-width/max-height` 缩小。WebKit（Safari）在这种情况下只压缩一个方向。Chromium 下复现不出来。这是上游代码，不是我们改出来的。
**修改**：SVG 显式设 `width/height: 100%`、`flex: 1 1 0`、`min-*: 0`，靠 viewBox 保持比例；格子内留 0.375rem 边距。带名字的搜索结果卡片走 `.library-unit__preview`，不受影响。
**验证**：Chromium 下用 Playwright 加入圆、方、扁矩形三个素材，截图比例正确。本机缺 WebKit 依赖（gtk4 等），没有在 Safari 内核下实测，需 jiangplus 在 Safari 上确认。

## 2026-12-05 登录后自动存云端 + 新建画布 + 云端界面中文（#draw:#4）

**问题**：jiangplus 登录后在“我的画布”里看不到之前画的图。原因是登录不会上传当前画布，必须手动“保存到云端”，线上数据库里一张云端画布都没有。
**修改**：
- 已登录且当前画布不是云端画布时，自动存成一张新的个人画布（有内容立即存，空画布在第一次编辑后存），默认名“画布 YYYY-MM-DD HH:mm”（编辑器自动生成的 Untitled-日期 名字不用）。之后照常自动保存。
- 分享链接 / 协作链接打开的内容只在被编辑后才存；关闭画布或退出登录后画布内容没变的，重新登录时直接重新打开原画布，不会存出副本（localStorage `excalidraw-cloud-detached`）。
- 主菜单顶部新增“新建画布”：先保存当前画布（失败则不清空），再给一张空白画布；未登录时会先确认。临时协作中不允许新建。
- “我的画布”对话框、评论、团队、版本历史、邀请、菜单和欢迎页的自建界面改为中文；个人空间显示“个人”。
**验证**：tsc 通过；excalidraw-server/scripts/e2e-local 16/16 通过（新增：未登录画的图登录后自动上云、命名保存、刷新不产生重复、新建画布）。
