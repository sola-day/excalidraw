import { DefaultSidebar, Sidebar } from "@excalidraw/excalidraw";
import { messageCircleIcon } from "@excalidraw/excalidraw/components/icons";
import { useUIAppState } from "@excalidraw/excalidraw/context/ui-appState";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { COMMENTS_TAB, CommentsPanel } from "../cloud/Comments";

export const AppSidebar = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
}) => {
  const { openSidebar } = useUIAppState();

  return (
    <DefaultSidebar>
      <DefaultSidebar.TabTriggers>
        <Sidebar.TabTrigger
          tab={COMMENTS_TAB}
          title="Comments"
          style={{ opacity: openSidebar?.tab === COMMENTS_TAB ? 1 : 0.4 }}
        >
          {messageCircleIcon}
        </Sidebar.TabTrigger>
      </DefaultSidebar.TabTriggers>
      <Sidebar.Tab tab={COMMENTS_TAB}>
        {excalidrawAPI && <CommentsPanel excalidrawAPI={excalidrawAPI} />}
      </Sidebar.Tab>
    </DefaultSidebar>
  );
};
