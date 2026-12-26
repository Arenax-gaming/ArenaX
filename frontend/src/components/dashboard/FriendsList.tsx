"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { UserPlus, RefreshCw } from "lucide-react";

interface Friend {
  id: string;
  username: string;
  avatar?: string;
  elo: number;
  status: "online" | "in-game" | "offline";
}

const mockFriends: Friend[] = [
  { id: "f1", username: "ShadowNinja", elo: 1380, status: "online" },
  { id: "f2", username: "EliteSniper", elo: 1420, status: "in-game" },
  { id: "f3", username: "DragonSlayer", elo: 1190, status: "online" },
  { id: "f4", username: "NightWalker", elo: 1510, status: "offline" },
  { id: "f5", username: "SpeedRunner", elo: 1100, status: "offline" },
];

const statusConfig = {
  online: { label: "Online", color: "bg-success" },
  "in-game": { label: "In Game", color: "bg-rank" },
  offline: { label: "Offline", color: "bg-muted-foreground" },
};

interface FriendsListProps {
  compact?: boolean;
  friends?: Friend[];
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
}

function FriendsListSkeleton({ compact = false }: { compact?: boolean }) {
  const count = compact ? 4 : 5;
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div className="h-4 w-32 bg-muted rounded motion-safe:animate-pulse" />
          <div className="h-7 w-7 bg-muted rounded motion-safe:animate-pulse" />
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <div className="divide-y">
          {Array.from({ length: count }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 px-6 py-2.5">
              <div className="h-8 w-8 rounded-full bg-muted motion-safe:animate-pulse shrink-0" />
              <div className="flex-1 space-y-1.5">
                <div className="h-3 w-24 bg-muted rounded motion-safe:animate-pulse" />
                <div className="h-3 w-14 bg-muted rounded motion-safe:animate-pulse" />
              </div>
              <div className="h-3 w-10 bg-muted rounded motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function FriendsListError({ onRetry }: { onRetry?: () => void }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold">Friends</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-center justify-center gap-3 py-8 text-center">
        <p className="text-sm text-muted-foreground">Could not load friends — please try again.</p>
        {onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry} className="gap-2">
            <RefreshCw className="h-4 w-4" />
            Retry
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

export function FriendsList({
  compact = false,
  friends = mockFriends,
  isLoading = false,
  isError = false,
  onRetry,
}: FriendsListProps) {
  if (isLoading) return <FriendsListSkeleton compact={compact} />;
  if (isError) return <FriendsListError onRetry={onRetry} />;

  const sorted = [...friends].sort((a, b) => {
    const order = { online: 0, "in-game": 1, offline: 2 };
    return order[a.status] - order[b.status];
  });

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base font-semibold">
            Friends <span className="text-muted-foreground font-normal text-sm">({friends.filter(f => f.status !== "offline").length} online)</span>
          </CardTitle>
          <Button variant="ghost" size="sm" className="h-7 px-2">
            <UserPlus className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <div className="divide-y">
          {sorted.slice(0, compact ? 4 : sorted.length).map((friend) => {
            const cfg = statusConfig[friend.status];
            return (
              <div key={friend.id} className="flex items-center gap-3 px-6 py-2.5 hover:bg-muted/40 transition-colors">
                <div className="relative shrink-0">
                  <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center text-sm font-bold">
                    {friend.username.charAt(0)}
                  </div>
                  <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-card ${cfg.color}`} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{friend.username}</p>
                  <p className="text-xs text-muted-foreground">{cfg.label}</p>
                </div>
                <span className="text-xs font-mono text-muted-foreground">{friend.elo}</span>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
