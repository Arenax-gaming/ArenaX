"use client";

import React from "react";
import { Tournament } from "@/types/tournament";
import { Card } from "@/components/ui/Card";
import {
  CheckCircle,
  AlertCircle,
  Users,
  Trophy,
  Clock,
  Shield,
} from "lucide-react";

interface TournamentRulesProps {
  tournament: Tournament;
}

export function TournamentRules({ tournament }: TournamentRulesProps) {
  // Generate mock rules based on tournament type
  const getRulesContent = () => {
    const baseRules = [
      {
        icon: CheckCircle,
        title: "Eligibility",
        description:
          "Players must be 18+ years old and have a valid account to participate in this tournament.",
        color: "text-success",
      },
      {
        icon: Clock,
        title: "Check-in Requirement",
        description:
          "Players must check in 15 minutes before their match starts. Failure to do so results in forfeit.",
        color: "text-primary",
      },
      {
        icon: Users,
        title: `Format: ${tournament.tournamentType.charAt(0).toUpperCase() + tournament.tournamentType.slice(1)}`,
        description:
          tournament.tournamentType === "elimination"
            ? "Single elimination bracket. One loss results in elimination from the tournament."
            : tournament.tournamentType === "round-robin"
              ? "Round-robin format where all players face each other. Final standings determined by win-loss record."
              : tournament.tournamentType === "swiss"
                ? "Swiss system format with multiple rounds of pairing based on performance."
                : "Best of 3 series for each match. First to 2 wins advances.",
        color: "text-purple-600",
      },
      {
        icon: AlertCircle,
        title: "Disqualification",
        description:
          "Players will be disqualified for: cheating, abusive conduct, failure to show up, or violating tournament rules.",
        color: "text-destructive",
      },
      {
        icon: Trophy,
        title: "Prize Distribution",
        description:
          "Prizes are awarded based on final placement. All payouts are processed within 7 business days after tournament completion.",
        color: "text-amber-600",
      },
      {
        icon: Shield,
        title: "Fair Play",
        description:
          "All players are expected to play fairly and honestly. Exploiting bugs, lag switching, or account sharing is strictly prohibited.",
        color: "text-indigo-600",
      },
    ];

    return baseRules;
  };

  const rules = getRulesContent();

  return (
    <Card className="border-0 shadow-none p-0">
      <div className="border-b p-6 md:p-8">
        <h2 className="text-2xl md:text-3xl font-bold text-foreground mb-2">
          Tournament Rules & Information
        </h2>
        <p className="text-muted-foreground">
          Please read the rules carefully before joining the tournament.
        </p>
      </div>

      {/* Rules Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-6 md:p-8">
        {rules.map((rule, index) => {
          const Icon = rule.icon;
          return (
            <div
              key={index}
              className="bg-card border rounded-lg p-5 hover:shadow-md transition-shadow"
            >
              <div className="flex items-start gap-4">
                <div className={`flex-shrink-0 p-2 bg-background rounded-lg`}>
                  <Icon className={`h-6 w-6 ${rule.color}`} />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="font-semibold text-foreground mb-1">
                    {rule.title}
                  </h3>
                  <p className="text-sm text-muted-foreground leading-relaxed">
                    {rule.description}
                  </p>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Additional Info Section */}
      <div className="bg-info-muted dark:bg-info-muted/20 border-t border-blue-200 dark:border-info/30 p-6 md:p-8">
        <div className="flex gap-3">
          <AlertCircle className="h-5 w-5 text-primary dark:text-primary/80 flex-shrink-0 mt-0.5" />
          <div>
            <h4 className="font-semibold text-info dark:text-info-muted-foreground mb-2">
              Important: Before You Join
            </h4>
            <ul className="text-sm text-blue-800 dark:text-blue-200 space-y-1">
              <li>
                • Ensure you have a stable internet connection for all matches
              </li>
              <li>
                • Your account will be charged $
                {tournament.entryFee === 0
                  ? "nothing (free entry)"
                  : `$${tournament.entryFee}`}{" "}
                upon confirmation
              </li>
              <li>
                • By joining, you agree to follow all tournament rules and code
                of conduct
              </li>
              <li>
                • In case of disputes, tournament organizers&apos; decisions are
                final
              </li>
            </ul>
          </div>
        </div>
      </div>
    </Card>
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * Interactive rules editor (tournament creation wizard)
 * ──────────────────────────────────────────────────────────────────────────── */

export type RuleTemplateId = "1v1" | "2v2" | "battle_royale";

export const RULE_TEMPLATES: Record<
  RuleTemplateId,
  { label: string; rules: string[] }
> = {
  "1v1": {
    label: "1v1",
    rules: [
      "Players must check in 15 minutes before their match.",
      "Matches are Best of 1; finals are Best of 3.",
      "A player who disconnects may rejoin once; a second disconnect forfeits the game.",
      "Both players must submit result screenshots within 10 minutes.",
      "Cheating, exploits, or abusive conduct result in disqualification.",
    ],
  },
  "2v2": {
    label: "2v2",
    rules: [
      "Teams must register both players before the registration deadline.",
      "Roster changes are not allowed after check-in.",
      "Team captains must check in 15 minutes before each match.",
      "If a player disconnects, the team may pause once for up to 5 minutes.",
      "Only the team captain may report results and raise disputes.",
      "Cheating, exploits, or abusive conduct result in team disqualification.",
    ],
  },
  battle_royale: {
    label: "Battle Royale",
    rules: [
      "Each lobby plays 3 rounds; points are awarded for placement and eliminations.",
      "Placement points: 1st 10, 2nd 6, 3rd 4, 4th-10th 1; each elimination is 1 point.",
      "Ties are broken by total eliminations, then best single-round placement.",
      "Disconnected players are not re-hosted; the round continues.",
      "Teaming with other players in the lobby is prohibited.",
      "Cheating, exploits, or abusive conduct result in disqualification.",
    ],
  },
};

/** Parse the newline-separated rules string used by the wizard form. */
export function parseRules(value: string): string[] {
  return value
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean);
}

/** Serialise a rule list back to the newline-separated form value. */
export function serializeRules(rules: string[]): string {
  return rules.map((r) => r.trim()).filter(Boolean).join("\n");
}

function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

interface TournamentRulesEditorProps {
  rules: string[];
  onChange: (rules: string[]) => void;
  id?: string;
}

/**
 * List-based rule builder: templates, add/edit/remove, drag-and-drop
 * reordering, and keyboard reordering (Alt+ArrowUp / Alt+ArrowDown on a rule,
 * or the move buttons). Delete removes a focused rule.
 */
export function TournamentRulesEditor({
  rules,
  onChange,
  id = "rules",
}: TournamentRulesEditorProps) {
  const [draft, setDraft] = React.useState("");
  const [dragIndex, setDragIndex] = React.useState<number | null>(null);
  const [overIndex, setOverIndex] = React.useState<number | null>(null);
  const [announcement, setAnnouncement] = React.useState("");
  const itemRefs = React.useRef<(HTMLLIElement | null)[]>([]);

  const focusItem = (index: number) => {
    requestAnimationFrame(() => itemRefs.current[index]?.focus());
  };

  const addRule = () => {
    const text = draft.trim();
    if (!text) return;
    onChange([...rules, text]);
    setDraft("");
    setAnnouncement(`Rule added: ${text}`);
  };

  const updateRule = (index: number, text: string) => {
    onChange(rules.map((r, i) => (i === index ? text : r)));
  };

  const removeRule = (index: number) => {
    const removed = rules[index];
    onChange(rules.filter((_, i) => i !== index));
    setAnnouncement(`Rule removed: ${removed}`);
    if (rules.length > 1) focusItem(Math.min(index, rules.length - 2));
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= rules.length) return;
    onChange(moveItem(rules, from, to));
    setAnnouncement(`Rule moved to position ${to + 1} of ${rules.length}`);
    focusItem(to);
  };

  const applyTemplate = (templateId: RuleTemplateId) => {
    onChange([...RULE_TEMPLATES[templateId].rules]);
    setAnnouncement(`${RULE_TEMPLATES[templateId].label} rule template applied`);
  };

  const handleItemKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (e.target !== e.currentTarget) return;
    if (e.altKey && e.key === "ArrowUp") {
      e.preventDefault();
      move(index, index - 1);
    } else if (e.altKey && e.key === "ArrowDown") {
      e.preventDefault();
      move(index, index + 1);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      removeRule(index);
    }
  };

  return (
    <div className="space-y-3" data-testid="rules-editor">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Templates:</span>
        {(Object.keys(RULE_TEMPLATES) as RuleTemplateId[]).map((tid) => (
          <button
            key={tid}
            type="button"
            onClick={() => applyTemplate(tid)}
            className="rounded-full border border-border px-3 py-1 text-xs font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {RULE_TEMPLATES[tid].label}
          </button>
        ))}
      </div>

      {rules.length === 0 ? (
        <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
          No rules yet. Pick a template or add a custom rule below.
        </p>
      ) : (
        <ol
          className="space-y-2"
          aria-label="Tournament rules. Focus a rule and press Alt+Up or Alt+Down to reorder, Delete to remove."
        >
          {rules.map((rule, index) => (
            <li
              key={index}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              tabIndex={0}
              draggable
              onKeyDown={(e) => handleItemKeyDown(e, index)}
              onDragStart={(e) => {
                setDragIndex(index);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(index));
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setOverIndex(index);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIndex !== null) move(dragIndex, index);
                setDragIndex(null);
                setOverIndex(null);
              }}
              onDragEnd={() => {
                setDragIndex(null);
                setOverIndex(null);
              }}
              className={`flex items-center gap-2 rounded-md border bg-background p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                dragIndex === index ? "opacity-50" : ""
              } ${overIndex === index && dragIndex !== index ? "border-primary" : "border-input"}`}
              aria-label={`Rule ${index + 1}: ${rule}`}
            >
              <span className="cursor-grab select-none text-muted-foreground" aria-hidden="true">
                ⋮⋮
              </span>
              <span className="w-5 text-xs text-muted-foreground">{index + 1}.</span>
              <input
                value={rule}
                onChange={(e) => updateRule(index, e.target.value)}
                onBlur={(e) => {
                  if (!e.target.value.trim()) removeRule(index);
                }}
                aria-label={`Edit rule ${index + 1}`}
                className="flex-1 bg-transparent outline-none focus-visible:underline"
              />
              <button
                type="button"
                onClick={() => move(index, index - 1)}
                disabled={index === 0}
                aria-label={`Move rule ${index + 1} up`}
                className="rounded px-1.5 text-xs hover:bg-muted disabled:opacity-30"
              >
                ↑
              </button>
              <button
                type="button"
                onClick={() => move(index, index + 1)}
                disabled={index === rules.length - 1}
                aria-label={`Move rule ${index + 1} down`}
                className="rounded px-1.5 text-xs hover:bg-muted disabled:opacity-30"
              >
                ↓
              </button>
              <button
                type="button"
                onClick={() => removeRule(index)}
                aria-label={`Remove rule ${index + 1}`}
                className="rounded px-1.5 text-xs text-destructive hover:bg-destructive/10"
              >
                ✕
              </button>
            </li>
          ))}
        </ol>
      )}

      <div className="flex gap-2">
        <input
          id={id}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addRule();
            }
          }}
          placeholder="Add a custom rule"
          className="flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <button
          type="button"
          onClick={addRule}
          disabled={!draft.trim()}
          className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          Add Rule
        </button>
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </div>
  );
}

/** Formatted, read-only preview of a rule list. */
export function TournamentRulesPreview({ rules }: { rules: string[] }) {
  if (rules.length === 0) {
    return <p className="text-sm text-muted-foreground">No rules defined.</p>;
  }
  return (
    <ol className="list-decimal space-y-1 pl-5 text-sm" data-testid="rules-preview">
      {rules.map((rule, i) => (
        <li key={`${i}-${rule}`}>{rule}</li>
      ))}
    </ol>
  );
}
