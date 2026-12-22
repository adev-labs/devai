import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo, type MouseEvent } from "react";
import { useNavigate } from "react-router-dom";

marked.setOptions({ gfm: true, breaks: true });

// Paperclip mention links (agent://, project://) are shown as labels, not links.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    const href = node.getAttribute("href") ?? "";
    // By Paperclip convention agents link issues as /DEV/issues/DEV-2; in Console that is the issue page.
    const issue = href.match(/^\/[A-Za-z]+\/issues\/([A-Za-z]+-\d+)/);
    if (/^(agent|project|user|skill|routine|pipeline):\/\//.test(href)) {
      node.removeAttribute("href");
      node.setAttribute("class", "mention");
    } else if (issue) {
      node.setAttribute("href", `/tasks/${issue[1]}`);
    } else if (href.startsWith("/")) {
      // internal link: same tab
    } else {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  }
});

// Agent text is untrusted data: Markdown → HTML → DOMPurify (no style, scripts or iframes).
export function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(
    () =>
      DOMPurify.sanitize(marked.parse(text, { async: false }) as string, {
        FORBID_ATTR: ["style"],
        FORBID_TAGS: ["style", "iframe", "form", "input", "img"],
        ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|agent|project|user|skill|routine|pipeline):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
      }),
    [text],
  );
  const nav = useNavigate();
  // Internal links navigate without a page reload.
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest("a");
    const href = a?.getAttribute("href");
    if (!a || !href || !href.startsWith("/") || href.startsWith("//") || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    nav(href);
  };
  return <div className={className ? `md ${className}` : "md"} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}
