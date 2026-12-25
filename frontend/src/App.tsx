import { useState } from "react";
import { createConversation, getTree } from "./api/client.ts";
import type { Conversation, Message, TreeNode } from "./api/types.ts";
import BranchNav from "./components/BranchNav.tsx";
import ChatView from "./components/ChatView.tsx";
import ErrorNotice from "./components/ErrorNotice.tsx";
import TreeSidebar from "./components/TreeSidebar.tsx";
import { errorText } from "./text.ts";
import { latestNode } from "./tree.ts";
import { useConversations } from "./useConversations.ts";

/**
 * Pick where to resume a conversation: its most recently created node.
 * The tree sidebar lets the user choose any other node.
 */
async function latestNodeId(conversation: Conversation): Promise<string | null> {
  const tree = await getTree(conversation.id);
  return latestNode(tree.nodes)?.id ?? conversation.root_message_id;
}

export default function App() {
  const conversations = useConversations();
  const [activeConversation, setActiveConversation] = useState<string | null>(null);
  const [activeLeaf, setActiveLeaf] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Which action is in flight, so its button can show progress and not double-fire.
  const [busy, setBusy] = useState<{ kind: "creating" } | { kind: "opening"; id: string } | null>(null);
  // Latest `/tree` the sidebar fetched, tagged with its conversation so a stale one is never used.
  const [tree, setTree] = useState<{ conversationId: string; nodes: TreeNode[] } | null>(null);
  /**
   * Counts turns persisted per conversation: replies, and questions whose
   * reply failed (Q35, the question is still a new tree node). A reply that finishes after the
   * user switched branch or conversation never becomes the active leaf, so the
   * sidebar wouldn't notice it; bumping this makes it refetch the tree. Keyed by
   * conversation so a background reply in another conversation doesn't refetch
   * the open one. (The callback may be a stale closure from when the send started,
   * so it only uses the functional state update.)
   */
  const [replyCounts, setReplyCounts] = useState<Readonly<Record<string, number>>>({});

  // Any saved turn: an assistant reply, or a question whose reply failed (Q35).
  const onTurnPersisted = (m: Message) => {
    setReplyCounts((c) => ({ ...c, [m.conversation_id]: (c[m.conversation_id] ?? 0) + 1 }));
    conversations.onTurnSaved(m.conversation_id);
  };

  async function openConversation(c: Conversation) {
    if (busy) return;
    setActionError(null);
    setBusy({ kind: "opening", id: c.id });
    try {
      const leaf = await latestNodeId(c);
      setActiveConversation(c.id);
      setActiveLeaf(leaf);
    } catch (err) {
      setActionError(`Couldn't open "${c.title}": ${errorText(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function newConversation() {
    if (busy) return;
    setActionError(null);
    setBusy({ kind: "creating" });
    try {
      const c = await createConversation();
      conversations.add(c);
      setActiveConversation(c.id);
      setActiveLeaf(c.root_message_id);
    } catch (err) {
      setActionError(`Couldn't create a conversation: ${errorText(err)}`);
    } finally {
      setBusy(null);
    }
  }

  const { state } = conversations;
  return (
    <div className="app">
      <header>
        <h1>Branch Chat</h1>
      </header>
      <aside>
        <button type="button" onClick={() => void newConversation()} disabled={busy !== null}>
          {busy?.kind === "creating" ? "Creating…" : "New conversation"}
        </button>
        {state.kind === "loading" && <p role="status">Loading conversations…</p>}
        {state.kind === "error" && (
          <ErrorNotice
            title="Couldn't load conversations"
            message={state.message}
            onRetry={conversations.retry}
          />
        )}
        {state.kind === "ready" &&
          (state.conversations.length === 0 ? (
            <div className="empty">
              <p>No conversations yet.</p>
              <p>Start one with “New conversation”.</p>
            </div>
          ) : (
            <ul aria-label="Conversations">
              {state.conversations.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    aria-current={c.id === activeConversation ? "true" : undefined}
                    aria-busy={busy?.kind === "opening" && busy.id === c.id ? true : undefined}
                    disabled={busy !== null}
                    onClick={() => void openConversation(c)}
                  >
                    {c.title}
                  </button>
                </li>
              ))}
            </ul>
          ))}
        {busy?.kind === "opening" && <p role="status">Opening conversation…</p>}
        {actionError && (
          <div role="alert" className="error-notice">
            <p>{actionError}</p>
            <button type="button" onClick={() => setActionError(null)}>
              Dismiss
            </button>
          </div>
        )}
        {activeConversation && (
          <nav aria-label="Branches">
            <TreeSidebar
              conversationId={activeConversation}
              activeLeaf={activeLeaf}
              onSelect={setActiveLeaf}
              refreshKey={replyCounts[activeConversation] ?? 0}
              onTreeChange={(nodes) => setTree({ conversationId: activeConversation, nodes })}
            />
          </nav>
        )}
      </aside>
      <main>
        {activeLeaf && tree && tree.conversationId === activeConversation && (
          <BranchNav key={activeLeaf} nodes={tree.nodes} activeLeaf={activeLeaf} onSelect={setActiveLeaf} />
        )}
        {activeLeaf ? (
          <ChatView
            leafId={activeLeaf}
            onLeafChange={setActiveLeaf}
            onReplyPersisted={onTurnPersisted}
            onQuestionPersisted={onTurnPersisted}
          />
        ) : (
          <p>Pick a conversation or start a new one.</p>
        )}
      </main>
    </div>
  );
}
