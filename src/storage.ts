import { del, get, set } from "idb-keyval";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles, ExcalidrawImperativeAPI, LibraryItems } from "@excalidraw/excalidraw/types";
import { randomId } from "./config";

// Всё хранится только в браузере (IndexedDB).
// scene:<boardId>   — свои доски преподавателя
// scene:room:<id>   — копия чужой доски, к которой подключился ученик
// boards            — список своих досок

export type Saved = {
  elements: readonly OrderedExcalidrawElement[];
  files: BinaryFiles;
  bg?: string;
};

export type BoardMeta = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** постоянный id комнаты: ссылка на доску не меняется от урока к уроку */
  roomId?: string;
};

export const roomKey = (roomId: string) => `room:${roomId}`;
export const isRoomCopy = (key: string) => key.startsWith("room:") || key === "guest";

export const loadScene = (key: string) => get<Saved>(`scene:${key}`);
export const writeScene = (key: string, scene: Saved) => set(`scene:${key}`, scene);

export function saveScene(key: string, api: ExcalidrawImperativeAPI) {
  return writeScene(key, {
    elements: api.getSceneElementsIncludingDeleted(),
    files: api.getFiles(),
    bg: api.getAppState().viewBackgroundColor,
  });
}

// ---------- список досок ----------

const LS_CURRENT = "lisketch:board";
export const getCurrentBoardId = () => localStorage.getItem(LS_CURRENT);
export const setCurrentBoardId = (id: string) => localStorage.setItem(LS_CURRENT, id);

export async function listBoards(): Promise<BoardMeta[]> {
  const list = await get<BoardMeta[]>("boards");
  if (list?.length) return list;
  // первый запуск или версия с одной доской: её содержимое лежит в scene:solo
  const now = Date.now();
  const first: BoardMeta = { id: "solo", name: "Моя доска", createdAt: now, updatedAt: now };
  await set("boards", [first]);
  return [first];
}

const saveBoards = (list: BoardMeta[]) => set("boards", list);

export async function updateBoard(id: string, patch: Partial<BoardMeta>) {
  const list = await listBoards();
  const next = list.map((b) => (b.id === id ? { ...b, ...patch } : b));
  await saveBoards(next);
  return next;
}

export async function createBoard(name: string, scene?: Saved) {
  const now = Date.now();
  const board: BoardMeta = { id: `b-${randomId(6)}`, name, createdAt: now, updatedAt: now };
  if (scene) await writeScene(board.id, scene);
  const list = [board, ...(await listBoards())];
  await saveBoards(list);
  return { board, list };
}

export async function duplicateBoard(id: string) {
  const list = await listBoards();
  const src = list.find((b) => b.id === id);
  const scene = await loadScene(id);
  return createBoard(`${src?.name ?? "Доска"} (копия)`, scene && { ...scene, elements: scene.elements.filter((e) => !e.isDeleted) });
}

export async function deleteBoard(id: string) {
  await del(`scene:${id}`);
  let list = (await listBoards()).filter((b) => b.id !== id);
  if (!list.length) list = [{ id: `b-${randomId(6)}`, name: "Моя доска", createdAt: Date.now(), updatedAt: Date.now() }];
  await saveBoards(list);
  return list;
}

export const libraryAdapter = {
  load: async () => ({ libraryItems: (await get<LibraryItems>("library")) ?? [] }),
  save: async ({ libraryItems }: { libraryItems: LibraryItems }) => set("library", libraryItems),
};
