import { useCallback, useEffect, useRef, useState } from "react";
import { listConversations } from "./api/client.ts";
import type { Conversation } from "./api/types.ts";
import { errorText } from "./text.ts";

export type ConversationsState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; conversations: Conversation[] };

/** The server's title for a conversation nobody has named yet (see `onTurnSaved`). */
const DEFAULT_TITLE = "New conversation";

/**
 * Put conversations created in this session in front of a fetched list, unless
 * the list already has them. "New conversation" works while the list is still
 * loading (or after it failed), so the list response can be a snapshot taken
 * before the create; without this the new conversation would vanish from the
 * sidebar while its chat stays open.
 */
function withCreated(fetched: Conversation[], created: readonly Conversation[]): Conversation[] {
  const known = new Set(fetched.map((c) => c.id));
  return [...created.filter((c) => !known.has(c.id)), ...fetched];
}

/** `conversations` with each title replaced by the one in `fetched`, if it's there. */
function withTitlesFrom(fetched: readonly Conversation[], conversations: readonly Conversation[]): Conversation[] {
  const titles = new Map(fetched.map((c) => [c.id, c.title]));
  return conversations.map((c) => ({ ...c, title: titles.get(c.id) ?? c.title }));
}

/**
 * The sidebar's conversation list: loading and retrying it, adding
 * conversations created here, and picking up the titles the server gives them.
 *
 * `onTurnSaved` can be called from a stale closure (a reply that finishes long
 * after it was sent), so everything it reads lives in refs.
 */
export function useConversations() {
  const [state, setState] = useState<ConversationsState>({ kind: "loading" });
  // Bumped by `retry` to re-run the fetch.
  const [attempt, setAttempt] = useState(0);
  // Mirror of `state` for `onTurnSaved`.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  // Conversations created in this session, newest first (see `withCreated`).
  const created = useRef<Conversation[]>([]);
  /**
   * Conversations with a turn saved in this session. A turn that lands while
   * the list is still loading can't refresh titles (there's no list yet), and
   * the list response may be a snapshot from before the conversation existed,
   * so `withCreated` re-adds it with its stale "New conversation" label (Q38).
   * The list load checks this set and fetches titles once more in that case.
   */
  const turnsSaved = useRef(new Set<string>());

  /** Refetch titles only. Silent: a failure just leaves the old labels. */
  const fetchTitles = useCallback(() => {
    listConversations()
      .then((fetched) => {
        created.current = withTitlesFrom(fetched, created.current);
        setState((s) =>
          s.kind === "ready" ? { kind: "ready", conversations: withTitlesFrom(fetched, s.conversations) } : s,
        );
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    listConversations()
      .then((fetched) => {
        if (cancelled) return;
        const conversations = withCreated(fetched, created.current);
        setState({ kind: "ready", conversations });
        if (conversations.some((c) => c.title === DEFAULT_TITLE && turnsSaved.current.has(c.id))) fetchTitles();
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ kind: "error", message: errorText(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, fetchTitles]);

  /** Load the list again after an error. */
  function retry() {
    setState({ kind: "loading" });
    setAttempt((n) => n + 1);
  }

  /** Show a conversation that was just created, whatever state the list is in. */
  function add(conversation: Conversation) {
    created.current = [conversation, ...created.current];
    setState((s) =>
      s.kind === "ready" ? { kind: "ready", conversations: [conversation, ...s.conversations] } : s,
    );
  }

  /**
   * The server names an untitled conversation after its first question (Q33),
   * so refetch titles when a turn lands in one the list still shows as untitled.
   */
  function onTurnSaved(conversationId: string) {
    turnsSaved.current.add(conversationId);
    const s = stateRef.current;
    if (s.kind !== "ready") return;
    if (s.conversations.find((c) => c.id === conversationId)?.title === DEFAULT_TITLE) fetchTitles();
  }

  return { state, retry, add, onTurnSaved };
}
