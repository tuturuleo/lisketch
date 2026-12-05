import type { IceServer } from "../config";
import { randomId } from "../config";
import { Emitter, type Msg, type Transport, type TransportStatus } from "./types";

// Ручной режим: SDP-предложение/ответ упаковываются в короткий текстовый код,
// который люди пересылают друг другу сами. Серверы сигналинга не нужны.
// STUN по-прежнему помогает пробить NAT; в одной сети работает и без него.

const PREFIX = "LK1";
const CHUNK = 15_000;

async function pack(desc: RTCSessionDescriptionInit): Promise<string> {
  const json = JSON.stringify({ t: desc.type === "offer" ? "o" : "a", s: desc.sdp });
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const buf = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (const b of buf) bin += String.fromCharCode(b);
  return PREFIX + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function unpack(code: string): Promise<RTCSessionDescriptionInit> {
  // код могут вставить со ссылкой целиком или с пробелами/переносами
  code = code.trim().replace(/^.*[#&]offer=/, "").replace(/\s+/g, "");
  if (!code.startsWith(PREFIX)) throw new Error("Это не код lisketch");
  const b64 = code.slice(PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const { t, s } = JSON.parse(await new Response(stream).text());
  return { type: t === "o" ? "offer" : "answer", sdp: s };
}

function waitIce(pc: RTCPeerConnection, ms = 5000) {
  return new Promise<void>((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const done = () => {
      clearTimeout(t);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => pc.iceGatheringState === "complete" && done();
    const t = setTimeout(done, ms);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

export type Invite = {
  id: string;
  code: string;
  /** принять ответ ученика */
  accept: (answerCode: string) => Promise<void>;
  state: () => RTCPeerConnectionState;
};

export class ManualTransport implements Transport {
  private msgE = new Emitter<[Msg, string]>();
  private joinE = new Emitter<[string]>();
  private leaveE = new Emitter<[string]>();
  private statusE = new Emitter<[TransportStatus]>();
  private channels = new Map<string, RTCDataChannel>();
  private pcs = new Map<string, RTCPeerConnection>();
  private partial = new Map<string, string[]>();

  constructor(private ice: IceServer[]) {}

  /** преподаватель: создать приглашение для очередного ученика */
  async createInvite(): Promise<Invite> {
    const id = randomId(6);
    const pc = this.newPc(id);
    this.wire(id, pc.createDataChannel("lk", { ordered: true }));
    await pc.setLocalDescription(await pc.createOffer());
    await waitIce(pc);
    const code = await pack(pc.localDescription!);
    return {
      id,
      code,
      state: () => pc.connectionState,
      accept: async (answer) => {
        const desc = await unpack(answer);
        if (desc.type !== "answer") throw new Error("Нужен код-ответ ученика, а это приглашение");
        await pc.setRemoteDescription(desc);
      },
    };
  }

  /** ученик: принять приглашение и получить код-ответ */
  async answerInvite(offerCode: string): Promise<string> {
    const desc = await unpack(offerCode);
    if (desc.type !== "offer") throw new Error("Это код-ответ, а нужно приглашение преподавателя");
    const id = randomId(6);
    const pc = this.newPc(id);
    pc.ondatachannel = (e) => this.wire(id, e.channel);
    await pc.setRemoteDescription(desc);
    await pc.setLocalDescription(await pc.createAnswer());
    await waitIce(pc);
    return pack(pc.localDescription!);
  }

  private newPc(id: string) {
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    this.pcs.set(id, pc);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        this.statusE.emit({
          relaysOpen: null,
          relaysTotal: null,
          warning: "Соединение не удалось. Попробуйте другой STUN или добавьте TURN",
        });
      }
      if (pc.connectionState === "failed" || pc.connectionState === "closed") this.drop(id);
    };
    return pc;
  }

  private wire(id: string, ch: RTCDataChannel) {
    ch.onopen = () => {
      this.channels.set(id, ch);
      this.joinE.emit(id);
      this.statusE.emit({ relaysOpen: null, relaysTotal: null });
    };
    ch.onclose = () => this.drop(id);
    ch.onmessage = (e) => {
      const data = String(e.data);
      if (data[0] === "0") return this.msgE.emit(JSON.parse(data.slice(1)), id);
      // крупные сообщения (картинки) приходят частями: 1<msgId>|<n>|<total>|<chunk>
      const [mid, n, total, ...rest] = data.slice(1).split("|");
      const key = id + mid;
      const parts = this.partial.get(key) ?? [];
      parts[Number(n)] = rest.join("|");
      this.partial.set(key, parts);
      if (parts.filter((p) => p !== undefined).length === Number(total)) {
        this.partial.delete(key);
        this.msgE.emit(JSON.parse(parts.join("")), id);
      }
    };
  }

  private drop(id: string) {
    if (this.channels.delete(id)) this.leaveE.emit(id);
    this.pcs.get(id)?.close();
    this.pcs.delete(id);
  }

  send(msg: Msg, to?: string) {
    const json = JSON.stringify(msg);
    const frames: string[] = [];
    if (json.length <= CHUNK) frames.push("0" + json);
    else {
      const mid = randomId(4);
      const total = Math.ceil(json.length / CHUNK);
      for (let i = 0; i < total; i++) frames.push(`1${mid}|${i}|${total}|${json.slice(i * CHUNK, (i + 1) * CHUNK)}`);
    }
    for (const [id, ch] of this.channels) {
      if ((to && id !== to) || ch.readyState !== "open") continue;
      for (const f of frames) ch.send(f);
    }
  }

  onMessage(cb: (msg: Msg, from: string) => void) {
    this.msgE.on(cb);
  }
  onPeerJoin(cb: (id: string) => void) {
    this.joinE.on(cb);
  }
  onPeerLeave(cb: (id: string) => void) {
    this.leaveE.on(cb);
  }
  onStatus(cb: (s: TransportStatus) => void) {
    this.statusE.on(cb);
  }
  peers() {
    return [...this.channels.keys()];
  }
  leave() {
    for (const id of [...this.pcs.keys()]) this.drop(id);
  }
}
