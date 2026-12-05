import { useEffect, useState } from "react";
import {
  ICE_PRESETS,
  RELAY_PRESETS,
  SIGNAL_LABELS,
  baseUrl,
  defaultRelays,
  offerHash,
  sameIce,
  type ConnMode,
  type IceServer,
  type NetConfig,
} from "./config";
import { probeIce, probeRelay, type Probe } from "./diagnostics";
import type { Invite, ManualTransport } from "./transport/manual";
import type { TransportStatus } from "./transport/types";
import { Modal, CopyField, StatusLine } from "./ui";

export type SessionView =
  | { kind: "room"; link: string; cfg: NetConfig; hasPassword: boolean }
  | { kind: "manual"; role: "host" | "guest"; transport: ManualTransport; cfg: NetConfig };

type Props = {
  onClose: () => void;
  session: SessionView | null;
  peers: number;
  status: TransportStatus | null;
  initialName: string;
  initialMode: ConnMode;
  initialCfg: NetConfig;
  onStart: (mode: ConnMode, cfg: NetConfig, name: string, password: string) => void;
  onStop: () => void;
};

export function ShareDialog(p: Props) {
  return (
    <Modal title="Совместная работа" onClose={p.onClose}>
      {!p.session && <SetupForm {...p} />}
      {p.session?.kind === "room" && <RoomInfo {...p} session={p.session} />}
      {p.session?.kind === "manual" && <ManualHost {...p} session={p.session} />}
    </Modal>
  );
}

// ---------------- настройка перед стартом ----------------

