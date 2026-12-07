import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  DefaultSidebar,
  Excalidraw,
  LiveCollaborationTrigger,
  MainMenu,
  Sidebar,
  WelcomeScreen,
  useHandleLibrary,
} from "@excalidraw/excalidraw";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { BoardsPanel } from "./BoardsPanel";
import { EraserGuard } from "./eraserGuard";
import { Collab } from "./collab";
import {
  baseUrl,
  loadMode,
  loadName,
  loadNetConfig,
  parseHash,
  randomId,
  roomHash,
  saveMode,
  saveName,
  saveNetConfig,
  type ConnMode,
  type HashInfo,
  type NetConfig,
} from "./config";
import { JoinDialog } from "./JoinDialog";
import { ShareDialog, type SessionView } from "./ShareDialog";
import {
  createBoard,
  deleteBoard,
  duplicateBoard,
  getCurrentBoardId,
  isRoomCopy,
  libraryAdapter,
  listBoards,
  loadScene,
  roomKey,
  saveScene,
  setCurrentBoardId,
  writeScene,
  updateBoard,
  type BoardMeta,
  type Saved,
} from "./storage";
import { ManualTransport } from "./transport/manual";
import { joinTrysteroRoom } from "./transport/trystero";
import type { Transport, TransportStatus } from "./transport/types";
import { statusColor, statusText } from "./ui";

const LS_THEME = "lisketch:theme";


const boardsIcon = (
  <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="7" width="14" height="13" rx="2" />
    <path d="M7 4h12a2 2 0 0 1 2 2v10" />
  </svg>
);
const startHash = parseHash();

