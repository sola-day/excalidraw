import { useState } from "react";
import clsx from "clsx";

import { trackEvent } from "../analytics";
import { useTunnels } from "../context/tunnels";
import { t } from "../i18n";

import DropdownMenu from "./dropdownMenu/DropdownMenu";
import {
  EmbeddableToolButton,
  EraserToolButton,
  FrameToolButton,
  FreedrawToolPopover,
  getToolLetter,
  getToolShortcut,
  HandToolButton,
  ImageToolButton,
  SelectionToolPopover,
  StickyNoteToolButton,
  TextToolButton,
  TOOLS,
} from "./Tools";
import { isToolButtonDisabled } from "./toolButtons";
import {
  bucketFillIcon,
  DotsIcon,
  drawShapeToolIcon,
  laserPointerToolIcon,
  MagicIcon,
  mermaidLogoIcon,
} from "./icons";

import "./ToolIcon.scss";
import "./MobileToolbar.scss";

import type { ToolbarToolType } from "./Tools";
import type { AppClassProperties, UIAppState } from "../types";

/** toolbar tools after hand & selection, in toolbar order; the last ones
 * move into the "⋯" menu when the phone is too narrow */
const BAR_TOOLS = [
  "image",
  "text",
  "stickynote",
  "freedraw",
  "frame",
  "embeddable",
  "eraser",
] as const;

type BarTool = typeof BAR_TOOLS[number];

const MENU_SHAPE_TOOLS: readonly ToolbarToolType[] = [
  "rectangle",
  "diamond",
  "ellipse",
  "arrow",
  "line",
];

const WIDTH = 36;
const GAP = 4;
/** hand, selection, "⋯" */
const FIXED_TOOLS = 3;

/**
 * Phone toolbar for `UIOptions.tools.shapesInMenu`: hand, selection, image,
 * text, sticky note, pen, frame, web embed, eraser; basic shapes in "⋯".
 */
