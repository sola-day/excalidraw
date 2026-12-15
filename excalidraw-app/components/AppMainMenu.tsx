import {
  loginIcon,
  eyeIcon,
  LoadIcon,
  presentationIcon,
  PlusIcon,
  LockedIcon,
  UnlockedIcon,
  historyIcon,
} from "@excalidraw/excalidraw/components/icons";
import { MainMenu } from "@excalidraw/excalidraw/index";
import React from "react";

import { isDevEnv } from "@excalidraw/common";

import type { Theme } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { appJotaiStore, useAtomValue, useSetAtom } from "../app-jotai";
import { LanguageList } from "../app-language/LanguageList";
import { authStateAtom, signIn, signOut } from "../auth/auth";
import {
  cloudCollabActiveAtom,
  cloudDialogOpenAtom,
  cloudSaveStatusAtom,
  currentCloudDrawingAtom,
  startNewDrawing,
} from "../cloud/CloudDrawings";

import { roomBackupsDialogOpenAtom } from "../collab/RoomBackupsDialog";
import { localHistory, historyOpen } from "../collab/frameSaves";
import { roomAccessAtom, setRoomLocked } from "../collab/roomAccess";

import { saveDebugState } from "./DebugCanvas";

export const AppMainMenu: React.FC<{
  onCollabDialogOpen: () => any;
  isCollaborating: boolean;
  isCollabEnabled: boolean;
  theme: Theme | "system";
  refresh: () => void;
  onPresent: () => void;
  excalidrawAPI: ExcalidrawImperativeAPI | null;
  /** viewing a read-only share link: only view and export items */
  sharedView?: boolean;
}> = React.memo((props) => {
  const authState = useAtomValue(authStateAtom);
  const currentDrawing = useAtomValue(currentCloudDrawingAtom);
  const saveStatus = useAtomValue(cloudSaveStatusAtom);
  const setCloudDialogOpen = useSetAtom(cloudDialogOpenAtom);
  const roomAccess = useAtomValue(roomAccessAtom);
  const setRoomBackupsOpen = useSetAtom(roomBackupsDialogOpenAtom);
  const history = useAtomValue(localHistory);
  const showHistory = useSetAtom(historyOpen);
  const isRoomHost = props.isCollaborating && roomAccess?.role === "host";

  const hostItems = isRoomHost && roomAccess && (
    <>
      <MainMenu.Item
        icon={roomAccess.locked ? UnlockedIcon : LockedIcon}
        onSelect={() => {
          setRoomLocked(roomAccess.roomId, !roomAccess.locked).catch(
            (error: any) =>
              window.alert(error?.message || "操作失败，请稍后再试"),
          );
        }}
        className="highlighted"
      >
        {roomAccess.locked ? "允许编辑（现在只有主持人能改）" : "禁止编辑"}
      </MainMenu.Item>
      <MainMenu.Item
        icon={historyIcon}
        onSelect={() => setRoomBackupsOpen(true)}
      >
        白板备份…
      </MainMenu.Item>
      <MainMenu.Separator />
    </>
  );

  const myDrawingsLabel = `我的画布${
    currentDrawing ? ` · ${currentDrawing.name}` : ""
  }${
    saveStatus === "saving"
      ? "（保存中…）"
      : saveStatus === "error"
      ? "（未保存）"
      : ""
  }`;

  const onNewCanvas = async () => {
    const api = props.excalidrawAPI;
    if (!api) {
      return;
    }
    if (props.isCollaborating && !appJotaiStore.get(cloudCollabActiveAtom)) {
      window.alert("请先结束实时协作，再新建画布。");
      return;
    }
    if (
      authState.status !== "signedIn" &&
      api.getSceneElements().length &&
      !window.confirm(
        "未登录时画布不会保存到云端，新建会清空当前画布。确定继续吗？",
      )
    ) {
      return;
    }
    try {
      await startNewDrawing(api);
    } catch (error: any) {
      window.alert(error?.message || "新建画布失败，请稍后再试");
    }
  };

  if (props.sharedView) {
    return (
      <MainMenu>
        <MainMenu.DefaultItems.Export />
        <MainMenu.DefaultItems.SaveAsImage />
        <MainMenu.DefaultItems.SearchMenu />
        <MainMenu.DefaultItems.Help />
        <MainMenu.Separator />
        <MainMenu.DefaultItems.ToggleTheme
          allowSystemTheme
          theme={props.theme}
        />
        <MainMenu.ItemCustom>
          <LanguageList style={{ width: "100%" }} />
        </MainMenu.ItemCustom>
      </MainMenu>
    );
  }

  return (
    <MainMenu>
      {hostItems}
      {props.isCollaborating && roomAccess?.canEdit && history.length > 0 && (
        <MainMenu.Item icon={historyIcon} onSelect={() => showHistory(true)}>
          本机编辑记录
        </MainMenu.Item>
      )}
      <MainMenu.Item icon={PlusIcon} onSelect={onNewCanvas}>
        新建画布
      </MainMenu.Item>
      <MainMenu.Item icon={LoadIcon} onSelect={() => setCloudDialogOpen(true)}>
        {myDrawingsLabel}
      </MainMenu.Item>
      <MainMenu.Separator />
      <MainMenu.DefaultItems.LoadScene />
      <MainMenu.DefaultItems.SaveToActiveFile />
      <MainMenu.DefaultItems.Export />
      <MainMenu.DefaultItems.SaveAsImage />
      {props.isCollabEnabled && (
        <MainMenu.DefaultItems.LiveCollaborationTrigger
          isCollaborating={props.isCollaborating}
          onSelect={() => props.onCollabDialogOpen()}
        />
      )}
      <MainMenu.Item icon={presentationIcon} onSelect={props.onPresent}>
        演示
      </MainMenu.Item>
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.Help />
      <MainMenu.DefaultItems.ClearCanvas />
      <MainMenu.Separator />
      {authState.status === "signedIn" ? (
        <MainMenu.Item
          icon={loginIcon}
          onSelect={() => {
            signOut();
          }}
        >
          {`退出登录（${authState.user.name}）`}
        </MainMenu.Item>
      ) : (
        <MainMenu.Item
          icon={loginIcon}
          onSelect={signIn}
          className="highlighted"
        >
          使用 Sola 登录
        </MainMenu.Item>
      )}
      {isDevEnv() && (
        <MainMenu.Item
          icon={eyeIcon}
          onSelect={() => {
            if (window.visualDebug) {
              delete window.visualDebug;
              saveDebugState({ enabled: false });
            } else {
              window.visualDebug = { data: [] };
              saveDebugState({ enabled: true });
            }
            props?.refresh();
          }}
        >
          Visual Debug
        </MainMenu.Item>
      )}
      <MainMenu.Separator />
      <MainMenu.DefaultItems.ToggleTheme allowSystemTheme theme={props.theme} />
      <MainMenu.ItemCustom>
        <LanguageList style={{ width: "100%" }} />
      </MainMenu.ItemCustom>
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  );
});
