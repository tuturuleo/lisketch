import { useState } from "react";
import { CopyField, Modal, StatusLine } from "./ui";
import type { TransportStatus } from "./transport/types";

type Props =
  | {
      kind: "room";
      needsPassword: boolean;
      initialName: string;
      onJoin: (name: string, password: string) => void;
      onCancel: () => void;
      peers: number;
      status: TransportStatus | null;
      joined: boolean;
    }
  | {
      kind: "offer";
      initialName: string;
      onAnswer: (name: string) => Promise<string>;
      onCancel: () => void;
      peers: number;
      status: TransportStatus | null;
      joined: boolean;
    };

/** Окно, которое видит ученик, открыв ссылку преподавателя */
export function JoinDialog(p: Props) {
  const [name, setName] = useState(p.initialName);
  const [password, setPassword] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async () => {
    const n = name.trim() || "Ученик";
    if (p.kind === "room") return p.onJoin(n, password);
    setBusy(true);
    setErr("");
    try {
      setAnswer(await p.onAnswer(n));
    } catch (e) {
      setErr((e as Error).message || "Не удалось прочитать приглашение");
    } finally {
      setBusy(false);
    }
  };

  if (p.kind === "room" && p.joined) {
    return (
      <Modal title="Подключение к доске" onClose={p.onCancel}>
        <StatusLine peers={p.peers} status={p.status} />
        <p className="lk-muted">
          Окно закроется само, как только появится преподаватель. Если долго ничего не происходит — проверьте пароль
          или попросите прислать ссылку ещё раз.
        </p>
        <div className="lk-actions">
          <button className="lk-btn" onClick={p.onCancel}>
            Скрыть
          </button>
        </div>
      </Modal>
    );
  }

  if (answer) {
    return (
      <Modal title="Почти готово">
        <CopyField value={answer} label="Отправьте этот код преподавателю" />
        <StatusLine peers={p.peers} status={p.status} />
        <p className="lk-muted">Доска откроется сама, как только преподаватель вставит код. Не закрывайте вкладку.</p>
        <div className="lk-actions">
          <button className="lk-btn" onClick={p.onCancel}>
            Отмена
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Совместная работа">
      <p className="lk-lead">Вас пригласили на общую доску.</p>
      <label className="lk-field">
        <span>Ваше имя</span>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
      </label>
      {p.kind === "room" && p.needsPassword && (
        <label className="lk-field">
          <span>Пароль</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
        </label>
      )}
      {err && <p className="lk-warn">{err}</p>}
      <div className="lk-actions">
        <button className="lk-btn" onClick={p.onCancel}>
          Работать одному
        </button>
        <button className="lk-btn primary" onClick={submit} disabled={busy}>
          {busy ? "Подготовка…" : "Присоединиться"}
        </button>
      </div>
    </Modal>
  );
}