function SetupForm({ initialName, initialMode, initialCfg, onStart }: Props) {
  const [name, setName] = useState(initialName);
  const [mode, setMode] = useState<ConnMode>(initialMode);
  const [cfg, setCfg] = useState<NetConfig>(initialCfg);
  const [password, setPassword] = useState("");
  const [probes, setProbes] = useState<Record<string, Probe | "…">>({});
  const [showNet, setShowNet] = useState(false);

  const sig = mode === "manual" ? cfg.sig : mode;
  const relayList = [
    ...RELAY_PRESETS[sig],
    ...cfg.relays.filter((r) => !RELAY_PRESETS[sig].some((p) => p.value === r)).map((r) => ({ value: r, label: r, note: "свой" })),
  ];
  const iceList = [
    ...ICE_PRESETS,
    ...cfg.ice.filter((s) => !ICE_PRESETS.some((p) => sameIce(p.value, s))).map((s) => ({ value: s, label: s.urls, note: "свой" })),
  ];

  const pickMode = (m: ConnMode) => {
    setMode(m);
    if (m !== "manual" && m !== cfg.sig) setCfg({ ...cfg, sig: m, relays: defaultRelays(m) });
  };
  const toggleRelay = (url: string) =>
    setCfg({ ...cfg, relays: cfg.relays.includes(url) ? cfg.relays.filter((r) => r !== url) : [...cfg.relays, url] });
  const toggleIce = (s: IceServer) =>
    setCfg({ ...cfg, ice: cfg.ice.some((x) => sameIce(x, s)) ? cfg.ice.filter((x) => !sameIce(x, s)) : [...cfg.ice, s] });

  const runProbes = async () => {
    const jobs: [string, () => Promise<Probe>][] = [
      ...(mode === "manual" ? [] : relayList.map((r) => [r.value, () => probeRelay(r.value)] as [string, () => Promise<Probe>])),
      ...iceList.map((s) => [iceKey(s.value), () => probeIce(s.value)] as [string, () => Promise<Probe>]),
    ];
    setProbes(Object.fromEntries(jobs.map(([k]) => [k, "…" as const])));
    await Promise.all(jobs.map(async ([k, run]) => {
      const r = await run();
      setProbes((prev) => ({ ...prev, [k]: r }));
    }));
  };

  const canStart = mode === "manual" || cfg.relays.length > 0;

  return (
    <>
      <p className="lk-lead">
        Пригласите учеников на эту доску. Данные идут напрямую между браузерами — никакого сервера с вашими
        досками нет.
      </p>

      <label className="lk-field">
        <span>Ваше имя</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Например, Анна Сергеевна" />
      </label>

      <div className="lk-field">
        <span>Способ соединения</span>
        <div className="lk-seg">
          {(Object.keys(SIGNAL_LABELS) as ConnMode[]).map((m) => (
            <button key={m} className={m === mode ? "on" : ""} onClick={() => pickMode(m)}>
              {SIGNAL_LABELS[m].title}
            </button>
          ))}
        </div>
        <small>{SIGNAL_LABELS[mode].hint}</small>
      </div>

      <button className="lk-link" onClick={() => setShowNet(!showNet)}>
        {showNet ? "▾" : "▸"} Серверы{" "}
        <span className="lk-muted">
          ({mode !== "manual" ? `сигналинг: ${cfg.relays.length}, ` : ""}STUN/TURN: {cfg.ice.length})
        </span>
      </button>

      {showNet && (
        <div className="lk-net">
          {mode !== "manual" && (
            <ServerList
              title="Серверы сигналинга"
              hint="Через них браузеры только «знакомятся» (зашифрованно). Чем больше рабочих — тем надёжнее."
              items={relayList.map((r) => ({ key: r.value, label: r.label, note: r.note, on: cfg.relays.includes(r.value) }))}
              probes={probes}
              onToggle={toggleRelay}
              addPlaceholder="wss://свой-сервер…"
              onAdd={(v) => {
                if (!/^wss?:\/\//.test(v)) return "Адрес должен начинаться с wss://";
                if (!cfg.relays.includes(v)) setCfg({ ...cfg, relays: [...cfg.relays, v] });
              }}
            />
          )}
          <ServerList
            title="STUN / TURN"
            hint="STUN помогает пробить NAT. TURN пересылает трафик, когда напрямую никак (корпоративные сети, мобильный интернет). Лучше всего — свой coturn."
            items={iceList.map((s) => ({
              key: iceKey(s.value),
              label: s.label,
              note: s.note,
              on: cfg.ice.some((x) => sameIce(x, s.value)),
            }))}
            probes={probes}
            onToggle={(k) => toggleIce(iceList.find((s) => iceKey(s.value) === k)!.value)}
            addPlaceholder="turn:host:3478 или stun:host:3478"
            withCreds
            onAdd={(urls, username, credential) => {
              if (!/^(stun|turn)s?:/.test(urls)) return "Адрес должен начинаться с stun: или turn:";
              const s: IceServer = { urls, ...(username ? { username, credential } : {}) };
              if (!cfg.ice.some((x) => sameIce(x, s))) setCfg({ ...cfg, ice: [...cfg.ice, s] });
            }}
          />
          <button className="lk-btn" onClick={runProbes}>
            Проверить доступность
          </button>
        </div>
      )}

      {mode !== "manual" && (
        <label className="lk-field">
          <span>Пароль (необязательно)</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          <small>
            Ссылка уже содержит случайный секретный ключ — без неё к доске не подключиться. Пароль нужен, только если
            ссылка может попасть к посторонним (например, в общий чат).
          </small>
        </label>
      )}

      <div className="lk-actions">
        <button
          className="lk-btn primary"
          disabled={!canStart}
          onClick={() => onStart(mode, cfg, name.trim() || "Преподаватель", password)}
        >
          Начать сессию
        </button>
      </div>
      {!canStart && <p className="lk-warn">Выберите хотя бы один сервер сигналинга.</p>}
    </>
  );
}

const iceKey = (s: IceServer) => `${s.urls}|${s.username ?? ""}`;

type ListItem = { key: string; label: string; note?: string; on: boolean };

function ServerList(props: {
  title: string;
  hint: string;
  items: ListItem[];
  probes: Record<string, Probe | "…">;
  onToggle: (key: string) => void;
  onAdd: (url: string, username?: string, credential?: string) => string | void;
  addPlaceholder: string;
  withCreds?: boolean;
}) {
  const [url, setUrl] = useState("");
  const [user, setUser] = useState("");
  const [cred, setCred] = useState("");
  const [err, setErr] = useState("");
  const add = () => {
    const e = props.onAdd(url.trim(), user.trim() || undefined, cred || undefined);
    setErr(e || "");
    if (!e) {
      setUrl("");
      setUser("");
      setCred("");
    }
  };
  return (
    <div className="lk-list">
      <div className="lk-list-title">{props.title}</div>
      <small>{props.hint}</small>
      {props.items.map((it) => {
        const pr = props.probes[it.key];
        return (
          <label key={it.key} className="lk-item">
            <input type="checkbox" checked={it.on} onChange={() => props.onToggle(it.key)} />
            <span className="lk-item-label">{it.label}</span>
            {it.note && <span className="lk-tag">{it.note}</span>}
            {pr === "…" && <span className="lk-probe">…</span>}
            {pr && pr !== "…" && (
              <span className={`lk-probe ${pr.ok ? "ok" : "bad"}`}>{pr.ok ? `✓ ${pr.ms} мс` : `✗ ${pr.detail}`}</span>
            )}
          </label>
        );
      })}
      <div className="lk-add">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={props.addPlaceholder} />
        {props.withCreds && (
          <>
            <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="логин" className="short" />
            <input value={cred} onChange={(e) => setCred(e.target.value)} placeholder="пароль" className="short" type="password" />
          </>
        )}
        <button className="lk-btn" onClick={add} disabled={!url.trim()}>
          Добавить
        </button>
      </div>
      {err && <p className="lk-warn">{err}</p>}
    </div>
  );
}

// ---------------- сессия через сигналинг идёт ----------------

function RoomInfo({ session, peers, status, onStop }: Props & { session: Extract<SessionView, { kind: "room" }> }) {
  return (
    <>
      <p className="lk-lead">Отправьте ученикам ссылку — она та же, что в адресной строке.</p>
      <CopyField value={session.link} label="Ссылка на доску" />
      {session.hasPassword && <p className="lk-muted">Не забудьте сообщить ученикам пароль — в ссылке его нет.</p>}
      <StatusLine peers={peers} status={status} />
      <div className="lk-actions">
        <button className="lk-btn danger" onClick={onStop}>
          Остановить сессию
        </button>
      </div>
    </>
  );
}

// ---------------- ручной обмен кодами ----------------

function ManualHost({ session, peers, status, onStop }: Props & { session: Extract<SessionView, { kind: "manual" }> }) {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const create = async () => {
    setBusy(true);
    setErr("");
    try {
      const inv = await session.transport.createInvite();
      setInvites((l) => [...l, inv]);
    } catch (e) {
      setErr(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };

  if (session.role === "guest") {
    return (
      <>
        <StatusLine peers={peers} status={status} />
        <div className="lk-actions">
          <button className="lk-btn danger" onClick={onStop}>
            Выйти из сессии
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <p className="lk-lead">
        Для каждого ученика — своё приглашение. Не закрывайте и не перезагружайте вкладку, пока ученик не подключится.
      </p>
      {invites.map((inv, i) => (
        <InviteCard key={inv.id} n={i + 1} invite={inv} cfg={session.cfg} />
      ))}
      <button className="lk-btn" onClick={create} disabled={busy}>
        {busy ? "Готовлю приглашение…" : invites.length ? "Пригласить ещё ученика" : "Пригласить ученика"}
      </button>
      {err && <p className="lk-warn">{err}</p>}
      <StatusLine peers={peers} status={status} />
      <div className="lk-actions">
        <button className="lk-btn danger" onClick={onStop}>
          Остановить сессию
        </button>
      </div>
    </>
  );
}

function InviteCard({ n, invite, cfg }: { n: number; invite: Invite; cfg: NetConfig }) {
  const [answer, setAnswer] = useState("");
  const [state, setState] = useState(invite.state());
  const [err, setErr] = useState("");
  const [accepted, setAccepted] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setState(invite.state()), 500);
    return () => clearInterval(t);
  }, [invite]);

  if (state === "connected") return <div className="lk-card ok">Ученик {n}: подключён ✓</div>;

  return (
    <div className="lk-card">
      <div className="lk-list-title">Ученик {n}</div>
      <CopyField value={baseUrl() + offerHash(invite.code, cfg)} label="1. Отправьте ученику эту ссылку" />
      <label className="lk-field">
        <span>2. Вставьте код, который пришлёт ученик</span>
        <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={2} placeholder="LK1…" />
      </label>
      <button
        className="lk-btn primary"
        disabled={!answer.trim() || accepted}
        onClick={() =>
          invite.accept(answer).then(
            () => (setErr(""), setAccepted(true)),
            (e) => setErr(e.message),
          )
        }
      >
        {accepted ? "Соединяю…" : "Подключить"}
      </button>
      {state === "failed" && <p className="lk-warn">Не удалось соединиться. Создайте новое приглашение или добавьте TURN.</p>}
      {err && <p className="lk-warn">{err}</p>}
    </div>
  );
}
