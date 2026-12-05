import type { IceServer } from "./config";

// Быстрые проверки «доступен ли сервер из этой сети».

export type Probe = { ok: boolean; ms?: number; detail?: string };

export function probeRelay(url: string, timeout = 6000): Promise<Probe> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, url.includes("/mqtt") ? "mqtt" : undefined);
    } catch {
      return resolve({ ok: false, detail: "неверный адрес" });
    }
    const finish = (p: Probe) => {
      clearTimeout(timer);
      ws.onopen = ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      resolve(p);
    };
    const timer = setTimeout(() => finish({ ok: false, detail: "нет ответа" }), timeout);
    ws.onopen = () => finish({ ok: true, ms: Math.round(performance.now() - t0) });
    ws.onerror = () => finish({ ok: false, detail: "недоступен" });
  });
}

/** STUN считается рабочим, если дал srflx-кандидата; TURN — если дал relay-кандидата */
export async function probeIce(server: IceServer, timeout = 7000): Promise<Probe> {
  const isTurn = /^turns?:/.test(server.urls);
  const t0 = performance.now();
  let pc: RTCPeerConnection;
  try {
    pc = new RTCPeerConnection({
      iceServers: [server],
      iceTransportPolicy: isTurn ? "relay" : "all",
    });
  } catch {
    return { ok: false, detail: "неверный адрес" };
  }
  const want = isTurn ? "relay" : "srflx";
  return new Promise<Probe>((resolve) => {
    const finish = (p: Probe) => {
      clearTimeout(timer);
      pc.close();
      resolve(p);
    };
    const timer = setTimeout(() => finish({ ok: false, detail: "нет ответа" }), timeout);
    pc.onicecandidate = (e) => {
      if (e.candidate?.type === want) finish({ ok: true, ms: Math.round(performance.now() - t0) });
      else if (!e.candidate) finish({ ok: false, detail: isTurn ? "не выдал relay" : "не ответил" });
    };
    pc.createDataChannel("probe");
    pc.createOffer().then((o) => pc.setLocalDescription(o));
  });
}
