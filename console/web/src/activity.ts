// Readable labels for Paperclip activity log actions. Unknown actions are shown as is.
export const ACTION_LABELS: Record<string, string> = {
  "issue.created": "created an issue", "issue.updated": "updated an issue", "issue.deleted": "deleted an issue",
  "issue.comment_added": "commented on an issue", "issue.comment_deleted": "deleted a message", "issue.attachment_added": "attached a file",
  "issue.conversation_opened": "opened a chat", "issue.checked_out": "took an issue", "issue.released": "released an issue",
  "approval.created": "requested approval", "approval.approved": "approved", "approval.rejected": "rejected", "approval.revision_requested": "asked for changes",
  "agent.hire_created": "requested an agent hire", "agent.updated": "changed agent settings", "agent.paused": "paused an agent", "agent.resumed": "resumed an agent",
  "agent.budget_updated": "changed an agent budget", "agent.skills_synced": "updated agent skills", "agent.runtime_session_reset": "reset agent memory",
  "agent.permissions_updated": "changed agent permissions", "agent.files_updated": "changed agent instructions",
  "project.created": "created a project", "project.updated": "updated a project", "project.deleted": "deleted a project",
  "company.updated": "updated the company", "company.budget_updated": "changed the company budget", "company.skill_file_updated": "changed a company skill",
  "budget.policy_upserted": "changed a budget policy", "routine.run_requested": "ran a schedule", "secret.rotated": "replaced a key",
  "secret.created": "added a key", "user_secret_value.deleted": "deleted a personal key", "agent.key_created": "issued an agent key",
  "issue.thread_interaction_created": "asked a question (card)", "issue.thread_interaction_accepted": "accepted a card",
  "issue.thread_interaction_rejected": "rejected a card", "issue.thread_interaction_answered": "answered a question",
  "issue.watchdog_created": "started watching an issue", "issue.watchdog_removed": "stopped watching an issue",
  "issue.conversation_session_started": "started a new chat thread", "issue.document_created": "created a document", "issue.work_product_created": "added a result",
  "project.workspace_runtime_start": "started a preview", "project.workspace_runtime_stop": "stopped a preview", "project.workspace_runtime_restart": "restarted a preview",
  "tool_connection.archived": "disconnected a service", "tool_application.archived": "removed an app", "email_endpoint.connected": "connected a mailbox",
  "email_endpoint.remove": "disconnected a mailbox", "email.connection.created": "connected email", "company.skill_created": "added a skill",
  "company.skill_catalog_installed": "installed skills from the catalog", "company.skill_deleted": "deleted a skill",
};

// Paperclip housekeeping entries (sync, environment locks, read marks) are hidden in the log by default.
export const SERVICE_ACTIONS = new Set([
  "issue.read_marked", "issue.file_resource_list", "issue.file_resource_resolve", "issue.file_resource_content_read", "issue.inbox_archived",
  "environment.lease_acquired", "environment.lease_released", "heartbeat.invoked", "agent.skills_synced", "agent.permissions_updated",
  "agent.files_updated", "resource_membership.joined", "resource_membership.left", "resource_membership.starred",
  "issue.blockers_resolved_wake_emitted", "issue.cross_issue_influence_observed", "issue.recovery_action_resolved", "issue.execution_recovery_settled",
  "issue.thread_interaction_expired", "issue.blockers_updated", "approval.requester_wakeup_queued", "tool_connection.install_access_extended",
  "ai_connection.local_login_started", "ai_connection.local_login_cancelled", "instance.settings.experimental_updated",
]);
export const actionLabel = (a: string) => ACTION_LABELS[a] ?? a;