export const MobileToolbarShapesInMenu = ({
  app,
  setAppState,
}: {
  app: AppClassProperties;
  setAppState: React.Component<any, UIAppState>["setState"];
}) => {
  const activeTool = app.state.activeTool;
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [toolbarWidth, setToolbarWidth] = useState(0);
  const { TTDDialogTriggerTunnel } = useTunnels();

  const imageEnabled = app.props.UIOptions.tools?.image !== false;
  const barTools = BAR_TOOLS.filter((type) => type !== "image" || imageEnabled);
  // before the first measure, show everything (the bar scrolls if needed)
  const slots =
    toolbarWidth > 0
      ? Math.max(0, Math.floor((toolbarWidth + GAP) / (WIDTH + GAP)))
      : FIXED_TOOLS + barTools.length;
  const visibleCount = Math.max(0, slots - FIXED_TOOLS);
  const visible = new Set<BarTool>(barTools.slice(0, visibleCount));
  const foldedTools = barTools.slice(visibleCount);
  const menuTools: readonly ToolbarToolType[] = [
    ...foldedTools,
    ...MENU_SHAPE_TOOLS,
  ];

  const laserToolSelected = activeTool.type === "laser";
  const bucketFillToolSelected = activeTool.type === "bucketfill";
  const drawShapeToolSelected = activeTool.type === "autoshape";
  const menuToolSelected = menuTools.find((type) => activeTool.type === type);

  const extraIcon = menuToolSelected
    ? TOOLS[menuToolSelected].icon
    : drawShapeToolSelected
    ? drawShapeToolIcon
    : laserToolSelected
    ? laserPointerToolIcon
    : bucketFillToolSelected
    ? bucketFillIcon
    : activeTool.type === "magicframe"
    ? MagicIcon
    : DotsIcon;

  const toolProps = { app, activeTool };

  return (
    <div
      className="mobile-toolbar"
      ref={(div) => {
        if (div) {
          const width = div.getBoundingClientRect().width;
          if (width !== toolbarWidth) {
            setToolbarWidth(width);
          }
        }
      }}
    >
      <HandToolButton {...toolProps} hideKeyBinding />
      <SelectionToolPopover {...toolProps} setAppState={setAppState} />
      {visible.has("image") && <ImageToolButton {...toolProps} hideShortcut />}
      {visible.has("text") && <TextToolButton {...toolProps} hideShortcut />}
      {visible.has("stickynote") && (
        <StickyNoteToolButton {...toolProps} hideShortcut />
      )}
      {visible.has("freedraw") && <FreedrawToolPopover {...toolProps} />}
      {visible.has("frame") && <FrameToolButton {...toolProps} hideShortcut />}
      {visible.has("embeddable") && (
        <EmbeddableToolButton {...toolProps} hideShortcut />
      )}
      {visible.has("eraser") && (
        <EraserToolButton {...toolProps} hideShortcut />
      )}

      <DropdownMenu open={isMenuOpen}>
        <DropdownMenu.Trigger
          className={clsx(
            "App-toolbar__extra-tools-trigger App-toolbar__extra-tools-trigger--mobile",
            {
              "App-toolbar__extra-tools-trigger--selected":
                extraIcon !== DotsIcon || isMenuOpen,
            },
          )}
          onToggle={() => {
            setIsMenuOpen(!isMenuOpen);
            setAppState({ openMenu: null, openPopup: null });
          }}
          title={t("toolBar.extraTools")}
          style={{
            width: WIDTH,
            height: WIDTH,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {extraIcon}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content
          onClickOutside={() => setIsMenuOpen(false)}
          onSelect={() => setIsMenuOpen(false)}
          className="App-toolbar__extra-tools-dropdown"
          align="start"
        >
          {menuTools.map((type) => (
            <DropdownMenu.Item
              key={type}
              onSelect={() => {
                if (app.state.activeTool.type !== type) {
                  trackEvent("toolbar", type, "ui");
                  app.setActiveTool({ type });
                }
              }}
              icon={<>{TOOLS[type].icon}</>}
              shortcut={getToolLetter(type) || TOOLS[type].numericKey}
              data-testid={`toolbar-${type}`}
              selected={activeTool.type === type}
              disabled={isToolButtonDisabled(app, type)}
            >
              {t(`toolBar.${type}`)}
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Separator />
          <DropdownMenu.Item
            onSelect={() => app.setActiveTool({ type: "autoshape" })}
            icon={drawShapeToolIcon}
            shortcut={getToolShortcut("autoshape")}
            data-testid="toolbar-autoshape"
            selected={drawShapeToolSelected}
            disabled={isToolButtonDisabled(app, "autoshape")}
          >
            {t("toolBar.autoshape")}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onSelect={() => app.setActiveTool({ type: "laser" })}
            icon={laserPointerToolIcon}
            data-testid="toolbar-laser"
            selected={laserToolSelected}
            disabled={isToolButtonDisabled(app, "laser")}
          >
            {t("toolBar.laser")}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onSelect={() => app.setActiveTool({ type: "bucketfill" })}
            icon={bucketFillIcon}
            data-testid="toolbar-bucketfill"
            selected={bucketFillToolSelected}
            disabled={isToolButtonDisabled(app, "bucketfill")}
          >
            {t("toolBar.bucketfill")}
          </DropdownMenu.Item>
          <div style={{ margin: "6px 0", fontSize: 14, fontWeight: 600 }}>
            Generate
          </div>
          {app.props.aiEnabled !== false && <TTDDialogTriggerTunnel.Out />}
          <DropdownMenu.Item
            onSelect={() => app.setOpenDialog({ name: "ttd", tab: "mermaid" })}
            icon={mermaidLogoIcon}
            data-testid="toolbar-mermaid"
          >
            {t("toolBar.mermaidToExcalidraw")}
          </DropdownMenu.Item>
          {app.props.aiEnabled !== false && app.plugins.diagramToCode && (
            <DropdownMenu.Item
              onSelect={() => app.onMagicframeToolSelect()}
              icon={MagicIcon}
              data-testid="toolbar-magicframe"
              badge={<DropdownMenu.Item.Badge>AI</DropdownMenu.Item.Badge>}
              disabled={isToolButtonDisabled(app, "magicframe")}
            >
              {t("toolBar.magicframe")}
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu>
    </div>
  );
};
