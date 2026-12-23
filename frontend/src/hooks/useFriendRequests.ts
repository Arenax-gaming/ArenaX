"use client";

/**
 * Optimistic friend request actions (Issues #1323, #1492).
 *
 * Friend request status ("none" -> "requested" -> "friends"), pending request
 * removals and the friend-count delta live in a shared external store backed
 * by `useOptimisticState`, so every component (button, request list, invite
 * panel, profile header) flips immediately and stays consistent. Failed API
 * calls roll the affected action back and show an error toast.
 */

import { useCallback, useRef, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useToast } from "@/contexts/ToastContext";
import { useOptimisticState } from "@/hooks/useOptimisticState";

export type FriendRequestStatus = "none" | "requested" | "friends";

/** Rapid clicks within this window after a click are ignored. */
export const DEBOUNCE_MS = 400;

export const friendRequestStatusKey = (userId: string) =>
  ["friendRequestStatus", userId] as const;

export const friendRequestMutationKey = (userId: string) =>
  ["friendRequest", userId] as const;

export const friendCountKey = () => ["friendCount"] as const;

export interface OptimisticSocialSnapshot {
  /** Per-user optimistic relationship status. */
  statuses: Record<string, FriendRequestStatus>;
  /** Incoming requests optimistically accepted. */
  acceptedRequestIds: Record<string, boolean>;
  /** Incoming requests optimistically declined. */
  removedRequestIds: Record<string, boolean>;
  /** Optimistic delta applied to the displayed friend count. */
  friendCountDelta: number;
}

const EMPTY_SNAPSHOT: OptimisticSocialSnapshot = {
  statuses: {},
  acceptedRequestIds: {},
  removedRequestIds: {},
  friendCountDelta: 0,
};

let snapshot: OptimisticSocialSnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<() => void>();

