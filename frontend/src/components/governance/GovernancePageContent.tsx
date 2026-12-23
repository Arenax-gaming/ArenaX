"use client";

import React, { useState } from "react";
import { Scale, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/common/EmptyState";
import { PageError } from "@/components/common/PageError";
import { ProposalCard } from "@/components/governance/ProposalCard";
import { ListItemSkeleton } from "@/components/common/PageSkeleton";
import { useAuth } from "@/hooks/useAuth";
import { useProposals, useVoteOnProposal } from "@/hooks/useGovernance";
import type { Proposal, ProposalTab, VoteChoice } from "@/types/governance";

// ---------------------------------------------------------------------------
// Tab config
// ---------------------------------------------------------------------------

const TABS: { id: ProposalTab; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "pending", label: "Pending" },
  { id: "completed", label: "Completed" },
];

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function GovernancePageContent() {
  const { user } = useAuth();
  const activeProposals = useProposals("active");
  const pendingProposals = useProposals("pending");
  const completedProposals = useProposals("completed");
  const voteMutation = useVoteOnProposal();

  const [activeTab, setActiveTab] = useState<ProposalTab>("active");
  const [voteError, setVoteError] = useState<string | null>(null);

  const proposalQueries = {
    active: activeProposals,
    pending: pendingProposals,
    completed: completedProposals,
  };

  // ---------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------

  const handleVote = async (proposal: Proposal, choice: VoteChoice) => {
    setVoteError(null);
    try {
      await voteMutation.mutateAsync({ id: proposal.id, choice });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to submit vote.";
      setVoteError(msg);
      throw err; // re-throw so VoteModal can show inline error
    }
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="space-y-8">
      {/* Page header */}
      <div className="space-y-1">
        <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
          <Scale className="h-7 w-7 text-primary" aria-hidden="true" />
          Governance
        </h1>
        <p className="text-muted-foreground">
          Review and vote on proposals that shape the ArenaX platform.
        </p>
      </div>

      {/* Auth notice */}
      {!user && (
        <div
          className="flex items-start gap-3 rounded-lg border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300"
          role="note"
        >
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            You are viewing governance proposals as a guest.{" "}
            <a href="/login" className="font-semibold underline underline-offset-2">
              Log in
            </a>{" "}
            to cast votes.
          </span>
        </div>
      )}

      {/* Tabs */}
      <div
        className="inline-flex rounded-lg border bg-muted p-1 gap-0.5"
        role="tablist"
        aria-label="Proposal status tabs"
      >
        {TABS.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`tabpanel-${tab.id}`}
            onClick={() => setActiveTab(tab.id)}
            className={[
              "inline-flex items-center gap-2 px-5 py-2 rounded-md text-sm font-medium transition-all",
              activeTab === tab.id
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            ].join(" ")}
          >
            {tab.label}
            {/* Count badge — only show when loaded */}
            {proposalQueries[tab.id].total > 0 && (
              <span className="ml-0.5 text-xs bg-muted-foreground/20 px-2 py-0.5 rounded-full tabular-nums">
                {proposalQueries[tab.id].total}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Global vote error toast-area */}
      {voteError && (
        <div
          className="flex items-start gap-2 rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive"
          role="alert"
        >
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
          {voteError}
          <button
            className="ml-auto text-destructive/70 hover:text-destructive"
            onClick={() => setVoteError(null)}
            aria-label="Dismiss error"
          >
            ×
          </button>
        </div>
      )}

      {TABS.map((tab) => {
        const query = proposalQueries[tab.id];
        const isCurrentTab = activeTab === tab.id;
        return (
          <section
            key={tab.id}
            role="tabpanel"
            id={`tabpanel-${tab.id}`}
            aria-labelledby={`tab-${tab.id}`}
            hidden={!isCurrentTab}
          >
            {query.isError ? (
              <PageError
                title="Failed to load proposals"
                message="We couldn't fetch governance proposals. Check your connection and try again."
                onRetry={() => query.refetch()}
              />
            ) : query.isLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {Array.from({ length: 6 }).map((_, i) => (
                  <ListItemSkeleton key={i} />
                ))}
              </div>
            ) : query.data.length === 0 ? (
              <EmptyState
                icon={Scale}
                title={`No ${tab.label.toLowerCase()} proposals`}
                description={`There are no ${tab.label.toLowerCase()} proposals right now. Check back later.`}
              />
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {query.data.map((proposal) => (
                    <ProposalCard
                      key={proposal.id}
                      proposal={proposal}
                      isAuthenticated={!!user}
                      currentUserAddress={user?.id}
                      onVote={handleVote}
                    />
                  ))}
                </div>
                {query.hasNextPage && (
                  <div className="mt-6 flex justify-center">
                    <Button
                      variant="outline"
                      onClick={query.goToNext}
                      disabled={query.isFetching}
                    >
                      {query.isFetching ? "Loading..." : "Load more"}
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
