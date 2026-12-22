import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { api, pc } from "../api";
import { useBootstrap } from "../data";
import { useIsMobile, useUi } from "./ui";

const MAX_FILE = 25 * 1024 * 1024;

// Browser voice input (Chrome/Safari), free, in the browser's language. Text is appended to the field as you speak.
type Recognition = { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null };
const SR = (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition
  ?? (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;

export function Composer({ issueId, placeholder, liveText, hint, chat, reply, onClearReply, draftKey, beforeSend, prefill, onSent }: {
  issueId: string; placeholder: string; liveText?: string; hint?: string; chat?: boolean;
  reply: string | null; onClearReply: () => void; draftKey: string;
  /** For example, start a new chat thread before the first message. */
  beforeSend?: () => Promise<void>;
  /** Text to put into the field (editing a message). */
  prefill?: { text: string; nonce: number } | null;
  onSent?: () => void;
}) {
  const [text, setText] = useState(() => localStorage.getItem(draftKey) ?? "");
  const [files, setFiles] = useState<File[]>([]);
  const [interrupt, setInterrupt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [rec, setRec] = useState<Recognition | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const mobile = useIsMobile();
  const { toast } = useUi();
  const qc = useQueryClient();
  const cid = useBootstrap().data?.companyId;

  // The draft survives navigation.
  useEffect(() => {
    try {
      if (text) localStorage.setItem(draftKey, text);
      else localStorage.removeItem(draftKey);
    } catch { /* private mode */ }
  }, [text, draftKey]);
  useEffect(() => { if (reply) taRef.current?.focus(); }, [reply]);
  useEffect(() => {
    if (prefill) {
      setText(prefill.text);
      taRef.current?.focus();
    }
  }, [prefill]);

  const addFiles = (list: FileList | File[]) => {
    const ok = Array.from(list).filter((f) => {
      if (f.size > MAX_FILE) {
        toast(`"${f.name}" is larger than 25 MB and was not attached`);
        return false;
      }
      return true;
    });
    setFiles((cur) => [...cur, ...ok].slice(0, 10));
  };

  const send = async () => {
    const body = [reply ? `> ${reply.replace(/\n/g, "\n> ")}\n\n` : "", text.trim()].join("");
    if (!body.trim() && !files.length) return;
    setBusy(true);
    try {
      if (beforeSend) await beforeSend();
      const attachmentIds: string[] = [];
      for (const f of files) {
        const fd = new FormData();
        fd.append("file", f, f.name);
        const a = await api.post<{ id: string }>(`/api/pc/companies/${cid}/issues/${issueId}/attachments`, fd);
        attachmentIds.push(a.id);
      }
      await pc.post(`/issues/${issueId}/comments`, {
        body: body.trim() || "(files)",
        ...(attachmentIds.length ? { attachmentIds } : {}),
        clientRequestId: crypto.randomUUID(),
        ...(interrupt ? { interrupt: true } : {}),
      });
      setText("");
      setFiles([]);
      setInterrupt(false);
      onClearReply();
      onSent?.();
      void qc.invalidateQueries({ queryKey: ["issue", issueId] });
      if (chat) void qc.invalidateQueries({ queryKey: ["chats"] });
    } catch (e) {
      toast(`Not sent: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // On a phone Enter adds a line (send with the button); on a computer Enter sends.
    if (e.key === "Enter" && !e.shiftKey && !mobile && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };
  const onPaste = (e: ClipboardEvent) => {
    const imgs = Array.from(e.clipboardData.files);
    if (imgs.length) {
      e.preventDefault();
      addFiles(imgs);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  };

  const toggleMic = () => {
    if (rec) {
      rec.stop();
      setRec(null);
      return;
    }
    if (!SR) return;
    const r = new SR();
    r.lang = navigator.language;
    r.continuous = true;
    r.interimResults = false;
    const start = text;
    let said = "";
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i]!.isFinal) said += e.results[i]![0].transcript;
      setText((start ? `${start} ` : "") + said.trim());
    };
    r.onend = () => setRec(null);
    r.onerror = () => {
      setRec(null);
      toast("Microphone unavailable: check the browser permission");
    };
    r.start();
    setRec(r);
  };

  const chips = reply || files.length;
  return (
    <div className="cwrap">
      {liveText && (
        <div className="livehint">
          <span className="dot live" />{liveText}
          <label className="row small" style={{ margin: 0, fontWeight: 400, gap: 4 }}>
            <input type="checkbox" style={{ width: "auto" }} checked={interrupt} onChange={(e) => setInterrupt(e.target.checked)} />
            interrupt and apply now
          </label>
        </div>
      )}
      {hint && <div className="livehint" style={{ color: "var(--warn)" }}>{hint}</div>}
      <div className={drag ? "cbox drag" : "cbox"} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}>
        {chips ? (
          <div className="row g6">
            {reply && <span className="att">↪ {reply.slice(0, 60)}{reply.length > 60 ? "…" : ""}<button aria-label="Remove quote" onClick={onClearReply}>✕</button></span>}
            {files.map((f, i) => (
              <span className="att" key={i}>{f.name} · {Math.max(1, Math.round(f.size / 1024))} KB<button aria-label="Remove file" onClick={() => setFiles(files.filter((_, j) => j !== i))}>✕</button></span>
            ))}
          </div>
        ) : null}
        {drag && <div className="small t-accent">Drop to attach</div>}
        <textarea ref={taRef} rows={1} aria-label="Message" placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onPaste={onPaste} />
        {rec && <div className="row small" style={{ color: "#9f1d12", gap: 8 }}><span className="dot" style={{ background: "var(--danger)" }} />Listening… tap the microphone to finish</div>}
        <div className="cbar">
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
          <button className="ib" aria-label="Attach a file or image" title="Attach" onClick={() => fileRef.current?.click()}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M21 12.5l-8.4 8.4a5 5 0 01-7-7L14 5.5a3.3 3.3 0 014.7 4.7L10.3 18.6a1.7 1.7 0 01-2.3-2.3L15.6 8.7" /></svg>
          </button>
          {!mobile && <span className="small muted">Enter to send · Shift+Enter for a new line</span>}
          <span className="sp" />
          {SR && (
            <button className={rec ? "ib rec" : "ib"} aria-label="Voice input" title="Voice input" onClick={toggleMic}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM5 11a7 7 0 0014 0M12 18v3" /></svg>
            </button>
          )}
          <button className="ib send" aria-label="Send" disabled={busy || (!text.trim() && !files.length)} onClick={() => void send()}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
          </button>
        </div>
      </div>
    </div>
  );
}
