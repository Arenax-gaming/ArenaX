/**
 * Tests for the system-announcement helpers backing the persistent banner —
 * Issue #1673. Only the pure normalization / persistence helpers are
 * covered here; the component itself is exercised by its acceptance criteria
 * (banner visibility, next/prev stacking, dismissal persistence).
 */

import {
  AnnouncementSeverity,
  DISMISSED_ANNOUNCEMENTS_STORAGE_KEY,
  extractAnnouncementList,
  normalizeAnnouncement,
  normalizeSeverity,
  pruneDismissedIds,
} from "@/hooks/useNotifications";

// ─── normalizeSeverity ────────────────────────────────────────────────────────

describe("normalizeSeverity (#1673)", () => {
  it.each<[unknown, AnnouncementSeverity]>([
    ["info", "info"],
    ["", "info"],
    [undefined, "info"],
    ["notice-me-unknown", "info"],
    ["warning", "warning"],
    ["WARN", "warning"],
    ["maintenance", "warning"],
    ["error", "error"],
    ["critical", "error"],
    ["urgent", "error"],
  ])("maps %p to %p", (raw, expected) => {
    expect(normalizeSeverity(raw)).toBe(expected);
  });
});

// ─── normalizeAnnouncement ────────────────────────────────────────────────────

describe("normalizeAnnouncement (#1673)", () => {
  it("normalizes camelCase payloads", () => {
    expect(
      normalizeAnnouncement({
        id: "a1",
        title: "Scheduled maintenance",
        message: "ArenaX is offline 02:00–03:00 UTC.",
        severity: "warning",
        createdAt: "2025-01-01T00:00:00Z",
        href: "/status",
      }),
    ).toEqual({
      id: "a1",
      title: "Scheduled maintenance",
      message: "ArenaX is offline 02:00–03:00 UTC.",
      severity: "warning",
      createdAt: "2025-01-01T00:00:00Z",
      href: "/status",
      linkLabel: undefined,
    });
  });

  it("normalizes snake_case payloads with alternate field names", () => {
    expect(
      normalizeAnnouncement({
        announcement_id: 42,
        headline: "New feature",
        body: "Bracket sharing is live.",
        level: "critical",
        published_at: "2025-02-02T00:00:00Z",
        link: "/changelog",
        cta_label: "Read the changelog",
      }),
    ).toMatchObject({
      id: "42",
      title: "New feature",
      message: "Bracket sharing is live.",
      severity: "error",
      createdAt: "2025-02-02T00:00:00Z",
      href: "/changelog",
      linkLabel: "Read the changelog",
    });
  });

  it("falls back to safe defaults for sparse payloads", () => {
    expect(normalizeAnnouncement({ id: "a3" })).toMatchObject({
      id: "a3",
      title: "System announcement",
      message: "",
      severity: "info",
    });
  });

  it("rejects payloads without a usable id", () => {
    expect(normalizeAnnouncement(null)).toBeNull();
    expect(normalizeAnnouncement({ title: "no id" })).toBeNull();
    expect(normalizeAnnouncement("not-an-object")).toBeNull();
  });
});

// ─── extractAnnouncementList ───────────────────────────────────────────────────

describe("extractAnnouncementList (#1673)", () => {
  const item = { id: "a1" };

  it.each<[string, unknown]>([
    ["bare array", [item]],
    ["announcements wrapper", { announcements: [item] }],
    ["items wrapper", { items: [item] }],
    ["data wrapper", { data: [item] }],
    ["results wrapper", { results: [item] }],
  ])("extracts from %p", (_label, payload) => {
    expect(extractAnnouncementList(payload)).toEqual([item]);
  });

  it("returns an empty list for unusable payloads", () => {
    expect(extractAnnouncementList(null)).toEqual([]);
    expect(extractAnnouncementList({})).toEqual([]);
    expect(extractAnnouncementList("nope")).toEqual([]);
  });
});

// ─── pruneDismissedIds ─────────────────────────────────────────────────────────

describe("pruneDismissedIds (#1673)", () => {
  it("keeps dismissals only for still-active announcements", () => {
    expect(
      pruneDismissedIds(["a1", "a2", "a3"], ["a2", "a3", "a4"]),
    ).toEqual(["a2", "a3"]);
  });

  it("returns an empty list when nothing is active", () => {
    expect(pruneDismissedIds(["a1", "a2"], [])).toEqual([]);
  });

  it("preserves order and ignores duplicates in the stored list", () => {
    expect(
      pruneDismissedIds(["a2", "a1", "a2"], ["a1", "a2"]),
    ).toEqual(["a2", "a1", "a2"]);
  });
});

// ─── localStorage contract ─────────────────────────────────────────────────────

describe("dismissal persistence key (#1673)", () => {
  it("uses the arenax_* key namespace shared with NotificationContext", () => {
    expect(DISMISSED_ANNOUNCEMENTS_STORAGE_KEY).toBe(
      "arenax_dismissed_announcements",
    );
  });
});
