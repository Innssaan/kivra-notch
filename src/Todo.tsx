import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { monthGrid, ymd } from "./logic";
import { inTauri } from "./settings";
import { lang, t } from "./strings";
import { AppIcon } from "./icons";

export type Task = { id: string; title: string; date: string; start: string; end: string; done: boolean };

const LEGACY_KEY = "kivra.tasks"; // localStorage store used before SQLite
const monthFmt = new Intl.DateTimeFormat(lang, { month: "long", year: "numeric" });
const dayFmt = new Intl.DateTimeFormat(lang, { day: "numeric", month: "short" });
const weekdayFmt = new Intl.DateTimeFormat(lang, { weekday: "narrow" });
// Jan 4 2026 is a Sunday; the grid starts on Sunday.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => weekdayFmt.format(new Date(2026, 0, 4 + i)));

/** Tasks in SQLite (PRD §8). Changes show at once and are written through; a failed write reloads from the DB. */
function useTasks() {
  const [tasks, setTasks] = useState<Task[]>([]);

  const reload = useCallback(() => {
    if (inTauri) invoke<Task[]>("tasks_all").then(setTasks).catch(() => {});
  }, []);

  useEffect(() => {
    if (!inTauri) return;
    (async () => {
      // One-time move of tasks saved by the localStorage build.
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (legacy) {
        try {
          for (const task of JSON.parse(legacy) as Task[]) await invoke("task_save", { task });
          localStorage.removeItem(LEGACY_KEY);
        } catch {
          /* keep the legacy copy and try again next start */
        }
      }
      reload();
    })();
    const un = listen("data-cleared", reload);
    const unTasks = listen("tasks-changed", reload); // edits made on another monitor's Island
    return () => {
      un.then((f) => f());
      unTasks.then((f) => f());
    };
  }, [reload]);

  const save = (task: Task) => {
    setTasks((ts) => (ts.some((x) => x.id === task.id) ? ts.map((x) => (x.id === task.id ? task : x)) : [...ts, task]));
    if (inTauri) invoke("task_save", { task }).catch(reload);
  };
  const remove = (id: string) => {
    setTasks((ts) => ts.filter((x) => x.id !== id));
    if (inTauri) invoke("task_delete", { id }).catch(reload);
  };
  return { tasks, save, remove };
}

