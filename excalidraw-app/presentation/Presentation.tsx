// Presentation mode: every frame is a slide. Fullscreen, one frame fitted to
// the screen at a time, view-only, with a minimal overlay. Also exports the
// slides as PDF through the browser's print dialog.
import { CaptureUpdateAction, exportScene } from "@excalidraw/excalidraw";
import { getDataURL } from "@excalidraw/excalidraw/data/blob";
import { isFrameLikeElement } from "@excalidraw/element";
import { useEffect } from "react";
import { createPortal } from "react-dom";

import type {
  ExcalidrawFrameLikeElement,
  NonDeleted,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import { atom, appJotaiStore, useAtomValue } from "../app-jotai";

import "./Presentation.scss";

type Frame = NonDeleted<ExcalidrawFrameLikeElement>;

type PresentationState = {
  frameIds: string[];
  index: number;
  restore: Pick<
    AppState,
    | "viewModeEnabled"
    | "zenModeEnabled"
    | "openSidebar"
    | "scrollX"
    | "scrollY"
    | "zoom"
    | "frameRendering"
  >;
};

const presentationAtom = atom<PresentationState | null>(null);

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/** Frames in slide order: by name (natural sort), then top-to-bottom, left-to-right. */
export const getSlides = (api: ExcalidrawImperativeAPI): Frame[] =>
  (api.getSceneElements().filter((el) => isFrameLikeElement(el)) as Frame[])
    .slice()
    .sort(
      (a, b) =>
        collator.compare(a.name ?? "", b.name ?? "") || a.y - b.y || a.x - b.x,
    );

const NO_FRAMES_MESSAGE =
  "Add frames to present: each frame becomes a slide (frame tool, shortcut F).";

const showSlide = (api: ExcalidrawImperativeAPI, frameId: string) => {
  const frame = api.getSceneElements().find((el) => el.id === frameId) as
    | Frame
    | undefined;
  if (frame) {
    api.setViewport({ target: frame, fit: "contain", animation: true });
  }
};

export const startPresentation = (api: ExcalidrawImperativeAPI) => {
  if (appJotaiStore.get(presentationAtom)) {
    return;
  }
  const slides = getSlides(api);
  if (!slides.length) {
    api.setToast({ message: NO_FRAMES_MESSAGE, closable: true });
    return;
  }
  const appState = api.getAppState();
  appJotaiStore.set(presentationAtom, {
    frameIds: slides.map((f) => f.id),
    index: 0,
    restore: {
      viewModeEnabled: appState.viewModeEnabled,
      zenModeEnabled: appState.zenModeEnabled,
      openSidebar: appState.openSidebar,
      scrollX: appState.scrollX,
      scrollY: appState.scrollY,
      zoom: appState.zoom,
      frameRendering: appState.frameRendering,
    },
  });
  api.updateScene({
    appState: {
      viewModeEnabled: true,
      zenModeEnabled: true,
      openSidebar: null,
      selectedElementIds: {},
    },
    captureUpdate: CaptureUpdateAction.NEVER,
  });
  // clip content to the frame, no frame outline or title
  api.updateFrameRendering({
    enabled: true,
    clip: true,
    name: false,
    outline: false,
  });
  document.body.classList.add("is-presenting");
  document.documentElement.requestFullscreen?.().catch(() => {});
  // let fullscreen resize the viewport before fitting the first slide
  window.setTimeout(() => showSlide(api, slides[0].id), 150);
};

export const stopPresentation = (api: ExcalidrawImperativeAPI) => {
  const state = appJotaiStore.get(presentationAtom);
  if (!state) {
    return;
  }
  appJotaiStore.set(presentationAtom, null);
  document.body.classList.remove("is-presenting");
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
  const { frameRendering, ...rest } = state.restore;
  api.updateFrameRendering(frameRendering);
  api.updateScene({
    appState: rest,
    captureUpdate: CaptureUpdateAction.NEVER,
  });
};

const go = (api: ExcalidrawImperativeAPI, delta: number) => {
  const state = appJotaiStore.get(presentationAtom);
  if (!state) {
    return;
  }
  const index = Math.min(
    Math.max(state.index + delta, 0),
    state.frameIds.length - 1,
  );
  if (index !== state.index) {
    appJotaiStore.set(presentationAtom, { ...state, index });
    showSlide(api, state.frameIds[index]);
  }
};

/** Overlay and keyboard handling while presenting. */
export const PresentationOverlay = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
}) => {
  const state = useAtomValue(presentationAtom);
  const presenting = !!state;

  useEffect(() => {
    if (!presenting) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      let handled = true;
      switch (event.key) {
        case "ArrowRight":
        case "ArrowDown":
        case "PageDown":
        case " ":
          go(excalidrawAPI, 1);
          break;
        case "ArrowLeft":
        case "ArrowUp":
        case "PageUp":
          go(excalidrawAPI, -1);
          break;
        case "Home":
          go(excalidrawAPI, -Infinity);
          break;
        case "End":
          go(excalidrawAPI, Infinity);
          break;
        case "Escape":
          stopPresentation(excalidrawAPI);
          break;
        default:
          handled = false;
      }
      if (handled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    // leaving fullscreen (the browser's own Esc) ends the presentation
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) {
        stopPresentation(excalidrawAPI);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, [presenting, excalidrawAPI]);

  // end the presentation if the app goes away
  useEffect(() => () => stopPresentation(excalidrawAPI), [excalidrawAPI]);

  if (!state) {
    return null;
  }
  const { index, frameIds } = state;
  return createPortal(
    <div className="PresentationOverlay" role="toolbar" aria-label="Slides">
      <button
        type="button"
        onClick={() => go(excalidrawAPI, -1)}
        disabled={index === 0}
        title="Previous (←)"
      >
        ‹
      </button>
      <span>
        {index + 1} / {frameIds.length}
      </span>
      <button
        type="button"
        onClick={() => go(excalidrawAPI, 1)}
        disabled={index === frameIds.length - 1}
        title="Next (→)"
      >
        ›
      </button>
      <button
        type="button"
        className="PresentationOverlay__exit"
        onClick={() => stopPresentation(excalidrawAPI)}
        title="Exit (Esc)"
      >
        Exit
      </button>
    </div>,
    document.body,
  );
};

// -----------------------------------------------------------------------------
// PDF export
// -----------------------------------------------------------------------------

const escapeHTML = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[
        c
      ]!),
  );

