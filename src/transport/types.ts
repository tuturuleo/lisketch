// Общий интерфейс «трубы» между участниками: синхронизации не важно,
// как именно установлено соединение — через сигналинг или вручную.

export type Msg = { t: string; [k: string]: unknown };

export type TransportStatus = {
  /** сколько серверов сигналинга сейчас на связи (для ручного режима — null) */
  relaysOpen: number | null;
  relaysTotal: number | null;
  /** последнее понятное человеку предупреждение */
  warning?: string;
};

export interface Transport {
  send(msg: Msg, to?: string): void;
  onMessage(cb: (msg: Msg, from: string) => void): void;
  onPeerJoin(cb: (peerId: string) => void): void;
  onPeerLeave(cb: (peerId: string) => void): void;
  onStatus(cb: (s: TransportStatus) => void): void;
  peers(): string[];
  leave(): void;
}

export class Emitter<T extends unknown[]> {
  private l: ((...a: T) => void)[] = [];
  on(cb: (...a: T) => void) {
    this.l.push(cb);
  }
  emit(...a: T) {
    for (const cb of this.l) cb(...a);
  }
}