const Svg = ({ children, size = 14 }: { children: React.ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);
const IconPlus = () => <Svg><path d="M12 5v14M5 12h14" /></Svg>;
const IconPencil = () => <Svg><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" /></Svg>;
const IconCheck = () => <Svg size={11}><path d="M5 12.5l4.5 4.5L19 7.5" strokeWidth="3" /></Svg>;
const IconX = () => <Svg size={12}><path d="M6 6l12 12M18 6 6 18" /></Svg>;
const IconLeft = () => <Svg size={13}><path d="M15 5l-7 7 7 7" /></Svg>;
const IconRight = () => <Svg size={13}><path d="M9 5l7 7-7 7" /></Svg>;

export default function Todo({ now }: { now: number }) {
  const { tasks, save: saveTask, remove } = useTasks();
  const today = ymd(new Date(now));
  const [selected, setSelected] = useState(today);
  const [view, setView] = useState<"week" | "month">("month");
  const [month, setMonth] = useState(() => {
    const d = new Date(now);
    return { y: d.getFullYear(), m: d.getMonth() };
  });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: "", start: "", end: "" });
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (adding) titleRef.current?.focus();
  }, [adding]);

  const dayTasks = useMemo(
    () => tasks.filter((x) => x.date === selected).sort((a, b) => (a.start || "99").localeCompare(b.start || "99")),
    [tasks, selected],
  );
  const doneCount = dayTasks.filter((x) => x.done).length;

  // Per-day status for the calendar dots: green when everything that day is done.
  const marks = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const x of tasks) m.set(x.date, (m.get(x.date) ?? true) && x.done);
    return m;
  }, [tasks]);

  const grid = monthGrid(month.y, month.m);
  const selIdx = grid.findIndex((d) => ymd(d) === selected);
  const shown = view === "week" && selIdx >= 0 ? grid.slice(selIdx - (selIdx % 7), selIdx - (selIdx % 7) + 7) : grid;

  const shiftMonth = (delta: number) =>
    setMonth(({ y, m }) => {
      const d = new Date(y, m + delta, 1);
      return { y: d.getFullYear(), m: d.getMonth() };
    });

  const save = () => {
    const title = draft.title.trim();
    if (!title) return;
    saveTask({ id: crypto.randomUUID(), title, date: selected, start: draft.start, end: draft.end, done: false });
    setDraft({ title: "", start: "", end: "" });
    setAdding(false);
  };

  const cancel = () => {
    setDraft({ title: "", start: "", end: "" });
    setAdding(false);
    (document.activeElement as HTMLElement | null)?.blur();
  };

  const onFormKey = (e: React.KeyboardEvent) => {
    e.stopPropagation(); // keep Esc/arrows from closing the Island or switching pages while typing
    if (e.key === "Enter") save();
    if (e.key === "Escape") cancel();
  };

  return (
    <div className="page todo-page">
      {/* Summary */}
      <section className="t-summary">
        <div className="t-count">
          <span className="t-big mono">
            {doneCount}/{dayTasks.length}
          </span>
          <AppIcon kind="todo" size={34} />
        </div>
        <div className="m-sub">{selected === today ? t.doneToday : t.doneOn(dayFmt.format(new Date(selected + "T00:00")))}</div>
        <div className="t-actions">
          <button className="chip chip-icon" onClick={() => { setEditing(false); setAdding(true); }}>
            <IconPlus /> {t.addTask}
          </button>
          <button className={`chip chip-icon ${editing ? "chip-on" : ""}`} aria-pressed={editing} onClick={() => { setAdding(false); setEditing((v) => !v); }}>
            <IconPencil /> {t.editTask}
          </button>
        </div>
      </section>

      {/* Task list */}
      <section className="t-list" aria-label={t.tasks}>
        {adding && (
          <div className="t-form" onKeyDown={onFormKey}>
            <input
              ref={titleRef}
              className="t-input"
              placeholder={t.taskName}
              maxLength={120}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
            <div className="t-form-row">
              <input className="t-time" type="time" aria-label={t.startTime} value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
              <span className="m-sub">–</span>
              <input className="t-time" type="time" aria-label={t.endTime} value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
              <button className="chip" onClick={save} disabled={!draft.title.trim()}>{t.save}</button>
            </div>
          </div>
        )}
        {!adding && dayTasks.length === 0 && <div className="t-empty m-sub">{t.noTasks}</div>}
        {dayTasks.map((x) => (
          <div key={x.id} className={`t-item ${x.done ? "t-done" : ""}`}>
            <button
              className="t-check"
              role="checkbox"
              aria-checked={x.done}
              aria-label={x.title}
              onClick={() => saveTask({ ...x, done: !x.done })}
            >
              {x.done && <IconCheck />}
            </button>
            <div className="t-text">
              <div className="t-title ellipsis">{x.title}</div>
              {x.start && <div className="t-when mono">{x.end ? `${x.start}–${x.end}` : x.start}</div>}
            </div>
            {editing && (
              <button className="t-del" aria-label={t.deleteTask(x.title)} onClick={() => remove(x.id)}>
                <IconX />
              </button>
            )}
          </div>
        ))}
      </section>

      {/* Calendar */}
      <section className="t-cal">
        <div className="cal-head">
          <span className="cal-title">{monthFmt.format(new Date(month.y, month.m, 1))}</span>
          <div className="seg" role="tablist">
            {(["week", "month"] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} className={view === v ? "on" : ""} onClick={() => setView(v)}>
                {t[v]}
              </button>
            ))}
          </div>
          <button className="cal-nav" aria-label={t.prevMonth} onClick={() => shiftMonth(-1)}><IconLeft /></button>
          <button className="cal-nav" aria-label={t.nextMonth} onClick={() => shiftMonth(1)}><IconRight /></button>
        </div>
        <div className="cal-grid">
          {WEEKDAYS.map((w, i) => <span key={i} className="cal-wd">{w}</span>)}
          {shown.map((d) => {
            const key = ymd(d);
            const mark = marks.get(key);
            const cls = [
              "cal-day",
              d.getMonth() !== month.m && "out",
              key === today && "today",
              key === selected && "sel",
            ].filter(Boolean).join(" ");
            return (
              <button key={key} className={cls} aria-pressed={key === selected} aria-label={dayFmt.format(d)} onClick={() => setSelected(key)}>
                {d.getDate()}
                {mark !== undefined && <i className={mark ? "mark done" : "mark"} />}
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
