"use client";

import { useState } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Info,
  X,
} from "lucide-react";
import {
  AnnouncementSeverity,
  SystemAnnouncement,
  useActiveAnnouncements,
} from "@/hooks/useNotifications";
// #759: next-intl's Link, not next/link — it prefixes the active locale.
import { Link } from "@/i18n/routing";

/**
 * Issue #1673 — persistent banner for unread system announcements.
 *
 * Maintenance windows, feature launches and policy changes currently arrive
 * only as notifications, which are easy to miss. This banner:
 *
 * - Renders directly below the sticky top navigation bar for every active,
 *   not-yet-dismissed announcement returned by `GET /announcements/active`.
 * - Stacks multiple announcements behind next/prev navigation with a
 *   `1 / 3` counter, instead of pushing the whole page down.
 * - Persists dismissals in localStorage (see `useActiveAnnouncements`), so a
 *   dismissed announcement stays hidden across sessions until the server
 *   retires it. It renders nothing when every active announcement has been
 *   dismissed.
 * - Colours the banner by severity (info / warning / error) using the theme
 *   tokens defined in `tailwind.config.ts` (`--warning`, `--destructive`,
 *   `--primary`), so dark mode is handled by the existing token overrides.
 *
 * Rendered once in `AppLayout`, below `</header>`.
 */

interface SeverityStyle {
  container: string;
  icon: string;
  ring: string;
}

const SEVERITY_STYLES: Record<AnnouncementSeverity, SeverityStyle> = {
  info: {
    container:
      "border-primary/30 bg-primary text-primary-foreground",
    icon: "bg-primary-foreground/15",
    ring: "focus-visible:ring-primary-foreground",
  },
  warning: {
    container:
      "border-warning/40 bg-warning text-warning-foreground",
    icon: "bg-warning-foreground/15",
    ring: "focus-visible:ring-warning-foreground",
  },
  error: {
    container:
      "border-destructive/40 bg-destructive text-destructive-foreground",
    icon: "bg-destructive-foreground/15",
    ring: "focus-visible:ring-destructive-foreground",
  },
};

function SeverityIcon({ severity }: { severity: AnnouncementSeverity }) {
  const className = "h-4 w-4";
  switch (severity) {
    case "warning":
      return <AlertTriangle className={className} aria-hidden="true" />;
    case "error":
      return <AlertOctagon className={className} aria-hidden="true" />;
    default:
      return <Info className={className} aria-hidden="true" />;
  }
}

export function AnnouncementBanner() {
  const { announcements, dismiss } = useActiveAnnouncements();
  const [index, setIndex] = useState(0);

  // The list shrinks whenever the user dismisses the visible announcement
  // (or the server retires one), so clamp before indexing rather than
  // guarding with a separate effect.
  const currentIndex = Math.min(index, Math.max(announcements.length - 1, 0));
  const announcement: SystemAnnouncement | undefined =
    announcements[currentIndex];

  const total = announcements.length;
  const hasMultiple = total > 1;

  const showPrevious = () =>
    setIndex((current) => (current - 1 + total) % total);
  const showNext = () => setIndex((current) => (current + 1) % total);

  if (!announcement) return null;

  const styles = SEVERITY_STYLES[announcement.severity] ?? SEVERITY_STYLES.info;
  const linkLabel = announcement.linkLabel ?? "Learn more";

  return (
    <section
      aria-label="System announcements"
      role="region"
      aria-live="polite"
      aria-relevant="additions text"
      className={`relative z-40 w-full border-b px-4 py-2 text-sm ${styles.container}`}
    >
      <div className="container flex items-center gap-3">
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${styles.icon}`}
        >
          <SeverityIcon severity={announcement.severity} />
        </span>

        <p className="min-w-0 flex-1 truncate font-medium">
          <span className="sr-only">
            Announcement {currentIndex + 1} of {total}:{" "}
          </span>
          {announcement.title}
          {announcement.message ? (
            <span className="mx-2 font-normal opacity-80">
              {announcement.message}
            </span>
          ) : null}
        </p>

        {announcement.href ? (
          <Link
            href={announcement.href}
            className={`hidden items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium underline-offset-2 hover:underline sm:inline-flex ${styles.ring} focus:outline-none focus-visible:ring-2`}
          >
            {linkLabel}
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        ) : null}

        {hasMultiple ? (
          <span className="flex shrink-0 items-center gap-1">
            <span className="px-1 text-xs tabular-nums opacity-80">
              {currentIndex + 1} / {total}
            </span>
            <button
              type="button"
              onClick={showPrevious}
              aria-label="Previous announcement"
              className={`rounded-full p-1 opacity-80 transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-2 ${styles.ring}`}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={showNext}
              aria-label="Next announcement"
              className={`rounded-full p-1 opacity-80 transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-2 ${styles.ring}`}
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </span>
        ) : null}
        <button
          type="button"
          onClick={() => dismiss(announcement.id)}
          aria-label="Dismiss announcement"
          className={`shrink-0 rounded-full p-1 opacity-80 transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-2 ${styles.ring}`}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
