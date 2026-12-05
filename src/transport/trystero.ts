import type { JsonValue, Room } from "@trystero-p2p/nostr";
import type { NetConfig } from "../config";
import { Emitter, type Msg, type Transport, type TransportStatus } from "./types";

const APP_ID = "lisketch-v1";

const loaders = {
  nostr: () => import("@trystero-p2p/nostr"),
  mqtt: () => import("@trystero-p2p/mqtt"),
  torrent: () => import("@trystero-p2p/torrent"),
};

// Повторный вход в ту же комнату (остановили и снова начали сессию на этой доске)
// должен дождаться, пока Trystero закончит выходить из неё.
const leaving = new Map<string, Promise<void>>();

/**
 * Комната через публичные серверы сигналинга. Через них идут только
 * зашифрованные предложения соединения (SDP); сами данные доски — напрямую
 * между браузерами по WebRTC.
 */
export async function joinTrysteroRoom(
  roomId: string,
  cfg: NetConfig,
  password: string,
): Promise<Transport> {
  const mod = await loaders[cfg.sig]();
  await leaving.get(roomId)?.catch(() => {});
  const room: Room = mod.joinRoom(
    {
      appId: APP_ID,
      // id комнаты из ссылки — общий секрет; пароль (если есть) добавляется к нему.
      // Не зная его, нельзя ни расшифровать SDP, ни подключиться.
      password: password ? `${roomId}|${password}` : roomId,
      identity: "none",
      relayConfig: { urls: cfg.relays, redundancy: cfg.relays.length },
      rtcConfig: { iceServers: cfg.ice },
    },
    roomId,
  );

  const action = room.makeAction<JsonValue>("lk");
  const msgE = new Emitter<[Msg, string]>();
  const joinE = new Emitter<[string]>();
  const leaveE = new Emitter<[string]>();
  const statusE = new Emitter<[TransportStatus]>();
  const peers = new Set<string>();
  let warning: string | undefined;

  action.onMessage((data, ctx) => msgE.emit(data as Msg, ctx.peerId));
  room.onPeerJoin(({ peerId }) => {
    peers.add(peerId);
    warning = undefined;
    joinE.emit(peerId);
    emitStatus();
  });
  room.onPeerLeave(({ peerId }) => {
    peers.delete(peerId);
    leaveE.emit(peerId);
    emitStatus();
  });
  room.onError((e) => {
    console.warn("[lisketch]", e.code, e.message);
    switch (e.code) {
      case "decrypt-failed":
        warning = "Кто-то пытается подключиться с другим паролем";
        break;
      case "peer-connect-failed":
        warning = e.turnConfigured
          ? "Не удалось соединиться даже через TURN — проверьте его настройки"
          : "Прямое соединение не удалось. Нужен TURN-сервер или ручной обмен кодами";
        break;
      case "relay-failed":
        warning = "Серверы сигналинга недоступны — выберите другие";
        break;
      default:
        return;
    }
    emitStatus();
  });

  const emitStatus = () => {
    const sockets = Object.entries(mod.getRelaySockets()).filter(([url]) =>
      cfg.relays.some((r) => url.startsWith(r) || r.startsWith(url)),
    );
    const open = sockets.filter(([, s]) => s.readyState === WebSocket.OPEN).length;
    statusE.emit({ relaysOpen: open, relaysTotal: cfg.relays.length, warning });
  };
  const timer = setInterval(emitStatus, 1500);

  return {
    send: (msg, to) =>
      void action
        .send(msg as unknown as JsonValue, to ? { target: to } : undefined)
        .catch((e) => console.warn("[lisketch] не удалось отправить", msg.t, e)),
    onMessage: (cb) => msgE.on(cb),
    onPeerJoin: (cb) => joinE.on(cb),
    onPeerLeave: (cb) => leaveE.on(cb),
    onStatus: (cb) => statusE.on(cb),
    peers: () => [...peers],
    leave: () => {
      clearInterval(timer);
      leaving.set(roomId, room.leave());
    },
  };
}
