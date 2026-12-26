/**
 * Tests for the spectator live score overlay (#1493):
 * - useSpectatorWebSocket parses `currentScore` events and ignores duplicate IDs
 * - SpectatorScoreOverlay highlights the leader, animates gap changes, and
 *   remembers dismissal in localStorage per match.
 */

import React from "react";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useSpectatorWebSocket } from "@/hooks/useSpectatorWebSocket";
import { SpectatorScoreOverlay } from "@/components/match/SpectatorScoreOverlay";

jest.mock("framer-motion", () => {
  const ReactModule = require("react");
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: new Proxy(
      {},
      {
        get: (_target, tag: string) =>
          function MockMotion({
            initial: _initial,
            animate: _animate,
            exit: _exit,
            transition: _transition,
            ...rest
          }: Record<string, unknown>) {
            return ReactModule.createElement(tag, rest);
          },
      },
    ),
    useReducedMotion: () => false,
  };
});

class MockWebSocket {
  static OPEN = 1;
  static instances: MockWebSocket[] = [];
  url: string;
  readyState = MockWebSocket.OPEN;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  send = jest.fn();
  close = jest.fn();

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

const originalWebSocket = global.WebSocket;

beforeEach(() => {
  MockWebSocket.instances = [];
  (global as unknown as { WebSocket: typeof MockWebSocket }).WebSocket = MockWebSocket;
  window.localStorage.clear();
});

afterEach(() => {
  (global as unknown as { WebSocket: typeof originalWebSocket }).WebSocket = originalWebSocket;
});

describe("useSpectatorWebSocket currentScore (#1493)", () => {
  it("exposes currentScore and ignores duplicate event IDs", () => {
    const { result, unmount } = renderHook(() =>
      useSpectatorWebSocket({ matchId: "match-1" }),
    );
    const ws = MockWebSocket.instances[0];
    act(() => ws.onopen?.({}));

    act(() =>
      ws.emitMessage({
        type: "currentScore",
        id: "score-1",
        scorePlayer1: 2,
        scorePlayer2: 1,
        timestamp: 1000,
      }),
    );
    expect(result.current.currentScore).toEqual({
      id: "score-1",
      scorePlayer1: 2,
      scorePlayer2: 1,
      timestamp: 1000,
    });

    // Duplicate ID with a different payload must be ignored entirely.
    act(() =>
      ws.emitMessage({
        type: "currentScore",
        id: "score-1",
        scorePlayer1: 99,
        scorePlayer2: 0,
        timestamp: 2000,
      }),
    );
    expect(result.current.currentScore?.scorePlayer1).toBe(2);

    act(() =>
      ws.emitMessage({
        type: "currentScore",
        id: "score-2",
        scorePlayer1: 2,
        scorePlayer2: 2,
        timestamp: 3000,
      }),
    );
    expect(result.current.currentScore).toMatchObject({
      id: "score-2",
      scorePlayer1: 2,
      scorePlayer2: 2,
    });

    unmount();
  });
});

describe("SpectatorScoreOverlay (#1493)", () => {
  const baseProps = {
    matchId: "match-1",
    player1Name: "Alpha",
    player2Name: "Bravo",
  };

  it("highlights the leading player", () => {
    render(<SpectatorScoreOverlay {...baseProps} score1={3} score2={1} />);
    expect(screen.getByTestId("score-player-1")).toHaveAttribute("data-leading", "true");
    expect(screen.getByTestId("score-player-2")).toHaveAttribute("data-leading", "false");
  });

  it("shows an animated delta when the gap changes", () => {
    const { rerender } = render(
      <SpectatorScoreOverlay {...baseProps} score1={3} score2={1} />,
    );
    expect(screen.queryByTestId("score-delta")).not.toBeInTheDocument();

    rerender(<SpectatorScoreOverlay {...baseProps} score1={3} score2={2} />);
    expect(screen.getByTestId("score-delta")).toHaveTextContent("-1");
  });

  it("dismisses and remembers the dismissal in localStorage per match", () => {
    const { unmount } = render(
      <SpectatorScoreOverlay {...baseProps} score1={1} score2={0} />,
    );
    fireEvent.click(screen.getByTestId("spectator-score-overlay-dismiss"));
    expect(screen.queryByTestId("spectator-score-overlay")).not.toBeInTheDocument();
    expect(
      window.localStorage.getItem("arenax:spectator-score-overlay-dismissed:match-1"),
    ).toBe("1");
    unmount();

    render(<SpectatorScoreOverlay {...baseProps} score1={1} score2={0} />);
    expect(screen.getByTestId("spectator-score-overlay-show")).toBeInTheDocument();

    // A different match is unaffected.
    render(
      <SpectatorScoreOverlay
        {...baseProps}
        matchId="match-2"
        score1={1}
        score2={0}
      />,
    );
    expect(screen.getByTestId("spectator-score-overlay")).toBeInTheDocument();
  });
});
