"use client";

import React from "react";
import { BadgeCheck, Gamepad2, Link2, Unlink } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { LINKABLE_PLATFORMS, useLinkedAccounts } from "@/hooks/useSettings";
import type { LinkedPlatform } from "@/types/settings";

const PLATFORM_STYLE: Record<LinkedPlatform, { bg: string; short: string }> = {
  xbox: { bg: "bg-[#107C10]", short: "XB" },
  psn: { bg: "bg-[#003791]", short: "PS" },
  steam: { bg: "bg-[#171a21]", short: "ST" },
};

function PlatformIcon({ platform }: { platform: LinkedPlatform }) {
  const style = PLATFORM_STYLE[platform];
  return (
    <span
      className={`flex h-10 w-10 items-center justify-center rounded-lg text-xs font-bold text-white ${style.bg}`}
      aria-hidden="true"
    >
      {style.short}
    </span>
  );
}

/** "Linked Accounts" section for profile settings (#1710). */
export function LinkedAccounts() {
  const { linkedAccounts, isVerified, pendingPlatform, error, linkAccount, unlinkAccount } =
    useLinkedAccounts();

  return (
    <section aria-labelledby="linked-accounts-heading" className="rounded-xl border bg-card p-6 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="linked-accounts-heading" className="flex items-center gap-2 text-lg font-semibold">
            <Gamepad2 className="h-5 w-5" />
            Linked Accounts
          </h2>
          <p className="text-sm text-muted-foreground">
            Link your gaming platform accounts to verify your identity and import stats.
          </p>
        </div>
        {isVerified && (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
            <BadgeCheck className="h-3.5 w-3.5" />
            Verified
          </span>
        )}
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <ul className="divide-y rounded-lg border">
        {LINKABLE_PLATFORMS.map(({ id, name }) => {
          const linked = linkedAccounts.find((a) => a.platform === id);
          const busy = pendingPlatform === id;
          return (
            <li key={id} className="flex items-center gap-3 p-3" data-testid={`linked-account-${id}`}>
              <PlatformIcon platform={id} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {linked ? linked.username : "Not linked"}
                </p>
              </div>
              {linked ? (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  disabled={busy}
                  onClick={() => unlinkAccount(id)}
                  className="gap-1.5"
                  aria-label={`Unlink ${name}`}
                >
                  <Unlink className="h-4 w-4" />
                  Unlink
                </Button>
              ) : (
                <Button
                  size="sm"
                  loading={busy}
                  disabled={busy}
                  onClick={() => linkAccount(id)}
                  className="gap-1.5"
                  aria-label={`Link ${name}`}
                >
                  <Link2 className="h-4 w-4" />
                  Link
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
