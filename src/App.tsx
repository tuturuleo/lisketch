import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Excalidraw,
  LiveCollaborationTrigger,
  MainMenu,
  WelcomeScreen,
  useHandleLibrary,
} from "@excalidraw/excalidraw";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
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
import { SOLO, libraryAdapter, loadScene, roomKey, saveScene } from "./storage";
import { ManualTransport } from "./transport/manual";
import { joinTrysteroRoom } from "./transport/trystero";
import type { Transport, TransportStatus } from "./transport/types";
import { statusColor, statusText } from "./ui";

const LS_THEME = "lisketch:theme";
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

  const collab = useRef<Collab | null>(null);
  // куда сохраняется доска: своя, комнаты или null (ученик по ручному приглашению ещё не подключился)
  const storageKey = useRef<string | null>(
    startHash?.kind === "room" ? roomKey(startHash.roomId) : startHash?.kind === "offer" ? null : SOLO,
  );
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter });

  const initialData = useMemo(
    () => async () => {
      const saved = storageKey.current ? await loadScene(storageKey.current) : undefined;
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

  const attach = useCallback(
    (transport: Transport, name: string, view: SessionView) => {
      if (!api) return;
      collab.current?.dispose();
      collab.current = new Collab(api, transport, name, setPeers);
      transport.onStatus(setStatus);
      setSession(view);
    },
    [api],
  );

  const startRoom = useCallback(
    async (roomId: string, cfg: NetConfig, name: string, password: string) => {
      if (!api) return;
      saveName(name);
      storageKey.current = roomKey(roomId);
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

  const goSolo = useCallback(async () => {
    history.replaceState(null, "", baseUrl());
    storageKey.current = SOLO;
    const saved = await loadScene(SOLO);
    api?.updateScene({ elements: saved?.elements ?? [] });
    if (saved?.files) api?.addFiles(Object.values(saved.files));
  }, [api]);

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
    const roomId = randomId();
    const roomCfg: NetConfig = { ...cfg, sig: mode, ...(password ? { pw: true } : {}) };
    history.replaceState(null, "", roomHash(roomId, roomCfg));
    await saveScene(roomKey(roomId), api);
    await startRoom(roomId, roomCfg, name, password);
  };

  const onStop = async () => {
    collab.current?.dispose();
    collab.current = null;
    if (api && storageKey.current !== SOLO) await saveScene(SOLO, api);
    storageKey.current = SOLO;
    history.replaceState(null, "", baseUrl());
    setSession(null);
    setPeers(0);
    setStatus(null);
    setShareOpen(false);
    setJoined(false);
  };

  const onChange = (_: unknown, appState: AppState) => {
    collab.current?.onLocalChange();
    if (appState.theme !== theme) {
      setTheme(appState.theme);
      localStorage.setItem(LS_THEME, appState.theme);
    }
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      if (api && storageKey.current) void saveScene(storageKey.current, api);
    }, 400);
  };

  return (
    <div className={`lk-app ${theme === "dark" ? "lk-dark" : ""}`}>
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={initialData}
        langCode="ru-RU"
        isCollaborating={!!session}
        onChange={onChange}
        onPointerUpdate={(p) => api && collab.current?.onPointer(p, api.getAppState())}
        renderTopRightUI={(isMobile) => (
          <div className="lk-top">
            {session && (
              <button className="lk-pill" onClick={() => setShareOpen(true)} title={statusText(peers, status)}>
                <span className={`lk-dot ${statusColor(peers, status)}`} />
                {!isMobile && statusText(peers, status)}
              </button>
            )}
            <LiveCollaborationTrigger isCollaborating={!!session} onSelect={() => setShareOpen(true)} />
          </div>
        )}
      >
        <MainMenu>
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
              <WelcomeScreen.Center.MenuItemLoadScene />
              <WelcomeScreen.Center.MenuItemHelp />
              <WelcomeScreen.Center.MenuItemLiveCollaborationTrigger onSelect={() => setShareOpen(true)} />
            </WelcomeScreen.Center.Menu>
          </WelcomeScreen.Center>
        </WelcomeScreen>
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
            if (!joined) void goSolo();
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
            void onStop().then(goSolo);
          }}
        />
      )}
    </div>
  );
}