/**
 * Renders every slide to PNG and opens them in a print window, one slide per
 * landscape page; the browser's "Save as PDF" produces the file. No PDF
 * library needed, and text stays as crisp as the 2x render.
 */
export const exportSlidesAsPDF = async (api: ExcalidrawImperativeAPI) => {
  const slides = getSlides(api);
  if (!slides.length) {
    api.setToast({ message: NO_FRAMES_MESSAGE, closable: true });
    return;
  }
  // open synchronously with the user's click, or popup blockers interfere
  const win = window.open("", "_blank");
  if (!win) {
    api.setToast({
      message: "Allow pop-ups for this site to export the slides.",
      closable: true,
    });
    return;
  }
  const title = escapeHTML(api.getName() || "Slides");
  win.document.write(
    `<!doctype html><title>${title}</title><p style="font-family:sans-serif">Rendering ${slides.length} slides…</p>`,
  );

  try {
    const elements = api.getSceneElements() as NonDeletedExcalidrawElement[];
    const appState = api.getAppState();
    const images: string[] = [];
    for (const frame of slides) {
      const blob = await exportScene({
        type: "png",
        data: { elements, appState, files: api.getFiles() },
        config: { exportingFrame: frame, scale: 2 },
      });
      images.push(await getDataURL(blob));
    }
    win.document.open();
    win.document.write(`<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title>
<style>
  @page { size: landscape; margin: 0; }
  html, body { margin: 0; padding: 0; background: #fff; }
  .page { width: 100vw; height: 100vh; display: flex; align-items: center;
          justify-content: center; page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  img { max-width: 100%; max-height: 100%; object-fit: contain; }
  @media screen { .page { height: auto; min-height: 60vh; border-bottom: 1px solid #ddd; } }
</style></head><body>
${images.map((src) => `<div class="page"><img src="${src}"></div>`).join("")}
</body></html>`);
    win.document.close();
    const imgs = Array.from(win.document.images);
    await Promise.all(
      imgs.map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              img.onload = img.onerror = resolve;
            }),
      ),
    );
    win.focus();
    win.print();
  } catch (error: any) {
    console.error(error);
    win.close();
    api.setToast({
      message: `Exporting the slides failed: ${error.message || error}`,
      closable: true,
    });
  }
};
