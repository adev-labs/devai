import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

// ---------- narrow screen ----------
export function useIsMobile() {
  const q = "(max-width: 760px)";
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}

function useOutside(ref: React.RefObject<HTMLElement | null>, onOut: () => void, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOut();
    };
    const k = (e: KeyboardEvent) => e.key === "Escape" && onOut();
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", k);
    };
  }, [ref, onOut, active]);
}

// ---------- bottom sheet (phone) ----------
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="scrim" role="presentation">
      <button className="scrimfill" aria-label="Close" onClick={onClose} />
      <div className="sheet" role="dialog" aria-label={title}>
        <div className="grab" />
        <div className="row">
          <b style={{ flex: 1, fontSize: 17 }}>{title}</b>
          <button className="btn ghost sm" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ---------- dropdown: below the field, search with 7+ items, a sheet on phones ----------
export interface Option<T extends string> { value: T; label: string; sub?: string; add?: boolean }

export function Dropdown<T extends string>({ label, value, options, onChange, prefix, full, disabled }: {
  label: string; value: T; options: Option<T>[]; onChange: (v: T) => void; prefix?: string; full?: boolean; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  const close = useCallback(() => { setOpen(false); setQ(""); }, []);
  useOutside(ref, close, open && !mobile);
  const cur = options.find((o) => o.value === value);
  const shown = q ? options.filter((o) => (o.label + " " + (o.sub ?? "")).toLowerCase().includes(q.toLowerCase())) : options;
  const list = (
    <>
      {options.length > 7 && <input className="ddsearch" autoFocus placeholder="Find" aria-label={`Find: ${label}`} value={q} onChange={(e) => setQ(e.target.value)} />}
      {shown.map((o) => (
        <button key={o.value} type="button" role="option" aria-selected={o.value === value}
          className={o.add ? "ddi add" : o.value === value ? "ddi on" : "ddi"}
          onClick={() => { onChange(o.value); close(); }}>
          {o.label}{o.sub && <span className="small muted">{o.sub}</span>}
        </button>
      ))}
      {shown.length === 0 && <div className="small muted" style={{ padding: 10 }}>Nothing found</div>}
    </>
  );
  return (
    <div className={full ? "dd full" : "dd"} ref={ref}>
      <button type="button" className="ddb" aria-label={`${label}: ${cur?.label ?? "not selected"}`} aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {prefix && <span className="small muted">{prefix}</span>}
        <span className="ddv">{cur?.label ?? "—"}</span>
        <span className="sp" />▾
      </button>
      {open && !mobile && <div className="ddl" role="listbox" aria-label={label}>{list}</div>}
      {open && mobile && <Sheet title={label} onClose={close}><div className="optlist" role="listbox">{list}</div></Sheet>}
    </div>
  );
}

// ---------- "⋯" menu ----------
export interface MenuItem { label: string; sub?: string; danger?: boolean; onClick: () => void; hidden?: boolean }

export function Menu({ items, label = "Actions" }: { items: MenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  const close = useCallback(() => setOpen(false), []);
  useOutside(ref, close, open && !mobile);
  const body = items.filter((i) => !i.hidden).map((i) => (
    <button key={i.label} type="button" className={i.danger ? "mi danger" : "mi"} onClick={() => { close(); i.onClick(); }}>
      {i.label}{i.sub && <div className="small muted">{i.sub}</div>}
    </button>
  ));
  return (
    <div style={{ position: "relative" }} ref={ref}>
      <button type="button" className="btn sm" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>⋯</button>
      {open && !mobile && <div className="menu" role="menu">{body}</div>}
      {open && mobile && <Sheet title={label} onClose={close}><div className="optlist">{body}</div></Sheet>}
    </div>
  );
}

// ---------- confirmations and toasts ----------
interface ConfirmOpts { title: string; text: string; ok: string; danger?: boolean }
interface ToastOpts { text: string; undo?: () => void; ms?: number }
interface UiCtx { confirm: (o: ConfirmOpts) => Promise<boolean>; toast: (o: ToastOpts | string) => void }
const Ui = createContext<UiCtx>({ confirm: async () => false, toast: () => {} });
export const useUi = () => useContext(Ui);

export function UiProvider({ children }: { children: ReactNode }) {
  const [dlg, setDlg] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const [toast, setToast] = useState<ToastOpts | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setDlg({ ...o, resolve })), []);
  const showToast = useCallback((o: ToastOpts | string) => {
    const t = typeof o === "string" ? { text: o } : o;
    if (timer.current) clearTimeout(timer.current);
    setToast(t);
    timer.current = setTimeout(() => setToast(null), t.ms ?? (t.undo ? 10_000 : 6_000));
  }, []);
  const answer = (v: boolean) => { dlg?.resolve(v); setDlg(null); };

  useEffect(() => {
    if (!dlg) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && answer(false);
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  });

  return (
    <Ui.Provider value={{ confirm, toast: showToast }}>
      {children}
      {dlg && (
        <div className="modal-bg">
          <div className="modal" role="alertdialog" aria-label={dlg.title}>
            <h2 style={{ margin: 0, fontSize: 18 }}>{dlg.title}</h2>
            <div>{dlg.text}</div>
            <div className="row">
              <span className="sp" />
              <button className="btn" autoFocus onClick={() => answer(false)}>Cancel</button>
              <button className={dlg.danger ? "btn dangerfill" : "btn pri"} onClick={() => answer(true)}>{dlg.ok}</button>
            </div>
          </div>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          <span className="sp">{toast.text}</span>
          {toast.undo && <button onClick={() => { toast.undo?.(); setToast(null); }}>Undo</button>}
          <button aria-label="Close notification" onClick={() => setToast(null)}>✕</button>
        </div>
      )}
    </Ui.Provider>
  );
}

// ---------- helpers ----------
export function Avatar({ name, color, ini, size }: { name: string; color: string; ini: string; size?: "s" }) {
  return <div className={size === "s" ? "av s" : "av"} style={{ background: color }} title={name}>{ini}</div>;
}
