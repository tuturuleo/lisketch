import {
  CaptureUpdateAction,
  UserIdleState,
  getVisibleSceneBounds,
  hashElementsVersion,
  zoomToFitBounds,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  Collaborator,
  ExcalidrawImperativeAPI,
  OnUserFollowedPayload,
  SocketId,
} from "@excalidraw/excalidraw/types";
import type { Msg, Transport } from "./transport/types";

type PointerPayload = Parameters<NonNullable<import("@excalidraw/excalidraw/types").ExcalidrawProps["onPointerUpdate"]>>[0];

/** Доска урока, пока на холсте открыта другая доска */
export type BackgroundScene = {
  elements: readonly OrderedExcalidrawElement[];
  files: BinaryFiles;
};

/**
 * Синхронизация доски поверх любого транспорта.
 * Каждый элемент Excalidraw несёт version — шлём только изменившиеся,
 * а пришедшие сливаем штатным reconcileElements (побеждает более новая версия).
 *
 * Преподаватель может уйти на другую свою доску (detach): связь при этом не рвётся,
 * правки учеников копятся в фоновой копии доски урока и попадают на холст при возвращении (attach).
 */
export class Collab {
  private known = new Map<string, number>();
  private sentFiles = new Set<string>();
  private collaborators = new Map<SocketId, Collaborator>();
  private sceneTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPtr = 0;
  private bg: BackgroundScene | null = null;
  private syncTimer: ReturnType<typeof setInterval>;
  private lastRepair = new Map<string, number>();
  /** кто сейчас следует за моим экраном */
  private followers = new Set<SocketId>();
  private viewTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubFollow: () => void;

  constructor(
    private api: ExcalidrawImperativeAPI,
    private transport: Transport,
    private name: string,
    private onPeers: (n: number) => void,
    /** правки пришли, пока доска урока в фоне — их надо сохранить */
    private onBackgroundChange: (scene: BackgroundScene) => void,
  ) {
    // всё, что уже на доске, считаем «известным» — разошлём целиком при подключении
    for (const el of api.getSceneElementsIncludingDeleted()) this.known.set(el.id, el.version);
    for (const id of Object.keys(api.getFiles())) this.sentFiles.add(id);

    transport.onMessage((m, from) => this.receive(m, from));
    transport.onPeerJoin((id) => {
      transport.send({ t: "hello", n: this.name, away: !!this.bg }, id);
      transport.send({ t: "scene", els: this.elements() as unknown as Msg[] }, id);
      for (const f of Object.values(this.files())) transport.send({ t: "file", f }, id);
      this.setCollaborator(id as SocketId, { username: "…" });
      this.onPeers(transport.peers().length);
    });
    // проп onUserFollow в Excalidraw 0.18 не вызывается — только подписка через API
    this.unsubFollow = api.onUserFollow((p) => this.onUserFollow(p));

    // Сверка состояний: если какое-то сообщение потерялось по дороге, доски сами сойдутся
    this.syncTimer = setInterval(() => this.sendChecksum(), 4000);
    transport.onPeerLeave((id) => {
      this.collaborators.delete(id as SocketId);
      this.setFollower(id as SocketId, false);
      if (this.api.getAppState().userToFollow?.socketId === id) this.api.updateScene({ appState: { userToFollow: null } });
      this.pushCollaborators();
      this.onPeers(transport.peers().length);
    });
  }

  /** эта версия элемента пришла от собеседника (или уже была отправлена) */
  isKnownVersion(id: string, version: number) {
    return this.known.get(id) === version;
  }

  get detached() {
    return !!this.bg;
  }

  private elements() {
    return this.bg ? this.bg.elements : this.api.getSceneElementsIncludingDeleted();
  }
  private files() {
    return this.bg ? this.bg.files : this.api.getFiles();
  }

  /** уйти с доски урока на другую: холст дальше не трогаем, урок живёт в фоне */
  detach(): BackgroundScene {
    if (this.sceneTimer) clearTimeout(this.sceneTimer);
    this.sceneTimer = null;
    this.flush();
    this.bg = { elements: this.api.getSceneElementsIncludingDeleted(), files: { ...this.api.getFiles() } };
    this.api.updateScene({ collaborators: new Map() });
    this.transport.send({ t: "away", v: true });
    return this.bg;
  }

