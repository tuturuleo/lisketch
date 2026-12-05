import {
  CaptureUpdateAction,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from "@excalidraw/excalidraw/types";
import type { Msg, Transport } from "./transport/types";

type PointerPayload = Parameters<NonNullable<import("@excalidraw/excalidraw/types").ExcalidrawProps["onPointerUpdate"]>>[0];

/**
 * Синхронизация доски поверх любого транспорта.
 * Каждый элемент Excalidraw несёт version — шлём только изменившиеся,
 * а пришедшие сливаем штатным reconcileElements (побеждает более новая версия).
 */
export class Collab {
  private known = new Map<string, number>();
  private sentFiles = new Set<string>();
  private collaborators = new Map<SocketId, Collaborator>();
  private sceneTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPtr = 0;

  constructor(
    private api: ExcalidrawImperativeAPI,
    private transport: Transport,
    private name: string,
    private onPeers: (n: number) => void,
  ) {
    // всё, что уже на доске, считаем «известным» — разошлём целиком при подключении
    for (const el of api.getSceneElementsIncludingDeleted()) this.known.set(el.id, el.version);
    for (const id of Object.keys(api.getFiles())) this.sentFiles.add(id);

    transport.onMessage((m, from) => this.receive(m, from));
    transport.onPeerJoin((id) => {
      transport.send({ t: "hello", n: this.name }, id);
      transport.send({ t: "scene", els: this.api.getSceneElementsIncludingDeleted() as unknown as Msg[] }, id);
      for (const f of Object.values(this.api.getFiles())) transport.send({ t: "file", f }, id);
      this.setCollaborator(id as SocketId, { username: "…" });
      this.onPeers(transport.peers().length);
    });
    transport.onPeerLeave((id) => {
      this.collaborators.delete(id as SocketId);
      this.pushCollaborators();
      this.onPeers(transport.peers().length);
    });
  }

  /** вызывать из onChange Excalidraw */
  onLocalChange() {
    if (this.sceneTimer) return;
    this.sceneTimer = setTimeout(() => {
      this.sceneTimer = null;
      this.flush();
    }, 40);
  }

  private flush() {
    const changed = this.api
      .getSceneElementsIncludingDeleted()
      .filter((el) => this.known.get(el.id) !== el.version);
    if (changed.length) {
      for (const el of changed) this.known.set(el.id, el.version);
      this.transport.send({ t: "scene", els: changed as unknown as Msg[] });
    }
    const files = this.api.getFiles();
    for (const id of Object.keys(files)) {
      if (this.sentFiles.has(id)) continue;
      this.sentFiles.add(id);
      this.transport.send({ t: "file", f: files[id] });
    }
  }

  onPointer(p: PointerPayload, appState: AppState) {
    if (p.pointersMap.size > 1) return;
    const now = performance.now();
    if (now - this.lastPtr < 30) return;
    this.lastPtr = now;
    this.transport.send({
      t: "ptr",
      p: p.pointer,
      b: p.button,
      sel: appState.selectedElementIds,
    });
  }

  private receive(m: Msg, from: string) {
    const id = from as SocketId;
    switch (m.t) {
      case "hello":
        this.setCollaborator(id, { username: String(m.n || "Гость") });
        break;
      case "scene": {
        const remote = restoreElements(m.els as never, null) as RemoteExcalidrawElement[];
        const merged = reconcileElements(
          this.api.getSceneElementsIncludingDeleted() as OrderedExcalidrawElement[],
          remote,
          this.api.getAppState(),
        );
        for (const el of merged) this.known.set(el.id, el.version);
        this.api.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
        break;
      }
      case "file": {
        const f = m.f as BinaryFileData;
        this.sentFiles.add(f.id);
        this.api.addFiles([f]);
        break;
      }
      case "ptr":
        this.setCollaborator(id, {
          pointer: m.p as Collaborator["pointer"],
          button: m.b as Collaborator["button"],
          selectedElementIds: m.sel as Collaborator["selectedElementIds"],
        });
        break;
    }
  }

  private setCollaborator(id: SocketId, patch: Partial<Collaborator>) {
    const prev = this.collaborators.get(id) ?? {};
    this.collaborators.set(id, { ...prev, ...patch, socketId: id, id });
    this.pushCollaborators();
  }

  private pushCollaborators() {
    this.api.updateScene({ collaborators: new Map(this.collaborators) });
  }

  dispose() {
    if (this.sceneTimer) clearTimeout(this.sceneTimer);
    this.transport.leave();
    this.collaborators.clear();
    this.pushCollaborators();
  }
}
