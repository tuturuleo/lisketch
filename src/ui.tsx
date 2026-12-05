import { useEffect, useState, type ReactNode } from "react";
import type { TransportStatus } from "./transport/types";

export function Modal({ title, onClose, children }: { title: string; onClose?: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!onClose) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="lk-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="lk-modal" role="dialog" aria-label={title}>
        <div className="lk-head">
          <h2>{title}</h2>
          {onClose && (
            <button className="lk-x" onClick={onClose} aria-label="Закрыть">
              ×
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = value;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="lk-field">
      <span>{label}</span>
      <div className="lk-copy">
        <input readOnly value={value} onFocus={(e) => e.target.select()} />
        <button className="lk-btn primary" onClick={copy}>
          {copied ? "Скопировано" : "Скопировать"}
        </button>
      </div>
    </div>
  );
}

export function statusText(peers: number, s: TransportStatus | null) {
  if (peers > 0) return `${peers} ${plural(peers, "участник", "участника", "участников")} на связи`;
  if (s?.relaysTotal != null && s.relaysOpen === 0) return "Нет связи с серверами сигналинга";
  return "Ждём участников…";
}

export const statusColor = (peers: number, s: TransportStatus | null) =>
  peers > 0 ? "ok" : s?.warning || (s?.relaysTotal != null && s.relaysOpen === 0) ? "bad" : "wait";

export function StatusLine({ peers, status }: { peers: number; status: TransportStatus | null }) {
  return (
    <div className="lk-status">
      <div>
        <span className={`lk-dot ${statusColor(peers, status)}`} /> {statusText(peers, status)}
      </div>
      {status?.relaysTotal != null && (
        <div className="lk-muted">
          Серверы сигналинга на связи: {status.relaysOpen} из {status.relaysTotal}
        </div>
      )}
      {status?.warning && <div className="lk-warn">{status.warning}</div>}
    </div>
  );
}

function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
