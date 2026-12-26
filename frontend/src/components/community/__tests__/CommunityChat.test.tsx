import { act, render, screen, waitFor } from "@testing-library/react";
import { CommunityChat } from "@/components/community/CommunityChat";
import type { ChatHistoryPage, ChatLine } from "@/lib/inAppChat";

// ── IntersectionObserver double: tests decide when the top sentinel is visible.
type IOCallback = (entries: Array<{ isIntersecting: boolean }>) => void;
const observers = new Set<IOCallback>();
class FakeIntersectionObserver {
  private readonly callback: IOCallback;
  constructor(callback: IOCallback) {
    this.callback = callback;
  }
  observe() {
    observers.add(this.callback);
  }
  disconnect() {
    observers.delete(this.callback);
  }
  unobserve() {}
  takeRecords() {
    return [];
  }
}
const scrollToTop = () => {
  act(() => {
    for (const callback of [...observers]) callback([{ isIntersecting: true }]);
  });
};

// ── Scroll geometry double: jsdom has no layout, so every rendered message is 20px tall.
const ROW = 20;
const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
const originalTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.querySelectorAll("[data-message-id]").length * ROW;
    },
  });
  Object.defineProperty(Element.prototype, "scrollTop", {
    configurable: true,
    get(this: Element & { __top?: number }) {
      return this.__top ?? 0;
    },
    set(this: Element & { __top?: number }, value: number) {
      this.__top = value;
    },
  });
});
afterAll(() => {
  if (originalHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", originalHeight);
  if (originalTop) Object.defineProperty(Element.prototype, "scrollTop", originalTop);
});

beforeEach(() => {
  observers.clear();
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersectionObserver;
});

// ── A room with `total` messages, ids m0 (oldest) … m{total-1} (newest).
const line = (i: number): ChatLine => ({
  id: `m${i}`,
  roomId: "room:community",
  senderId: "u1",
  body: `message ${i}`,
  createdAt: new Date(2026, 0, 1, 0, 0, i).toISOString(),
});
function serverWith(total: number) {
  const all = Array.from({ length: total }, (_, i) => line(i));
  return jest.fn(async ({ before, limit = 50 }: { roomId: string; before?: string; limit?: number }): Promise<ChatHistoryPage> => {
    const end = before ? all.findIndex((l) => l.id === before) : all.length;
    const lines = all.slice(Math.max(0, end - limit), end);
    return { lines, hasMore: lines.length >= limit };
  });
}

const rendered = () =>
  Array.from(document.querySelectorAll("[data-message-id]")).map((el) => el.getAttribute("data-message-id"));
const scroller = () => screen.getByTestId("community-chat-scroll");

describe("CommunityChat reverse infinite scroll (#1498)", () => {
  it("loads only the 50 most recent messages on mount", async () => {
    const loadHistory = serverWith(120);
    render(<CommunityChat loadHistory={loadHistory} />);

    await waitFor(() => expect(rendered()).toHaveLength(50));
    expect(loadHistory).toHaveBeenCalledTimes(1);
    expect(loadHistory).toHaveBeenCalledWith({ roomId: "room:community", limit: 50 });
    expect(rendered()[0]).toBe("m70");
    expect(rendered()[49]).toBe("m119");
    // Opened at the newest message.
    expect(scroller().scrollTop).toBe(50 * ROW);
  });

  it("loads the previous 50 messages when scrolled to the top", async () => {
    const loadHistory = serverWith(120);
    render(<CommunityChat loadHistory={loadHistory} />);
    await waitFor(() => expect(rendered()).toHaveLength(50));

    scrollToTop();

    await waitFor(() => expect(rendered()).toHaveLength(100));
    expect(loadHistory).toHaveBeenLastCalledWith({ roomId: "room:community", before: "m70", limit: 50 });
    expect(rendered()[0]).toBe("m20");
    expect(rendered()[99]).toBe("m119");
  });

  it("keeps the scroll position when older messages are prepended", async () => {
    const loadHistory = serverWith(120);
    render(<CommunityChat loadHistory={loadHistory} />);
    await waitFor(() => expect(rendered()).toHaveLength(50));

    // The reader has scrolled to near the top.
    scroller().scrollTop = 10;
    scrollToTop();
    await waitFor(() => expect(rendered()).toHaveLength(100));

    // 50 rows were added above, so the same message stays under the reader.
    expect(scroller().scrollTop).toBe(10 + 50 * ROW);
  });

  it("shows a spinner at the top while older messages are fetching", async () => {
    const loadHistory = serverWith(120);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = jest.fn(async (input: { roomId: string; before?: string; limit?: number }) => {
      if (input.before) await gate;
      return loadHistory(input);
    });
    render(<CommunityChat loadHistory={slow} />);
    await waitFor(() => expect(rendered()).toHaveLength(50));
    expect(screen.queryByText("Loading older messages…")).not.toBeInTheDocument();

    scrollToTop();

    const spinner = await screen.findByText("Loading older messages…");
    // The spinner sits above the first message.
    const first = document.querySelector("[data-message-id]")!;
    expect(spinner.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await act(async () => {
      release();
    });
    await waitFor(() => expect(screen.queryByText("Loading older messages…")).not.toBeInTheDocument());
  });

  it("never renders a message twice across repeated scroll-to-top events", async () => {
    const loadHistory = serverWith(120);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = jest.fn(async (input: { roomId: string; before?: string; limit?: number }) => {
      if (input.before === "m70") await gate;
      return loadHistory(input);
    });
    render(<CommunityChat loadHistory={slow} />);
    await waitFor(() => expect(rendered()).toHaveLength(50));

    // Several intersections while the first older page is in flight: one request.
    scrollToTop();
    scrollToTop();
    scrollToTop();
    expect(slow.mock.calls.filter(([input]) => input.before)).toHaveLength(1);
    await act(async () => {
      release();
    });
    await waitFor(() => expect(rendered()).toHaveLength(100));

    // Keep scrolling up until the start of history.
    scrollToTop();
    await waitFor(() => expect(rendered()).toHaveLength(120));
    scrollToTop();

    const ids = rendered();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe("m0");
    expect(screen.getByText("Start of the conversation")).toBeInTheDocument();
  });

  it("drops messages an overlapping page repeats", async () => {
    const first: ChatHistoryPage = { lines: [line(3), line(4)], hasMore: true };
    const overlapping: ChatHistoryPage = { lines: [line(1), line(2), line(3)], hasMore: false };
    const loadHistory = jest.fn(async ({ before }: { roomId: string; before?: string }) => (before ? overlapping : first));
    render(<CommunityChat loadHistory={loadHistory} pageSize={2} />);
    await waitFor(() => expect(rendered()).toEqual(["m3", "m4"]));

    scrollToTop();

    await waitFor(() => expect(rendered()).toEqual(["m1", "m2", "m3", "m4"]));
  });
});
