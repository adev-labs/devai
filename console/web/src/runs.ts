/** A failed run in words the board can act on; the raw error stays in the expanded run. */
export function explainRunError(error: string | null, status: string, code?: string | null): string {
  const e = error ?? "";
  if (code === "refresh_token_invalidated" || /no Codex credentials/i.test(e)) return "The ChatGPT sign-in is missing or expired. Connect ChatGPT again in Settings → Models and accounts.";
  if (/\bKilled\b|SIGKILL|out of memory|exit code 137/i.test(e)) return "The agent's process was stopped by the system, most often because the computer ran out of memory. Retry; if it repeats, close other apps or give DevAI more memory (README → Limitations).";
  if (status === "timed_out" || /timed? ?out/i.test(e)) return "The run hit the agent's time limit. It continues on the next run; a stronger model or a smaller issue helps.";
  if (/(401|403|unauthori[sz]ed|invalid.*(api.?key|x-api-key|token)|authentication|not logged in|oauth)/i.test(e)) return "The model provider rejected the credentials. Check the key or the subscription in Settings → Models and accounts.";
  if (/(429|rate.?limit|quota|insufficient|credit|billing|usage limit)/i.test(e)) return "The provider's limit or balance is exhausted. Wait, top up, or move the agent to another model.";
  if (/(unexpected server error|overloaded|5\d\d|unavailable|ECONN|network)/i.test(e)) return "The model provider returned an error. Retry later or pick another model in the agent's settings.";
  if (e) return e.slice(0, 200);
  if (code === "adapter_failed") return "The agent's model stopped with an error, usually at the provider. Open the run for details; if it repeats, pick another model in the agent's settings.";
  return "The run failed. Open it to see the steps.";
}
