import type { Message, Note } from "../api/types.ts";
import Markdown from "./Markdown.tsx";

interface BubbleProps {
  id?: string;
  role: Message["role"];
  content: string;
  quote?: string | null;
  notes?: Note[] | undefined;
  streaming?: boolean;
  /** Set when text in this message is highlighted: shows the "Ask about this" button. */
  onAsk?: () => void;
}

/**
 * One turn: its quoted excerpt, its text, and any merge notes pinned to it.
 * `data-message-id` / `data-role` are what `selectionInMessage` reads.
 */
export default function MessageBubble({ id, role, content, quote, notes, streaming = false, onAsk }: BubbleProps) {
  return (
    <li
      className={`message message-${role}`}
      data-role={role}
      data-message-id={id}
      aria-busy={streaming || undefined}
    >
      {quote && <blockquote className="quote">{quote}</blockquote>}
      {role === "user" ? (
        // User turns are shown as typed: plain text, line breaks kept.
        <div className="content plain" style={{ whiteSpace: "pre-wrap" }}>
          {content}
        </div>
      ) : (
        <div className="content markdown">{content ? <Markdown text={content} /> : streaming ? "…" : ""}</div>
      )}
      {onAsk && (
        // preventDefault on mousedown keeps the highlight while the click lands.
        <button type="button" className="ask" onMouseDown={(e) => e.preventDefault()} onClick={onAsk}>
          Ask about this
        </button>
      )}
      {notes?.map((n) => (
        // Outside `.content`, so highlighting a note never offers "Ask about this".
        <aside key={n.id} className="note" aria-label="Merged note">
          <span className="note-label">Merged from a side branch</span>
          <div className="note-body markdown">
            <Markdown text={n.content} />
          </div>
        </aside>
      ))}
    </li>
  );
}
