import {
  decryptData,
  encryptData,
} from "@excalidraw/excalidraw/data/encryption";
import { orderByFractionalIndex } from "@excalidraw/element";

import type { OrderedExcalidrawElement } from "@excalidraw/element/types";

type Block = { iv: string; ciphertext: string };
export type SceneBlocks = Block & { parts?: Record<string, Block> };

const bytes = (value: string) =>
  Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

const base64 = (data: Uint8Array) => {
  let value = "";
  for (let i = 0; i < data.length; i += 0x8000) {
    value += String.fromCharCode(...data.subarray(i, i + 0x8000));
  }
  return btoa(value);
};

export const encodeParts = async (
  elements: readonly OrderedExcalidrawElement[],
  key: string,
) =>
  Object.fromEntries(
    await Promise.all(
      elements.map(async (element) => {
        const { encryptedBuffer, iv } = await encryptData(
          key,
          new TextEncoder().encode(JSON.stringify(element)),
        );
        return [
          element.id,
          {
            iv: base64(iv),
            ciphertext: base64(new Uint8Array(encryptedBuffer)),
          },
        ] as const;
      }),
    ),
  );

export const decodeScene = async (
  data: SceneBlocks,
  key: string,
): Promise<OrderedExcalidrawElement[]> => {
  const decode = async (block: Block) =>
    JSON.parse(
      new TextDecoder().decode(
        await decryptData(bytes(block.iv), bytes(block.ciphertext), key),
      ),
    );
  const base: OrderedExcalidrawElement[] = await decode(data);
  if (!data.parts || !Object.keys(data.parts).length) {
    return base;
  }
  const byId = new Map(base.map((el) => [el.id, el]));
  await Promise.all(
    Object.entries(data.parts).map(async ([id, block]) => {
      const element: OrderedExcalidrawElement = await decode(block);
      if (element.id !== id) {
        throw new Error("Invalid encrypted element");
      }
      byId.set(id, element);
    }),
  );
  // Keep tombstones until after overlaying the snapshot, or deleted elements reappear.
  return orderByFractionalIndex([...byId.values()]);
};
