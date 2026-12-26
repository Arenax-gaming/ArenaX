"use client";

import { Check, Loader2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import {
  useFriendRequest,
  type FriendRequestStatus,
} from "@/hooks/useFriendRequests";

interface FriendRequestButtonProps {
  userId: string;
  username?: string;
  /** Status known from the server when the button first renders. */
  initialStatus?: FriendRequestStatus;
  size?: "sm" | "md";
  className?: string;
}

/**
 * Send / withdraw a friend request with optimistic UI (Issues #1323, #1492).
 *
 * "Add Friend" flips immediately to "Request Sent" on click, then to "Friends"
 * once accepted. If the server rejects the request, the shared optimistic
 * state rolls back and shows an error toast. Rapid repeat clicks are ignored
 * while a request is in flight.
 */
export function FriendRequestButton({
  userId,
  username,
  initialStatus = "none",
  size = "sm",
  className,
}: FriendRequestButtonProps) {
  const { status, isRequested, isFriends, isPending, toggle } = useFriendRequest(userId, {
    initialStatus,
    username,
  });

  const who = username ?? "this player";
  const label = isFriends ? "Friends" : isRequested ? "Request Sent" : "Add Friend";
  const ariaLabel = isFriends
    ? `You are friends with ${who}.`
    : isRequested
      ? `Friend request sent to ${who}. Activate to cancel it.`
      : `Send friend request to ${who}`;

  return (
    <Button
      type="button"
      variant={isRequested || isFriends ? "outline" : "primary"}
      size={size}
      className={cn("gap-1.5", className)}
      onClick={toggle}
      disabled={isPending || isFriends}
      aria-label={ariaLabel}
      aria-busy={isPending}
      data-status={status}
    >
      {isPending ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : isFriends ? (
        <Check className="h-4 w-4" />
      ) : isRequested ? (
        <Check className="h-4 w-4" />
      ) : (
        <UserPlus className="h-4 w-4" />
      )}
      {label}
    </Button>
  );
}