export function subscribeOptimisticSocial(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getOptimisticSocialSnapshot() {
  return snapshot;
}

export function setOptimisticSocialSnapshot(next: OptimisticSocialSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

/** Subscribe to the shared optimistic friend state (no QueryClient required). */
export function useOptimisticSocial() {
  return useSyncExternalStore(
    subscribeOptimisticSocial,
    getOptimisticSocialSnapshot,
    getOptimisticSocialSnapshot
  );
}

/** Friend count including any in-flight optimistic accept/decline delta. */
export function useOptimisticFriendCount(serverFriendCount = 0) {
  const social = useOptimisticSocial();
  return Math.max(0, serverFriendCount + social.friendCountDelta);
}

export type OptimisticFriendAction = (
  | { type: "send"; userId: string; username?: string }
  | { type: "cancel"; userId: string }
  | { type: "accept"; requestId: string; fromUserId: string }
  | { type: "decline"; requestId: string }
) & { skipApi?: boolean };

export function applyOptimisticFriendAction(
  current: OptimisticSocialSnapshot,
  action: OptimisticFriendAction
): OptimisticSocialSnapshot {
  const statuses = { ...current.statuses };
  const acceptedRequestIds = { ...current.acceptedRequestIds };
  const removedRequestIds = { ...current.removedRequestIds };
  let friendCountDelta = current.friendCountDelta;

  switch (action.type) {
    case "send":
      if (statuses[action.userId] && statuses[action.userId] !== "none") return current;
      statuses[action.userId] = "requested";
      break;
    case "cancel":
      if (statuses[action.userId] !== "requested") return current;
      delete statuses[action.userId];
      break;
    case "accept": {
      if (acceptedRequestIds[action.requestId]) return current;
      const wasFriend = statuses[action.fromUserId] === "friends";
      statuses[action.fromUserId] = "friends";
      acceptedRequestIds[action.requestId] = true;
      delete removedRequestIds[action.requestId];
      if (!wasFriend) friendCountDelta += 1;
      break;
    }
    case "decline":
      if (removedRequestIds[action.requestId]) return current;
      removedRequestIds[action.requestId] = true;
      delete acceptedRequestIds[action.requestId];
      break;
  }

  return { statuses, acceptedRequestIds, removedRequestIds, friendCountDelta };
}

export function rollbackOptimisticFriendAction(
  current: OptimisticSocialSnapshot,
  action: OptimisticFriendAction
): OptimisticSocialSnapshot {
  const statuses = { ...current.statuses };
  const acceptedRequestIds = { ...current.acceptedRequestIds };
  const removedRequestIds = { ...current.removedRequestIds };
  let friendCountDelta = current.friendCountDelta;

  switch (action.type) {
    case "send":
      if (statuses[action.userId] === "requested") delete statuses[action.userId];
      break;
    case "cancel":
      statuses[action.userId] = "requested";
      break;
    case "accept":
      if (acceptedRequestIds[action.requestId]) {
        delete acceptedRequestIds[action.requestId];
        friendCountDelta = Math.max(0, friendCountDelta - 1);
      }
      if (statuses[action.fromUserId] === "friends") delete statuses[action.fromUserId];
      break;
    case "decline":
      delete removedRequestIds[action.requestId];
      break;
  }

  return { statuses, acceptedRequestIds, removedRequestIds, friendCountDelta };
}

function syncFriendStatusCaches(queryClient: ReturnType<typeof useQueryClient>, snap: OptimisticSocialSnapshot) {
  for (const [userId, status] of Object.entries(snap.statuses)) {
    queryClient.setQueryData(friendRequestStatusKey(userId), status);
  }
}

function describeError(error: Error, action: OptimisticFriendAction): string {
  const base = error instanceof Error ? error.message : "";
  switch (action.type) {
    case "send":
      return base || `We couldn't send a friend request to ${action.username ?? "this player"}.`;
    case "cancel":
      return base || "We couldn't cancel your friend request.";
    case "accept":
      return base || "We couldn't accept the friend request.";
    case "decline":
      return base || "We couldn't decline the friend request.";
  }
}

/**
 * Shared optimistic actions for submitting, withdrawing, accepting and
 * declining friend requests. Uses `useOptimisticState` so UI changes apply
 * synchronously and roll back on failure.
 */
export function useOptimisticFriendActions() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const actionRef = useRef<OptimisticFriendAction | null>(null);
  const attemptedRef = useRef<OptimisticFriendAction | null>(null);

  const optimistic = useOptimisticState<OptimisticSocialSnapshot>(
    getOptimisticSocialSnapshot(),
    async (next) => {
      const action = actionRef.current;
      if (!action) return next;
      actionRef.current = null;
      if (action.skipApi) return next;
      switch (action.type) {
        case "send":
          return api.addFriend(action.userId);
        case "cancel":
          return api.cancelFriendRequest(action.userId);
        case "accept":
          return api.acceptFriendRequest(action.requestId);
        case "decline":
          // Decline is handled by the caller via props; no dedicated API method.
          return undefined;
      }
    },
    {
      monitorName: "useFriendRequests",
      onOptimistic: (next) => {
        setOptimisticSocialSnapshot(next);
        syncFriendStatusCaches(queryClient, next);
      },
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ["friendRequests"] });
        queryClient.invalidateQueries({ queryKey: ["friends"] });
        queryClient.invalidateQueries({ queryKey: ["suggestedUsers"] });
      },
      onError: (error, _attempted, rolledBackTo) => {
        const action = attemptedRef.current;
        attemptedRef.current = null;
        const reverted = action
          ? rollbackOptimisticFriendAction(getOptimisticSocialSnapshot(), action)
          : rolledBackTo;
        setOptimisticSocialSnapshot(reverted);
        syncFriendStatusCaches(queryClient, reverted);
        toast.error(describeError(error, action ?? { type: "send", userId: "" }), {
          title: "Friend request failed",
        });
      },
    }
  );

  const run = useCallback(
    (action: OptimisticFriendAction) => {
      const current = getOptimisticSocialSnapshot();
      const next = applyOptimisticFriendAction(current, action);
      if (next === current) return false;
      actionRef.current = action;
      attemptedRef.current = action;
      void optimistic.update(next);
      return true;
    },
    [optimistic.update]
  );

  const sendRequest = useCallback(
    (userId: string, username?: string, skipApi = false) =>
      run({ type: "send", userId, username, skipApi }),
    [run]
  );
  const cancelRequest = useCallback(
    (userId: string) => run({ type: "cancel", userId }),
    [run]
  );
  const acceptRequest = useCallback(
    (requestId: string, fromUserId: string, skipApi = false) =>
      run({ type: "accept", requestId, fromUserId, skipApi }),
    [run]
  );
  const declineRequest = useCallback(
    (requestId: string) => run({ type: "decline", requestId }),
    [run]
  );

  return {
    sendRequest,
    cancelRequest,
    acceptRequest,
    declineRequest,
    isPending: optimistic.isPending,
    error: optimistic.error,
  };
}

export interface UseFriendRequestOptions {
  initialStatus?: FriendRequestStatus;
  username?: string;
}

/** Status and actions for the FriendRequestButton of a single user. */
export function useFriendRequest(userId: string, options: UseFriendRequestOptions = {}) {
  const { initialStatus = "none", username } = options;
  const queryClient = useQueryClient();
  const actions = useOptimisticFriendActions();
  const social = useOptimisticSocial();
  const lastClickRef = useRef(0);

  const statusQuery = useQuery({
    queryKey: friendRequestStatusKey(userId),
    queryFn: async () => initialStatus,
    initialData: initialStatus,
    staleTime: Infinity,
  });

  const status: FriendRequestStatus = social.statuses[userId] ?? statusQuery.data ?? initialStatus;

  const throttled = useCallback(() => {
    const now = Date.now();
    if (now - lastClickRef.current < DEBOUNCE_MS) return true;
    lastClickRef.current = now;
    return false;
  }, []);

  const send = useCallback(() => {
    if (throttled() || status !== "none") return;
    actions.sendRequest(userId, username);
  }, [actions, status, throttled, userId, username]);

  const unsend = useCallback(() => {
    if (throttled() || status !== "requested") return;
    actions.cancelRequest(userId);
  }, [actions, status, throttled, userId]);

  const toggle = useCallback(() => {
    if (status === "requested") unsend();
    else if (status === "none") send();
  }, [send, status, unsend]);

  return {
    status,
    isRequested: status === "requested",
    isFriends: status === "friends",
    isPending: actions.isPending,
    send,
    unsend,
    toggle,
    // Keep the query client accessible for callers migrating from React Query cache.
    queryClient,
  };
}