export default function App() {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [session, setSession] = useState<SessionView | null>(null);
  const [peers, setPeers] = useState(0);
  const [status, setStatus] = useState<TransportStatus | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [join, setJoin] = useState<HashInfo>(null);
  const [joined, setJoined] = useState(false);
  const [theme, setTheme] = useState(() => localStorage.getItem(LS_THEME) || "light");
  const [boards, setBoards] = useState<BoardMeta[]>([]);
  const [boardId, setBoardId] = useState<string | null>(null);
  // доска, на которой идёт урок; преподаватель может временно уйти с неё на другие свои доски
  const [lessonKey, setLessonKey] = useState<string | null>(null);
  const eraserGuard = useMemo(
    () => api && new EraserGuard(api, (id, v) => !!collab.current?.isKnownVersion(id, v)),
    [api],
  );
  const [away, setAway] = useState(false);

  const collab = useRef<Collab | null>(null);
  // куда сохраняется сцена: id своей доски, room:<id> (копия ученика) или null (ещё не подключились)
  const storageKey = useRef<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastTouch = useRef(0);
  const lessonKeyRef = useRef<string | null>(null);
  // initialData грузится асинхронно; сессию начинаем только после того, как понятно, какая доска открыта
  const sceneReady = useRef<{ promise: Promise<void>; resolve: () => void }>(null);
  if (!sceneReady.current) {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    sceneReady.current = { promise, resolve };
  }
  const lessonBg = useRef<string | undefined>(undefined);
  const bgSaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter });

  const initialData = useMemo(
    () => async () => {
      const list = await listBoards();
      setBoards(list);
      let key: string | null;
      if (startHash?.kind === "room") {
        // своя доска, открытая по своей же ссылке, — работаем с ней, а не с копией
        const own = list.find((b) => b.roomId === startHash.roomId);
        key = own ? own.id : roomKey(startHash.roomId);
        if (own) setBoardId(own.id);
      } else if (startHash?.kind === "offer") {
        key = null;
      } else {
        const cur = list.find((b) => b.id === getCurrentBoardId()) ?? list[0];
        key = cur.id;
        setBoardId(cur.id);
      }
      storageKey.current = key;
      const saved = key ? await loadScene(key) : undefined;
      // дать Excalidraw применить сцену, потом разрешить старт сессии
      setTimeout(() => sceneReady.current?.resolve(), 0);
      return {
        elements: saved?.elements ?? [],
        files: saved?.files,
        appState: { theme: theme as AppState["theme"], ...(saved?.bg ? { viewBackgroundColor: saved.bg } : {}) },
        scrollToContent: true,
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /** немедленно сохранить то, что сейчас на холсте */
  const flushSave = useCallback(async () => {
    clearTimeout(saveTimer.current);
    if (api && storageKey.current) await saveScene(storageKey.current, api);
  }, [api]);

  /** показать на холсте другую сцену (без записи в историю отмены) */
  const showScene = useCallback(
    (saved: Saved | undefined) => {
      if (!api) return;
      if (saved?.files) api.addFiles(Object.values(saved.files));
      api.updateScene({
        elements: saved?.elements ?? [],
        appState: { viewBackgroundColor: saved?.bg ?? "#ffffff" },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      api.history.clear();
      if (saved?.elements.some((e) => !e.isDeleted)) api.scrollToContent(undefined, { fitToContent: false });
    },
    [api],
  );

  const attach = useCallback(
    (transport: Transport, name: string, view: SessionView) => {
      if (!api) return;
      collab.current?.dispose();
      const key = storageKey.current;
      lessonKeyRef.current = key;
      setLessonKey(key);
      setAway(false);
      collab.current = new Collab(api, transport, name, setPeers, (scene) => {
        // правки учеников, пока преподаватель на другой доске, — сразу в хранилище доски урока
        clearTimeout(bgSaveTimer.current);
        bgSaveTimer.current = setTimeout(() => {
          if (key) void writeScene(key, { ...scene, bg: lessonBg.current });
        }, 400);
      });
      transport.onStatus(setStatus);
      setSession(view);
    },
    [api],
  );

  const startRoom = useCallback(
    async (roomId: string, cfg: NetConfig, name: string, password: string) => {
      if (!api) return;
      saveName(name);
      await sceneReady.current?.promise;
      const transport = await joinTrysteroRoom(roomId, cfg, password);
      attach(transport, name, {
        kind: "room",
        link: baseUrl() + roomHash(roomId, cfg),
        cfg,
        hasPassword: !!password,
      });
    },
    [api, attach],
  );

  const endSession = () => {
    const bg = collab.current?.dispose();
    clearTimeout(bgSaveTimer.current);
    if (bg && lessonKeyRef.current) void writeScene(lessonKeyRef.current, { ...bg, bg: lessonBg.current });
    collab.current = null;
    lessonKeyRef.current = null;
    setLessonKey(null);
    setAway(false);
    history.replaceState(null, "", baseUrl());
    setSession(null);
    setPeers(0);
    setStatus(null);
    setShareOpen(false);
    setJoined(false);
  };

  const openBoard = useCallback(
    async (id: string) => {
      if (!api) return;
      await flushSave();
      const c = collab.current;
      if (c && id === lessonKeyRef.current) {
        // назад на урок: всё, что ученики сделали за это время, уже в фоновой копии
        storageKey.current = id;
        if (!isRoomCopy(id)) {
          setBoardId(id);
          setCurrentBoardId(id);
        }
        c.attach();
        api.updateScene({ appState: { viewBackgroundColor: lessonBg.current ?? "#ffffff" }, captureUpdate: CaptureUpdateAction.NEVER });
        api.history.clear();
        setAway(false);
        return;
      }
      if (c && !c.detached) {
        lessonBg.current = api.getAppState().viewBackgroundColor;
        c.detach();
        setAway(true);
      }
      // пока новая доска не на холсте, ничего не сохраняем — иначе в неё попадёт содержимое старой
      storageKey.current = null;
      const saved = await loadScene(id);
      showScene(saved);
      storageKey.current = id;
      setBoardId(id);
      setCurrentBoardId(id);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, flushSave, showScene],
  );

  /** ученик закончил урок: его копию превращаем в собственную доску, ничего не затирая */
  const keepGuestCopy = useCallback(async () => {
    if (!api || !storageKey.current || !isRoomCopy(storageKey.current)) return false;
    const els = api.getSceneElementsIncludingDeleted().filter((e) => !e.isDeleted);
    if (!els.length) return false;
    const date = new Date().toLocaleDateString("ru", { day: "numeric", month: "long" });
    const { board, list } = await createBoard(`Урок ${date}`, {
      elements: els,
      files: api.getFiles(),
      bg: api.getAppState().viewBackgroundColor,
    });
    setBoards(list);
    storageKey.current = board.id;
    setBoardId(board.id);
    setCurrentBoardId(board.id);
    return true;
  }, [api]);

  const leaveToOwnBoard = useCallback(async () => {
    history.replaceState(null, "", baseUrl());
    const list = await listBoards();
    const cur = list.find((b) => b.id === getCurrentBoardId()) ?? list[0];
    await openBoard(cur.id);
  }, [openBoard]);

  // для отладки в dev-режиме: window.__lk.api / window.__lk.collab
  useEffect(() => {
    if (import.meta.env.DEV) (window as unknown as { __lk: unknown }).__lk = { api, collab };
  }, [api]);

  // отложенные сохранения не должны пережить редактор (иначе запишут пустую сцену)
  useEffect(
    () => () => {
      clearTimeout(saveTimer.current);
      clearTimeout(bgSaveTimer.current);
    },
    [],
  );

  // открыли ссылку-приглашение
  useEffect(() => {
    if (!api || !startHash) return;
    if (startHash.kind === "room" && loadName() && !startHash.cfg.pw) {
      void startRoom(startHash.roomId, startHash.cfg, loadName(), "");
      setJoined(true);
    }
    setJoin(startHash);
  }, [api, startRoom]);

  // вставили другую ссылку-приглашение в адресную строку этой же вкладки
  useEffect(() => {
    // replaceState событие не вызывает, так что сюда попадаем только от действий пользователя
    const onHash = () => parseHash() && location.reload();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // как только кто-то подключился — убираем окно ожидания
  useEffect(() => {
    if (peers > 0) setJoin(null);
  }, [peers]);

  const onStart = async (mode: ConnMode, cfg: NetConfig, name: string, password: string) => {
    if (!api) return;
    saveName(name);
    saveMode(mode);
    saveNetConfig(cfg);
    if (mode === "manual") {
      const transport = new ManualTransport(cfg.ice);
      attach(transport, name, { kind: "manual", role: "host", transport, cfg });
      return;
    }
    // у каждой своей доски постоянный id комнаты — ссылка для ученика не меняется между уроками
    let roomId = boards.find((b) => b.id === boardId)?.roomId;
    if (!roomId) {
      roomId = randomId();
      if (boardId) setBoards(await updateBoard(boardId, { roomId }));
    }
    const roomCfg: NetConfig = { ...cfg, sig: mode, ...(password ? { pw: true } : {}) };
    history.replaceState(null, "", roomHash(roomId, roomCfg));
    await startRoom(roomId, roomCfg, name, password);
  };

  const onStop = async () => {
    await flushSave();
    endSession();
    if (!storageKey.current || isRoomCopy(storageKey.current)) {
      if (!(await keepGuestCopy())) await leaveToOwnBoard();
    }
  };

  const onChange = (elements: readonly OrderedExcalidrawElement[], appState: AppState) => {
    eraserGuard?.check(elements, appState);
    collab.current?.onLocalChange();
    if (appState.theme !== theme) {
      setTheme(appState.theme);
      localStorage.setItem(LS_THEME, appState.theme);
    }
    clearTimeout(saveTimer.current);
    const key = storageKey.current;
    saveTimer.current = setTimeout(() => {
      if (!api || !key || key !== storageKey.current) return;
      void saveScene(key, api);
      // «изменена …» в списке досок — не чаще раза в 10 секунд
      if (!isRoomCopy(key) && Date.now() - lastTouch.current > 10_000) {
        lastTouch.current = Date.now();
        void updateBoard(key, { updatedAt: Date.now() }).then(setBoards);
      }
    }, 400);
  };

  const boardsPanel = (
    <BoardsPanel
      boards={boards}
      currentId={storageKey.current && !isRoomCopy(storageKey.current) ? boardId : null}
      lessonBoardId={lessonKey}
      onOpen={openBoard}
      onCreate={async () => {
        await flushSave();
        const { board, list } = await createBoard(`Доска ${boards.length + 1}`);
        setBoards(list);
        await openBoard(board.id);
      }}
      onRename={async (id, name) => setBoards(await updateBoard(id, { name }))}
      onDuplicate={async (id) => {
        if (id === boardId) await flushSave();
        setBoards((await duplicateBoard(id)).list);
      }}
      onDelete={async (id) => {
        const list = await deleteBoard(id);
        setBoards(list);
        if (id === boardId) await openBoard(list[0].id);
      }}
    />
  );
  const lessonName =
    boards.find((b) => b.id === lessonKey)?.name ?? (lessonKey && isRoomCopy(lessonKey) ? "доска урока" : "");
  const currentName = boards.find((b) => b.id === boardId && storageKey.current === b.id)?.name;
  const openBoardsTab = () => api?.toggleSidebar({ name: "default", tab: "boards", force: true });

  return (
    <div className={`lk-app ${theme === "dark" ? "lk-dark" : ""}`}>
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={initialData}
        langCode="ru-RU"
        isCollaborating={!!session}
        onChange={onChange}
        onPointerUpdate={(p) => api && collab.current?.onPointer(p, api.getAppState())}
        onScrollChange={() => collab.current?.onScroll()}
        renderTopRightUI={(isMobile) => (
          <div className="lk-top">
            {away && lessonKey && (
              <button className="lk-pill lk-return" onClick={() => void openBoard(lessonKey)} title={`Урок идёт на доске «${lessonName}»`}>
                <span className={`lk-dot ${statusColor(peers, status)}`} />
                {isMobile ? "К уроку" : `Вернуться к уроку · ${lessonName}`}
              </button>
            )}
            {currentName && (
              <button className="lk-pill" onClick={openBoardsTab} title="Мои доски">
                {boardsIcon}
                {!isMobile && <span className="lk-pill-text">{currentName}</span>}
              </button>
            )}
            {session && !away && (
              <button className="lk-pill" onClick={() => setShareOpen(true)} title={statusText(peers, status)}>
                <span className={`lk-dot ${statusColor(peers, status)}`} />
                {!isMobile && (peers > 0 ? peers : "Ждём…")}
              </button>
            )}
            <LiveCollaborationTrigger isCollaborating={!!session} onSelect={() => setShareOpen(true)} />
          </div>
        )}
      >
        <MainMenu>
          <MainMenu.Item icon={boardsIcon} onSelect={openBoardsTab}>
            Мои доски
          </MainMenu.Item>
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.SaveToActiveFile />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.LiveCollaborationTrigger isCollaborating={!!session} onSelect={() => setShareOpen(true)} />
          <MainMenu.DefaultItems.CommandPalette />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ToggleTheme />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
        <WelcomeScreen>
          <WelcomeScreen.Hints.MenuHint />
          <WelcomeScreen.Hints.ToolbarHint />
          <WelcomeScreen.Hints.HelpHint />
          <WelcomeScreen.Center>
            <WelcomeScreen.Center.Logo>
              <span className="lk-logo">🦊 lisketch</span>
            </WelcomeScreen.Center.Logo>
            <WelcomeScreen.Center.Heading>Все ваши данные сохраняются локально в браузере.</WelcomeScreen.Center.Heading>
            <WelcomeScreen.Center.Menu>
              <WelcomeScreen.Center.MenuItem icon={boardsIcon} onSelect={openBoardsTab}>
                Мои доски
              </WelcomeScreen.Center.MenuItem>
              <WelcomeScreen.Center.MenuItemLoadScene />
              <WelcomeScreen.Center.MenuItemHelp />
              <WelcomeScreen.Center.MenuItemLiveCollaborationTrigger onSelect={() => setShareOpen(true)} />
            </WelcomeScreen.Center.Menu>
          </WelcomeScreen.Center>
        </WelcomeScreen>
        <DefaultSidebar>
          <DefaultSidebar.TabTriggers>
            <Sidebar.TabTrigger tab="boards" title="Мои доски">
              {boardsIcon}
            </Sidebar.TabTrigger>
          </DefaultSidebar.TabTriggers>
          <Sidebar.Tab tab="boards">{boardsPanel}</Sidebar.Tab>
        </DefaultSidebar>
      </Excalidraw>

      {shareOpen && (
        <div className={theme === "dark" ? "lk-dark" : ""}>
          <ShareDialog
            onClose={() => setShareOpen(false)}
            session={session}
            peers={peers}
            status={status}
            initialName={loadName()}
            initialMode={loadMode()}
            initialCfg={loadNetConfig()}
            onStart={onStart}
            onStop={onStop}
          />
        </div>
      )}

      {join?.kind === "room" && (
        <JoinDialog
          kind="room"
          needsPassword={!!join.cfg.pw}
          initialName={loadName()}
          peers={peers}
          status={status}
          joined={joined}
          onJoin={(name, pw) => {
            void startRoom(join.roomId, join.cfg, name, pw);
            setJoined(true);
          }}
          onCancel={() => {
            setJoin(null);
            if (!joined) void leaveToOwnBoard();
          }}
        />
      )}

      {join?.kind === "offer" && (
        <JoinDialog
          kind="offer"
          initialName={loadName()}
          peers={peers}
          status={status}
          joined={joined}
          onAnswer={async (name) => {
            saveName(name);
            const transport = new ManualTransport(join.cfg.ice);
            storageKey.current = "guest";
            attach(transport, name, { kind: "manual", role: "guest", transport, cfg: join.cfg });
            const code = await transport.answerInvite(join.code);
            history.replaceState(null, "", baseUrl());
            return code;
          }}
          onCancel={() => {
            setJoin(null);
            void onStop();
          }}
        />
      )}
    </div>
  );
}
