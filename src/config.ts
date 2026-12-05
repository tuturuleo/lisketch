// Настройки соединения: какие серверы использовать для «знакомства» браузеров
// (сигналинг) и для пробивания NAT (STUN/TURN). Всё это попадает в ссылку,
// поэтому ученик подключается с теми же серверами, что выбрал преподаватель.

export type SignalKind = "nostr" | "mqtt" | "torrent";
export type ConnMode = SignalKind | "manual";

export interface IceServer {
  urls: string;
  username?: string;
  credential?: string;
}

export interface NetConfig {
  sig: SignalKind;
  relays: string[];
  ice: IceServer[];
  /** у комнаты есть пароль — ученику нужно его спросить */
  pw?: boolean;
}

export interface Preset<T> {
  value: T;
  label: string;
  note?: string;
}

export const SIGNAL_LABELS: Record<ConnMode, { title: string; hint: string }> = {
  nostr: {
    title: "Nostr",
    hint: "Публичные Nostr-релеи. Их много, обычно самый надёжный вариант.",
  },
  mqtt: {
    title: "MQTT",
    hint: "Публичные MQTT-брокеры (EMQX, HiveMQ, Mosquitto).",
  },
  torrent: {
    title: "BitTorrent",
    hint: "WebTorrent-трекеры.",
  },
  manual: {
    title: "Вручную",
    hint: "Без серверов сигналинга: вы с учеником обмениваетесь кодами через мессенджер. Один код — один ученик.",
  },
};

export const RELAY_PRESETS: Record<SignalKind, Preset<string>[]> = {
  nostr: [
    { value: "wss://nos.lol", label: "nos.lol" },
    { value: "wss://relay.primal.net", label: "relay.primal.net" },
    { value: "wss://relay.snort.social", label: "relay.snort.social" },
    { value: "wss://relay.nostr.net", label: "relay.nostr.net" },
    { value: "wss://relay.ditto.pub", label: "relay.ditto.pub" },
    { value: "wss://relay.damus.io", label: "relay.damus.io" },
    { value: "wss://nostr-pub.wellorder.net", label: "nostr-pub.wellorder.net" },
    { value: "wss://yabu.me", label: "yabu.me" },
  ],
  mqtt: [
    { value: "wss://broker.emqx.io:8084/mqtt", label: "broker.emqx.io" },
    { value: "wss://broker.hivemq.com:8884/mqtt", label: "broker.hivemq.com" },
    { value: "wss://test.mosquitto.org:8081/mqtt", label: "test.mosquitto.org" },
  ],
  torrent: [
    { value: "wss://tracker.openwebtorrent.com", label: "tracker.openwebtorrent.com" },
    { value: "wss://tracker.webtorrent.dev", label: "tracker.webtorrent.dev" },
    { value: "wss://tracker.btorrent.xyz", label: "tracker.btorrent.xyz" },
    { value: "wss://tracker.files.fm:7073/announce", label: "tracker.files.fm" },
  ],
};

export const ICE_PRESETS: Preset<IceServer>[] = [
  { value: { urls: "stun:stun.cloudflare.com:3478" }, label: "Cloudflare STUN" },
  { value: { urls: "stun:stun.sipnet.ru:3478" }, label: "Sipnet STUN", note: "РФ" },
  { value: { urls: "stun:stun.l.google.com:19302" }, label: "Google STUN" },
  { value: { urls: "stun:stun.nextcloud.com:443" }, label: "Nextcloud STUN" },
  {
    value: {
      urls: "turn:openrelay.metered.ca:443?transport=tcp",
      username: "openrelayproject",
      credential: "openrelayproject",
    },
    label: "Open Relay TURN",
    note: "публичный, может не работать",
  },
];

export const DEFAULT_CONFIG: NetConfig = {
  sig: "nostr",
  relays: RELAY_PRESETS.nostr.slice(0, 5).map((p) => p.value),
  ice: ICE_PRESETS.slice(0, 3).map((p) => p.value),
};

export const defaultRelays = (sig: SignalKind) =>
  RELAY_PRESETS[sig].slice(0, sig === "nostr" ? 5 : RELAY_PRESETS[sig].length).map((p) => p.value);

export const sameIce = (a: IceServer, b: IceServer) =>
  a.urls === b.urls && (a.username ?? "") === (b.username ?? "") && (a.credential ?? "") === (b.credential ?? "");

// ---------- ссылка ----------
// #room=<id>&c=<base64url(JSON NetConfig)>  — комната через сигналинг
// #offer=<код>                              — ручной обмен кодами
// Всё после # браузер никуда не отправляет, даже на сервер хостинга.

const b64urlEncode = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const b64urlDecode = (s: string) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

export type HashInfo =
  | { kind: "room"; roomId: string; cfg: NetConfig }
  | { kind: "offer"; code: string; cfg: NetConfig }
  | null;

export function parseHash(hash = location.hash): HashInfo {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const offer = params.get("offer");
  const roomId = params.get("room");
  if (!offer && !roomId) return null;
  let cfg = DEFAULT_CONFIG;
  const c = params.get("c");
  if (c) {
    try {
      cfg = { ...DEFAULT_CONFIG, ...JSON.parse(b64urlDecode(c)) };
    } catch {
      /* битая ссылка — пробуем с настройками по умолчанию */
    }
  }
  return offer ? { kind: "offer", code: offer, cfg } : { kind: "room", roomId: roomId!, cfg };
}

export function roomHash(roomId: string, cfg: NetConfig) {
  return `#room=${roomId}&c=${b64urlEncode(JSON.stringify(cfg))}`;
}

export function offerHash(code: string, cfg: NetConfig) {
  return `#offer=${code}&c=${b64urlEncode(JSON.stringify({ ice: cfg.ice }))}`;
}

export const baseUrl = () => location.href.replace(/#.*$/, "");

export function randomId(bytes = 16) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(a, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, Math.ceil(bytes * 1.6));
}

// ---------- локальные предпочтения ----------
const LS_CFG = "lisketch:net";
const LS_NAME = "lisketch:name";
const LS_MODE = "lisketch:mode";

export const loadNetConfig = (): NetConfig => {
  try {
    const raw = localStorage.getItem(LS_CFG);
    return raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw), pw: undefined } : DEFAULT_CONFIG;
  } catch {
    return DEFAULT_CONFIG;
  }
};
export const saveNetConfig = (cfg: NetConfig) =>
  localStorage.setItem(LS_CFG, JSON.stringify({ ...cfg, pw: undefined }));

export const loadMode = (): ConnMode => (localStorage.getItem(LS_MODE) as ConnMode) || "nostr";
export const saveMode = (m: ConnMode) => localStorage.setItem(LS_MODE, m);

export const loadName = () => localStorage.getItem(LS_NAME) ?? "";
export const saveName = (n: string) => localStorage.setItem(LS_NAME, n);
