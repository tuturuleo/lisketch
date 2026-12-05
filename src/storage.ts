import { get, set } from "idb-keyval";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles, ExcalidrawImperativeAPI, LibraryItems } from "@excalidraw/excalidraw/types";

// Доска хранится только в браузере (IndexedDB): отдельно «своя» и по каждой комнате.

type Saved = {
  elements: readonly OrderedExcalidrawElement[];
  files: BinaryFiles;
  bg?: string;
};

export const SOLO = "solo";
export const roomKey = (roomId: string) => `room:${roomId}`;

export const loadScene = (key: string) => get<Saved>(`scene:${key}`);

export function saveScene(key: string, api: ExcalidrawImperativeAPI) {
  return set(`scene:${key}`, {
    elements: api.getSceneElementsIncludingDeleted(),
    files: api.getFiles(),
    bg: api.getAppState().viewBackgroundColor,
  } satisfies Saved);
}

export const libraryAdapter = {
  load: async () => ({ libraryItems: (await get<LibraryItems>("library")) ?? [] }),
  save: async ({ libraryItems }: { libraryItems: LibraryItems }) => set("library", libraryItems),
};
