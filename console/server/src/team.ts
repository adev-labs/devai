import type { Hono } from "hono";
import { CLAUDE_SECRET, modelPatch, readCatalog, type AgentLike } from "./connections.js";
import type { NativeSearch } from "./search.js";
import { joinRules, splitRules } from "./features.js";
import type { Paperclip } from "./paperclip.js";

// Hiring and removing agents from Console. A new agent starts from an existing one as a template: it takes the
// template's skills, permissions, schedule and the company rules, gets its own role text and model, and is
// approved by the board at once (the board is the one hiring).

export const AGENT_ROLES = ["engineer", "designer", "qa", "researcher", "security", "devops", "pm", "cmo", "cfo", "general"] as const;

interface FullAgent extends AgentLike {
  title?: string | null; icon?: string | null; reportsTo?: string | null; capabilities?: string | null;
  runtimeConfig?: Record<string, unknown> | null; permissions?: Record<string, unknown> | null; budgetMonthlyCents?: number;
}
export interface HireInput { name: string; title: string; role: string; reportsTo: string | null; templateId: string; roleText: string; model: string; level: string | null; budgetCents: number }

export class HireError extends Error {}

export function validateHire(b: Partial<HireInput>, existingNames: string[]): HireInput {
  const name = String(b.name ?? "").trim();
  if (!name || name.length > 60) throw new HireError("enter a name up to 60 characters");
  if (existingNames.some((n) => n.toLowerCase() === name.toLowerCase())) throw new HireError(`an agent named ${name} already exists`);
  const role = AGENT_ROLES.includes(b.role as (typeof AGENT_ROLES)[number]) ? (b.role as string) : "general";
  const roleText = String(b.roleText ?? "").trim();
  if (roleText.length < 40) throw new HireError("describe the role in a few sentences: what the agent does and what it delivers");
  const budget = Math.round(Number(b.budgetCents ?? 300));
  if (!Number.isFinite(budget) || budget < 0) throw new HireError("the budget must be a positive number");
  if (!b.templateId || !b.model) throw new HireError("choose a template agent and a model");
  return { name, title: String(b.title ?? "").trim() || name, role, reportsTo: b.reportsTo || null, templateId: b.templateId, roleText, model: b.model, level: b.level ?? null, budgetCents: budget };
}

export function registerTeam(app: Hono, d: { paperclip: Paperclip; companyId: () => Promise<string>; catalogFile: string; search?: () => NativeSearch }) {
  const agents = async () => {
    const cid = await d.companyId();
    return (await d.paperclip.json<FullAgent[]>("GET", `/companies/${cid}/agents`)).filter((a) => a.status !== "terminated");
  };

  app.post("/api/agents", async (c) => {
    try {
      const cid = await d.companyId();
      const list = await agents();
      const input = validateHire((await c.req.json().catch(() => ({}))) as Partial<HireInput>, list.map((a) => a.name));
      const template = list.find((a) => a.id === input.templateId);
      if (!template) throw new HireError("the template agent was not found");
      if (input.reportsTo && !list.some((a) => a.id === input.reportsTo)) throw new HireError("the manager was not found");
      const m = readCatalog(d.catalogFile).models[input.model];
      if (!m) throw new HireError("the model is not available; refresh the model list");
      const secrets = await d.paperclip.json<{ id: string; key: string }[] | { items: { id: string; key: string }[] }>("GET", `/companies/${cid}/secrets`);
      const claudeId = (Array.isArray(secrets) ? secrets : secrets.items).find((s) => s.key === CLAUDE_SECRET)?.id ?? null;
      // The template's engine settings without its keys: access to GitHub and other services is granted separately.
      const base: AgentLike = { ...template, adapterConfig: { ...(template.adapterConfig ?? {}), env: {} } };
      const patch = modelPatch(base, { model: input.model, adapter: m.adapter, level: input.level }, claudeId, d.search?.()) as { adapterType?: string; adapterConfig: Record<string, unknown> };
      const adapterType = patch.adapterType ?? template.adapterType;
      const adapterConfig = patch.adapterType ? patch.adapterConfig : { ...(template.adapterConfig ?? {}), ...patch.adapterConfig };
      // Paths of the template's own instructions and its skill selection are per agent: the hire sets its own.
      for (const k of ["instructionsFilePath", "instructionsBundleMode", "instructionsRootPath", "instructionsEntryFile", "paperclipSkillSync"]) delete adapterConfig[k];
      const [skills, rules] = await Promise.all([
        d.paperclip.json<{ desiredSkills?: string[] }>("GET", `/agents/${template.id}/skills`).catch(() => ({ desiredSkills: [] })),
        d.paperclip.json<{ content: string }>("GET", `/agents/${template.id}/instructions-bundle/file?path=AGENTS.md`).catch(() => null),
      ]);
      const company = rules ? splitRules(rules.content).company : "";
      const hire = await d.paperclip.json<{ agent?: { id: string }; id?: string; approval?: { id: string; status: string } }>("POST", `/companies/${cid}/agent-hires`, {
        name: input.name, role: input.role, title: input.title, icon: template.icon ?? "bot", reportsTo: input.reportsTo,
        capabilities: input.roleText.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.slice(0, 300) ?? input.title,
        adapterType, adapterConfig, runtimeConfig: template.runtimeConfig ?? {},
        budgetMonthlyCents: m.subscription ? 0 : input.budgetCents,
        permissions: { ...(template.permissions ?? {}), canCreateAgents: false },
        desiredSkills: skills.desiredSkills ?? [],
        instructionsBundle: { entryFile: "AGENTS.md", files: { "AGENTS.md": joinRules(company, input.roleText) } },
      });
      const id = hire.agent?.id ?? hire.id;
      if (hire.approval?.id && hire.approval.status !== "approved") {
        await d.paperclip.json("POST", `/approvals/${hire.approval.id}/approve`, { decisionNote: "Hired by the board in Console." });
      }
      return c.json({ id });
    } catch (e) {
      return c.json({ error: (e as Error).message }, e instanceof HireError ? 422 : 500);
    }
  });

  app.post("/api/agents/:id/remove", async (c) => {
    const id = c.req.param("id");
    const list = await agents();
    const a = list.find((x) => x.id === id);
    if (!a) return c.json({ error: "agent not found" }, 404);
    if (a.role === "ceo") return c.json({ error: "the CEO leads the company and cannot be removed" }, 422);
    const reports = list.filter((x) => x.reportsTo === id);
    // Direct reports move up to the removed agent's manager, so nobody is left without one.
    for (const r of reports) await d.paperclip.json("PATCH", `/agents/${r.id}`, { reportsTo: a.reportsTo ?? null });
    await d.paperclip.json("POST", `/agents/${id}/terminate`, {});
    return c.json({ ok: true, reassigned: reports.map((r) => r.name) });
  });
}
