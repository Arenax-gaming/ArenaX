import {
  blockedWord,
  directRoom,
  loadHistory,
  namedRoom,
  parseChatEvent,
  remember,
  tournamentRoom,
} from "@/lib/inAppChat";

describe("in-app chat", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("builds tournament rooms and order-independent direct rooms", () => {
    expect(tournamentRoom("t1")).toBe("tournament:t1");
    expect(directRoom("b", "a")).toBe(directRoom("a", "b"));
    expect(directRoom("b", "a")).toBe("dm:a:b");
    expect(namedRoom("party-session")).toBe("room:party-session");
  });

  it("blocks profanity as a whole word and keeps clean text", () => {
    expect(blockedWord("what the fuck")).toBe("fuck");
    expect(blockedWord("CLASS assignment")).toBeNull();
  });

  it("persists history and ignores a message for another room", () => {
    const room = directRoom("me", "friend");
    remember({
      id: "1",
      roomId: room,
      senderId: "me",
      body: "hello",
      createdAt: "2026-10-15T00:00:00.000Z",
    });
    expect(loadHistory(room).map((line) => line.body)).toEqual(["hello"]);

    const foreign = parseChatEvent(
      JSON.stringify({
        event: {
          type: "chat_message",
          room_id: "tournament:other",
          message_id: "9",
          sender_id: "x",
          body: "nope",
          timestamp: "2026-10-15T00:00:00.000Z",
        },
      }),
      room,
    );
    expect(foreign).toBeNull();

    const mine = parseChatEvent(
      JSON.stringify({
        event: {
          type: "chat_message",
          room_id: room,
          message_id: "2",
          sender_id: "friend",
          body: "hi",
          timestamp: "2026-10-15T00:00:01.000Z",
        },
      }),
      room,
    );
    expect(mine?.body).toBe("hi");
  });
});

describe("chat history paging (#1498)", () => {
  const line = (id: string) => ({ id, roomId: "room:community", senderId: "u", body: id, createdAt: "" });
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("requests the newest page, then pages backwards with a before cursor", async () => {
    const { fetchChatHistory } = await import("@/lib/inAppChat");
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "a", room_id: "room:community", sender_id: "u1", body: "hi", created_at: "t" }] }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const page = await fetchChatHistory({ roomId: "room:community", limit: 50 });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/chat/history?room=room%3Acommunity&limit=50");
    expect(page).toEqual({
      lines: [{ id: "a", roomId: "room:community", senderId: "u1", body: "hi", createdAt: "t" }],
      hasMore: false,
    });

    await fetchChatHistory({ roomId: "room:community", before: "a", limit: 50 });
    expect(fetchMock.mock.calls[1][0]).toBe("/api/chat/history?room=room%3Acommunity&limit=50&before=a");
  });

  it("reports more history when a full page comes back, and throws on an HTTP error", async () => {
    const { fetchChatHistory } = await import("@/lib/inAppChat");
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "a", body: "1" }, { id: "b", body: "2" }] }),
    })) as unknown as typeof fetch;
    expect((await fetchChatHistory({ roomId: "room:x", limit: 2 })).hasMore).toBe(true);

    global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch;
    await expect(fetchChatHistory({ roomId: "room:x" })).rejects.toThrow("500");
  });

  it("prependOlder keeps order and drops duplicates", async () => {
    const { prependOlder } = await import("@/lib/inAppChat");
    const current = [line("c"), line("d")];
    expect(prependOlder(current, [line("a"), line("b"), line("c")]).map((l) => l.id)).toEqual(["a", "b", "c", "d"]);
    expect(prependOlder(current, [line("c")])).toBe(current);
  });
});
