import { useState } from "react";
import type { BoardMeta } from "./storage";

type Props = {
  boards: BoardMeta[];
  currentId: string | null;
  /** на этой доске сейчас идёт урок */
  lessonBoardId: string | null;
  onOpen: (id: string) => void;
  onCreate: () => void;
  onRename: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
};

const rtf = new Intl.RelativeTimeFormat("ru", { numeric: "auto" });
function ago(ts: number) {
  const s = (ts - Date.now()) / 1000;
  if (s > -60) return "только что";
  if (s > -3600) return rtf.format(Math.round(s / 60), "minute");
  if (s > -86400) return rtf.format(Math.round(s / 3600), "hour");
  if (s > -86400 * 30) return rtf.format(Math.round(s / 86400), "day");
  return new Date(ts).toLocaleDateString("ru");
}

/** Вкладка «Доски» в правой панели Excalidraw (рядом с библиотекой) */
export function BoardsPanel(p: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

  const commit = () => {
    if (editing && draft.trim()) p.onRename(editing, draft.trim());
    setEditing(null);
  };

  return (
    <div className="lk-boards">
      <button className="lk-btn primary lk-new" onClick={p.onCreate}>
        + Новая доска
      </button>
      {p.lessonBoardId && (
        <p className="lk-muted">
          Можно открыть другую доску и скопировать с неё материалы — связь с учениками сохранится. Их правки
          продолжат приходить на доску урока.
        </p>
      )}
      <ul>
        {p.boards.map((b) => {
          const active = b.id === p.currentId;
          return (
            <li key={b.id} className={active ? "active" : ""}>
              {editing === b.id ? (
                <input
                  autoFocus
                  onFocus={(e) => e.target.select()}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={commit}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commit();
                    if (e.key === "Escape") setEditing(null);
                    e.stopPropagation();
                  }}
                />
              ) : (
                <button className="lk-board-main" onClick={() => !active && p.onOpen(b.id)} title={active ? "Открыта" : "Открыть"}>
                  <span className="lk-board-name">{b.name}</span>
                  <span className="lk-board-meta">
                    {ago(b.updatedAt)}
                    {b.id === p.lessonBoardId ? <b className="lk-live"> · идёт урок</b> : b.roomId && " · есть ссылка"}
                  </span>
                </button>
              )}
              {confirmDel === b.id ? (
                <div className="lk-board-confirm">
                  <span>Удалить?</span>
                  <button className="lk-icon danger" onClick={() => (setConfirmDel(null), p.onDelete(b.id))}>
                    Да
                  </button>
                  <button className="lk-icon" onClick={() => setConfirmDel(null)}>
                    Нет
                  </button>
                </div>
              ) : (
                <div className="lk-board-actions">
                  <button
                    className="lk-icon"
                    title="Переименовать"
                    onClick={() => {
                      setDraft(b.name);
                      setEditing(b.id);
                    }}
                  >
                    ✎
                  </button>
                  <button className="lk-icon" title="Дублировать (например, заготовка для другого ученика)" onClick={() => p.onDuplicate(b.id)}>
                    ⧉
                  </button>
                  {b.id !== p.lessonBoardId && (
                    <button className="lk-icon" title="Удалить" onClick={() => setConfirmDel(b.id)}>
                      🗑
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="lk-muted">
        Доски хранятся только в этом браузере. У каждой доски своя постоянная ссылка для совместной работы.
      </p>
    </div>
  );
}
