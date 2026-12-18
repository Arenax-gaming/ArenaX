"use client";

/**
 * MatchQueueView — matchmaking queue / live match with a leave guard (#1320).
 *
 * While `status` is "queueing" or "in-match":
 *  - closing or reloading the tab triggers the browser's `beforeunload` prompt;
 *  - in-app links and Back/Forward open a ConfirmDialog explaining the
 *    consequence (losing the queue spot, or forfeiting the match);
 *  - the in-page "Cancel Matchmaking" button asks first, too.
 *
 * When the match ends naturally (`status === "ended"`) or a match is found,
 * the guard switches off, so the move to the lobby/results never asks.
 *
 * When a match is found and `voiceChatEnabled` is set (#1564), the lobby
 * shows the microphone permission step (`VoiceChatPermissionGate`) before
 * rendering `children`, so the player sees Granted/Denied/Pending and any
 * recovery instructions instead of an unexplained browser prompt.
 */

import { useCallback, useState } from "react";
import MatchmakingQueue from "@/components/game/MatchmakingQueue";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useNavigationGuard } from "@/hooks/useNavigationGuard";
import { VoiceChatPermissionGate } from "@/components/match/VoiceChatPermissionGate";
import {
  formatQueueDuration,
  useAnimatedNumber,
  useQueueSearchStatus,
  type VoiceChatPermissionStatus,
} from "@/hooks/useMatches";
import { useQueueStatsWebSocket } from "@/hooks/useMatchWebSocket";

/** Live queue depth / position / ETA fed by `queue:stats` WebSocket events (#1706). */
export function QueueStatsPanel({ gameMode, active }: { gameMode: string; active: boolean }) {
  const { stats, isConnected, isReconnecting } = useQueueStatsWebSocket({
    gameMode,
    enabled: active,
  });
  const eta = stats ? stats.averageWaitSeconds : null;
  const animatedEta = useAnimatedNumber(eta ?? 0);
  const { elapsedSeconds, stillSearching } = useQueueSearchStatus(eta, active);

  return (
    <div
      className="mb-4 rounded-lg border border-border bg-surface/50 p-4 text-sm"
      aria-live="polite"
      data-testid="queue-stats"
    >
      {isReconnecting || (!isConnected && stats) ? (
        <p className="text-warning font-medium" role="status">
          Reconnecting...
        </p>
      ) : !stats ? (
        <p className="text-muted-foreground">Connecting to queue...</p>
      ) : null}

      {stats && (
        <dl className="grid grid-cols-3 gap-3 text-center mt-1">
          <div>
            <dt className="text-xs text-muted-foreground">Searching</dt>
            <dd className="text-lg font-semibold">
              {stats.playersSearching} {stats.playersSearching === 1 ? "player" : "players"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Your position</dt>
            <dd className="text-lg font-semibold">
              {stats.position !== null ? `#${stats.position}` : "--"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Est. wait</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {formatQueueDuration(animatedEta)}
            </dd>
          </div>
        </dl>
      )}

      <p className="mt-2 text-xs text-muted-foreground text-center">
        Waiting {formatQueueDuration(elapsedSeconds)}
        {stillSearching && (
          <span className="ml-2 font-medium text-foreground">Still searching...</span>
        )}
      </p>
    </div>
  );
}

export type MatchQueueStatus = "queueing" | "in-match" | "ended";

interface MatchQueueViewProps {
  gameMode: string;
  status?: MatchQueueStatus;
  /** User confirmed leaving the queue from the in-page Cancel button. */
  onLeaveQueue: () => void;
  onMatchFound: (sessionId: string) => void;
  /** Rendered instead of the queue UI while `status === "in-match"`. */
  children?: React.ReactNode;
  /**
   * Whether this match type uses voice chat. When true, entering the match
   * shows the microphone permission gate before `children`. Defaults to
   * `false` so match types that never use voice chat are unaffected.
   */
  voiceChatEnabled?: boolean;
  /** Called once the voice chat permission step resolves (granted, denied, or skipped). */
  onVoiceChatPermissionResolved?: (status: VoiceChatPermissionStatus) => void;
}

const COPY: Record<Exclude<MatchQueueStatus, "ended">, { title: string; body: string; confirm: string }> = {
  queueing: {
    title: "Leave matchmaking?",
    body: "You'll lose your place in the queue and have to start searching again.",
    confirm: "Leave queue",
  },
  "in-match": {
    title: "Forfeit this match?",
    body: "Leaving now counts as a forfeit: the match is recorded as a loss and may affect your ELO and reputation.",
    confirm: "Forfeit and leave",
  },
};

export function MatchQueueView({
  gameMode,
  status = "queueing",
  onLeaveQueue,
  onMatchFound,
  children,
  voiceChatEnabled = false,
  onVoiceChatPermissionResolved,
}: MatchQueueViewProps) {
  // A found match is a natural exit: stop guarding before we navigate to it.
  const [matchFound, setMatchFound] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  const active = status !== "ended" && !matchFound;
  const guard = useNavigationGuard(active);
  const copy = COPY[status === "in-match" ? "in-match" : "queueing"];

  const handleMatchFound = useCallback(
    (sessionId: string) => {
      setMatchFound(true);
      onMatchFound(sessionId);
    },
    [onMatchFound]
  );

  const dialogOpen = active && (guard.isBlocked || confirmingCancel);

  const handleConfirm = () => {
    if (confirmingCancel) {
      setConfirmingCancel(false);
      onLeaveQueue();
      return;
    }
    guard.confirm();
  };

  const handleCancel = () => {
    setConfirmingCancel(false);
    guard.cancel();
  };

  return (
    <>
      {status === "in-match" && children ? (
        <>
          {voiceChatEnabled && (
            <VoiceChatPermissionGate
              required
              onResolved={onVoiceChatPermissionResolved}
              className="mb-3"
            />
          )}
          {children}
        </>
      ) : (
        <>
        <QueueStatsPanel gameMode={gameMode} active={active && status === "queueing"} />
        <MatchmakingQueue
          gameMode={gameMode}
          onCancel={() => setConfirmingCancel(true)}
          onMatchFound={handleMatchFound}
        />
        </>
      )}

      <ConfirmDialog
        isOpen={dialogOpen}
        title={copy.title}
        description={copy.body}
        confirmLabel={copy.confirm}
        cancelLabel={status === "in-match" ? "Keep playing" : "Stay in queue"}
        variant="danger"
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />
    </>
  );
}

export default MatchQueueView;