  /** вернуться на доску урока: накопленное за время отсутствия — на холст */
  attach() {
    if (!this.bg) return;
    const { elements, files } = this.bg;
    this.bg = null;
    this.api.addFiles(Object.values(files));
    this.api.updateScene({
      elements,
      collaborators: new Map(this.collaborators),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    this.transport.send({ t: "away", v: false });
    this.sendView();
  }

  // ---------- следование за экраном ----------

  /** пользователь нажал «Следовать» / «Перестать следовать» на аватаре собеседника */
  private onUserFollow({ userToFollow, action }: OnUserFollowedPayload) {
    this.transport.send({ t: "follow", v: action === "FOLLOW" }, userToFollow.socketId);
  }

  /** мой экран сдвинулся — сообщаем тем, кто за мной следует */
  onScroll() {
    if (!this.followers.size || this.bg || this.viewTimer) return;
    this.viewTimer = setTimeout(() => {
      this.viewTimer = null;
      this.sendView();
    }, 50);
  }

  private sendView() {
    if (this.bg) return;
    const b = getVisibleSceneBounds(this.api.getAppState());
    for (const id of this.followers) this.transport.send({ t: "view", b }, id);
  }

  private setFollower(id: SocketId, on: boolean) {
    const had = this.followers.has(id);
    if (on === had) return;
    if (on) this.followers.add(id);
    else this.followers.delete(id);
    this.api.updateScene({ appState: { followedBy: new Set(this.followers) } });
  }

  /** вызывать из onChange Excalidraw */
  onLocalChange() {
    if (this.sceneTimer || this.bg) return;
    this.sceneTimer = setTimeout(() => {
      this.sceneTimer = null;
      this.flush();
    }, 40);
  }

  private flush() {
    if (this.bg) return;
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
    if (this.bg || p.pointersMap.size > 1) return;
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

  private sendChecksum() {
    if (!this.transport.peers().length) return;
    this.transport.send({ t: "sum", h: hashElementsVersion(this.elements()), f: Object.keys(this.files()) });
  }

  private receive(m: Msg, from: string) {
    const id = from as SocketId;
    switch (m.t) {
      case "sum": {
        const files = this.files();
        const missing = (m.f as string[]).filter((fid) => !files[fid]);
        if (missing.length) this.transport.send({ t: "need", ids: missing }, from);
        if (m.h === hashElementsVersion(this.elements())) break;
        // расхождение: отдаём свою доску целиком, собеседник сольёт её штатным reconcile
        const now = Date.now();
        if (now - (this.lastRepair.get(from) ?? 0) < 3000) break;
        this.lastRepair.set(from, now);
        console.info("[lisketch] доски разошлись — досылаю полную сцену");
        this.transport.send({ t: "scene", els: this.elements() as unknown as Msg[] }, from);
        break;
      }
      case "follow":
        this.setFollower(id, !!m.v);
        if (m.v) this.sendView();
        break;
      case "view": {
        // показываем ровно ту область, которую видит тот, за кем следуем
        const appState = this.api.getAppState();
        if (this.bg || appState.userToFollow?.socketId !== id) break;
        this.api.updateScene({
          appState: zoomToFitBounds({
            appState,
            bounds: m.b as [number, number, number, number],
            fitToViewport: true,
            viewportZoomFactor: 1,
          }).appState,
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        break;
      }
      case "need": {
        const files = this.files();
        for (const fid of m.ids as string[]) if (files[fid]) this.transport.send({ t: "file", f: files[fid] }, from);
        break;
      }
      case "hello":
        this.setCollaborator(id, {
          username: String(m.n || "Гость"),
          userState: m.away ? UserIdleState.AWAY : UserIdleState.ACTIVE,
        });
        break;
      case "away":
        // собеседник ушёл на другую доску — показываем его «отошедшим» и прячем курсор
        this.setCollaborator(id, {
          userState: m.v ? UserIdleState.AWAY : UserIdleState.ACTIVE,
          ...(m.v ? { pointer: undefined, selectedElementIds: {} } : {}),
        });
        break;
      case "scene": {
        const remote = restoreElements(m.els as never, null) as RemoteExcalidrawElement[];
        const merged = reconcileElements(
          this.elements() as OrderedExcalidrawElement[],
          remote,
          this.api.getAppState(),
        );
        for (const el of merged) this.known.set(el.id, el.version);
        if (this.bg) {
          this.bg = { ...this.bg, elements: merged };
          this.onBackgroundChange(this.bg);
        } else {
          this.api.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
        }
        break;
      }
      case "file": {
        const f = m.f as BinaryFileData;
        this.sentFiles.add(f.id);
        if (this.bg) {
          this.bg = { ...this.bg, files: { ...this.bg.files, [f.id]: f } };
          this.onBackgroundChange(this.bg);
        } else {
          this.api.addFiles([f]);
        }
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
    // чужие курсоры показываем только на доске урока
    if (this.bg) return;
    this.api.updateScene({ collaborators: new Map(this.collaborators) });
  }

  dispose(): BackgroundScene | null {
    if (this.sceneTimer) clearTimeout(this.sceneTimer);
    clearInterval(this.syncTimer);
    this.unsubFollow();
    if (this.viewTimer) clearTimeout(this.viewTimer);
    this.followers.clear();
    this.transport.leave();
    this.collaborators.clear();
    const bg = this.bg;
    if (!bg) this.pushCollaborators();
    return bg;
  }
}
