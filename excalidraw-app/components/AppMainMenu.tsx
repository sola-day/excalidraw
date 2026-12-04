import {
  loginIcon,
  eyeIcon,
  LoadIcon,
  presentationIcon,
} from "@excalidraw/excalidraw/components/icons";
import { MainMenu } from "@excalidraw/excalidraw/index";
import React from "react";

import { isDevEnv } from "@excalidraw/common";

import type { Theme } from "@excalidraw/element/types";

import { useAtomValue, useSetAtom } from "../app-jotai";
import { LanguageList } from "../app-language/LanguageList";
import { authStateAtom, signIn, signOut } from "../auth/auth";
import {
  cloudDialogOpenAtom,
  cloudSaveStatusAtom,
  currentCloudDrawingAtom,
} from "../cloud/CloudDrawings";

import { saveDebugState } from "./DebugCanvas";

export const AppMainMenu: React.FC<{
  onCollabDialogOpen: () => any;
  isCollaborating: boolean;
  isCollabEnabled: boolean;
  theme: Theme | "system";
  refresh: () => void;
  onPresent: () => void;
}> = React.memo((props) => {
  const authState = useAtomValue(authStateAtom);
  const currentDrawing = useAtomValue(currentCloudDrawingAtom);
  const saveStatus = useAtomValue(cloudSaveStatusAtom);
  const setCloudDialogOpen = useSetAtom(cloudDialogOpenAtom);

  const myDrawingsLabel = currentDrawing
    ? `My drawings · ${currentDrawing.name}${
        saveStatus === "saving"
          ? " (saving…)"
          : saveStatus === "error"
          ? " (not saved)"
          : ""
      }`
    : "My drawings";

  return (
    <MainMenu>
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
        Present
      </MainMenu.Item>
      <MainMenu.DefaultItems.CommandPalette className="highlighted" />
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.Help />
      <MainMenu.DefaultItems.ClearCanvas />
      <MainMenu.Separator />
      <MainMenu.Item icon={LoadIcon} onSelect={() => setCloudDialogOpen(true)}>
        {myDrawingsLabel}
      </MainMenu.Item>
      <MainMenu.DefaultItems.Socials />
      {authState.status === "signedIn" ? (
        <MainMenu.Item
          icon={loginIcon}
          onSelect={() => {
            signOut();
          }}
        >
          {`Sign out (${authState.user.name})`}
        </MainMenu.Item>
      ) : (
        <MainMenu.Item
          icon={loginIcon}
          onSelect={signIn}
          className="highlighted"
        >
          Sign in with Sola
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
      <MainMenu.DefaultItems.Preferences />
      <MainMenu.DefaultItems.ToggleTheme allowSystemTheme theme={props.theme} />
      <MainMenu.ItemCustom>
        <LanguageList style={{ width: "100%" }} />
      </MainMenu.ItemCustom>
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  );
});
