import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, pc } from "../api";
import { Markdown } from "../components/Markdown";
import { Shell } from "../components/Shell";
import { useIsMobile, useUi } from "../components/ui";
import { useCompanyId } from "../data";

interface Skill { id: string; slug: string; name: string; description: string | null }

export function Knowledge() {
  const cid = useCompanyId();
  const skills = useQuery({ queryKey: ["skills", cid], queryFn: () => pc.get<Skill[] | { items: Skill[] }>(`/companies/${cid}/skills`), enabled: !!cid });
  const order = (slug: string) => (slug === "devai-knowledge" ? 0 : slug === "devai-playbook" ? 1 : 2);
  const list = (Array.isArray(skills.data) ? skills.data : skills.data?.items ?? []).filter((s) => s.slug.startsWith("devai-")).sort((a, b) => order(a.slug) - order(b.slug) || a.slug.localeCompare(b.slug));
  const [open, setOpen] = useState("devai-knowledge");
  const LABEL: Record<string, string> = {
    "devai-knowledge": "Knowledge base", "devai-playbook": "Playbook", "devai-engineering": "Engineering", "devai-security": "Security",
    "devai-web": "Web and UI", "devai-qa": "QA", "devai-research": "Research", "devai-content": "Content",
    "devai-media": "Media", "devai-integrations": "Integrations",
  };
  const [file, setFile] = useState("SKILL.md");
  const mobile = useIsMobile();
  const cur = list.find((s) => s.slug === open);
  const content = useQuery({ queryKey: ["skills", cur?.id, file], queryFn: () => pc.get<{ content: string }>(`/companies/${cid}/skills/${cur!.id}/files?path=${encodeURIComponent(file)}`), enabled: !!cur });
  const raw = content.data?.content ?? "";
  // The front matter (name, description) is the skill's identity for Paperclip: only the text below it is edited.
  const body = raw.slice(raw.match(/^---[\s\S]*?---\s*/)?.[0].length ?? 0);
  // Standing permissions are kept by Console (granted and revoked in "Waiting for me"), not edited by hand.
  const editable = file === "SKILL.md";
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { toast, confirm } = useUi();
  const qc = useQueryClient();
  const select = (slug: string, f = "SKILL.md") => {
    if (draft !== null && draft !== body) {
      void confirm({ title: "Discard the changes?", text: "The edited text is not saved.", ok: "Discard", danger: true }).then((ok) => { if (ok) { setDraft(null); setOpen(slug); setFile(f); } });
      return;
    }
    setDraft(null); setOpen(slug); setFile(f);
  };
  const save = async () => {
    if (!cur || draft === null) return;
    setSaving(true);
    try {
      await api.put(`/api/knowledge/${cur.id}`, { body: draft, base: body });
      await qc.invalidateQueries({ queryKey: ["skills", cur.id, file] });
      setDraft(null);
      toast("Saved: agents use it from their next run");
    } catch (e) {
      toast(`Not saved: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Shell title="Knowledge" subtitle="company knowledge base and standards">
      <div className="content">
        <div className="note">The knowledge base holds shared lessons for all agents. The CEO proposes them at the weekly retrospective; the proposal arrives in "Waiting for me" as an approval. Each agent's personal lessons are on the agent page, "Lessons and rules" tab.</div>
        <div className="row" style={{ gap: 6, flexWrap: mobile ? "nowrap" : "wrap", overflowX: mobile ? "auto" : undefined, paddingBottom: mobile ? 2 : undefined }}>
          {list.map((s) => <button key={s.id} style={{ flex: "0 0 auto", whiteSpace: "nowrap" }} className={open === s.slug ? "pill on" : "pill"} onClick={() => select(s.slug)}>{LABEL[s.slug] ?? s.slug.replace("devai-", "")}</button>)}
        </div>
        {open === "devai-playbook" && <div className="row g6"><button className={file === "SKILL.md" ? "pill on" : "pill"} onClick={() => select(open, "SKILL.md")}>Rules</button><button className={file === "PERMISSIONS.md" ? "pill on" : "pill"} onClick={() => select(open, "PERMISSIONS.md")}>Standing permissions</button></div>}
        <section className="card">
          {content.isLoading && <div className="skeleton" />}
          {content.isError && <div className="small muted">{file === "PERMISSIONS.md" ? "No permissions yet: they appear once you grant the first one." : "Could not load."}</div>}
          {content.data && draft === null && (
            <>
              {editable && <div className="row"><span className="sp" /><button className="btn sm" onClick={() => setDraft(body)}>Edit</button></div>}
              <Markdown text={body} />
            </>
          )}
          {content.data && draft !== null && (
            <div className="stack">
              <textarea className="mdedit" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Text of the section" autoFocus />
              <div className="row">
                <span className="small muted">Markdown. Every agent that has this section reads it from its next run.</span>
                <span className="sp" />
                <button className="btn" disabled={saving} onClick={() => setDraft(null)}>Cancel</button>
                <button className="btn pri" disabled={saving || draft === body} onClick={() => void save()}>Save</button>
              </div>
            </div>
          )}
          {!editable && content.data && <div className="small muted mt8">Kept by Console: permissions are granted and revoked in "Waiting for me".</div>}
        </section>
      </div>
    </Shell>
  );
}
