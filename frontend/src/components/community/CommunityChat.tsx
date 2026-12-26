"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2, MessageSquare } from "lucide-react";
import { useInfiniteScrollSentinel } from "@/hooks/useInfiniteScrollSentinel";
import {
  CHAT_HISTORY_PAGE_SIZE,
  blockedWord,
  fetchChatHistory,
  namedRoom,
  postChatMessage,
  prependOlder,
  type ChatLine,
} from "@/lib/inAppChat";

export interface CommunityChatProps {
  /** Room slug; the chat reads and writes `room:{slug}`. */
  room?: string;
  /** Messages per history request. */
  pageSize?: number;
  /** Injected for tests; defaults to the `/api/chat/history` client. */
  loadHistory?: typeof fetchChatHistory;
  /** Injected for tests; defaults to the `/api/chat/messages` client. */
  sendMessage?: typeof postChatMessage;
}

/**
 * Community chat with reverse infinite scroll (issue #1498).
 *
 * Only the newest page is fetched on mount. A sentinel at the top of the list
 * loads the previous page when the reader scrolls up, and the scroll offset is
 * restored after the older messages are prepended so the view does not jump.
 */
export function CommunityChat({
  room = "community",
  pageSize = CHAT_HISTORY_PAGE_SIZE,
  loadHistory = fetchChatHistory,
  sendMessage = postChatMessage,
}: CommunityChatProps) {
  const roomId = namedRoom(room);
  const [messages, setMessages] = useState<ChatLine[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  // The scroll container doubles as the sentinel's observer root, so it is held
  // in state: the observer is created once the element exists.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [ready, setReady] = useState(false);

  const messagesRef = useRef<ChatLine[]>([]);
  messagesRef.current = messages;
  // Scroll geometry captured just before older messages are prepended.
  const anchorRef = useRef<{ height: number; top: number } | null>(null);
  const stickToBottomRef = useRef(true);

  // Initial load: the newest page only.
  useEffect(() => {
    let cancelled = false;
    setInitialLoading(true);
    setReady(false);
    stickToBottomRef.current = true;
    loadHistory({ roomId, limit: pageSize })
      .then((page) => {
        if (cancelled) return;
        setMessages(page.lines);
        setHasMore(page.hasMore);
        setError(null);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load chat history.");
      })
      .finally(() => {
        if (!cancelled) setInitialLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [roomId, pageSize, loadHistory]);

  const loadOlder = useCallback(async () => {
    const oldest = messagesRef.current[0];
    if (!oldest) return;
    setLoadingOlder(true);
    try {
      const page = await loadHistory({ roomId, before: oldest.id, limit: pageSize });
      const merged = prependOlder(messagesRef.current, page.lines);
      if (merged === messagesRef.current) {
        // Nothing new came back: stop asking instead of looping on the same page.
        setHasMore(false);
        return;
      }
      if (container) {
        anchorRef.current = { height: container.scrollHeight, top: container.scrollTop };
      }
      setMessages(merged);
      setHasMore(page.hasMore);
    } catch {
      setError("Could not load older messages.");
    } finally {
      setLoadingOlder(false);
    }
  }, [container, loadHistory, pageSize, roomId]);

  // Keep the reader's place after a prepend, or pin to the newest message.
  useLayoutEffect(() => {
    if (!container) return;
    const anchor = anchorRef.current;
    if (anchor) {
      container.scrollTop = container.scrollHeight - anchor.height + anchor.top;
      anchorRef.current = null;
    } else if (stickToBottomRef.current) {
      container.scrollTop = container.scrollHeight;
    }
    if (!initialLoading && !ready) {
      stickToBottomRef.current = false;
      setReady(true);
    }
  }, [messages, container, initialLoading, ready]);

  const handleLoadMore = useCallback(() => {
    void loadOlder();
  }, [loadOlder]);

  const { sentinelRef } = useInfiniteScrollSentinel({
    onLoadMore: handleLoadMore,
    hasMore,
    isLoading: loadingOlder,
    itemCount: messages.length,
    // Wait until the first page is pinned to the bottom; otherwise the top
    // sentinel is visible on mount and would load a second page immediately.
    enabled: ready && !initialLoading,
    root: container,
    rootMargin: "100px 0px 0px 0px",
  });

  const handleSend = async () => {
    const content = draft.trim();
    if (!content) return;
    const blocked = blockedWord(content);
    if (blocked) {
      setError(`That message was blocked (${blocked}).`);
      return;
    }
    setError(null);
    setDraft("");
    const saved = await sendMessage({ content, roomId }).catch(() => null);
    if (!saved) {
      setError("Message could not be sent.");
      return;
    }
    stickToBottomRef.current = true;
    setMessages((prev) => (prev.some((line) => line.id === saved.id) ? prev : [...prev, saved]));
  };

  return (
    <section
      aria-label="Community chat"
      className="flex flex-col h-[480px] rounded-lg border border-border bg-surface/50 overflow-hidden"
    >
      <header className="flex items-center gap-2 p-4 border-b border-border">
        <MessageSquare className="w-5 h-5" aria-hidden="true" />
        <h2 className="text-lg font-bold text-white">Community chat</h2>
      </header>

      <div
        ref={setContainer}
        data-testid="community-chat-scroll"
        className="flex-1 overflow-y-auto p-4 space-y-3"
        role="log"
        aria-live="polite"
        aria-busy={initialLoading || loadingOlder}
      >
        <div ref={sentinelRef} data-testid="community-chat-top-sentinel" />
        {loadingOlder && (
          <div role="status" className="flex justify-center py-2 text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span className="sr-only">Loading older messages…</span>
          </div>
        )}
        {!hasMore && !initialLoading && messages.length > 0 && (
          <p className="text-center text-xs text-muted-foreground">Start of the conversation</p>
        )}
        {initialLoading ? (
          <div role="status" className="flex justify-center py-8 text-muted-foreground">
            <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
            <span className="sr-only">Loading chat…</span>
          </div>
        ) : messages.length === 0 ? (
          <p className="text-center text-sm text-muted-foreground">No messages yet. Say hello!</p>
        ) : (
          messages.map((line) => (
            <p key={line.id} data-message-id={line.id} className="text-sm text-white break-words">
              {line.body}
            </p>
          ))
        )}
        {error && <p className="text-sm text-red-300">{error}</p>}
      </div>

      <div className="p-4 border-t border-border flex gap-2">
        <input
          type="text"
          aria-label="Message"
          placeholder="Type a message..."
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleSend();
          }}
          className="flex-1 bg-surface-raised border border-gray-600 rounded-lg px-4 py-2 text-white placeholder-gray-400 focus:outline-none focus:border-primary"
        />
        <button
          type="button"
          onClick={() => void handleSend()}
          disabled={!draft.trim()}
          className="bg-primary/90 hover:bg-blue-700 disabled:bg-gray-600 text-white px-4 py-2 rounded-lg font-medium transition-colors"
        >
          Send
        </button>
      </div>
    </section>
  );
}

export default CommunityChat;
