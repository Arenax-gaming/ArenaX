'use client';

/**
 * Issue #1410 — In-app notification centre hook.
 * Issue #1673 — persistent banner for unread system announcements.
 *
 * Provides:
 * - Cursor-based infinite pagination via TanStack Query useInfiniteQuery
 * - Per-notification markRead mutation
 * - markAllRead mutation
 * - prependNotification() for WebSocket push (no full refetch)
 * - Unread badge count capped at 99+
 * - useActiveAnnouncements(): active system announcements for the
 *   persistent top banner, with dismissal persisted in localStorage.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  InfiniteData,
} from '@tanstack/react-query';
import { pinnedFetch } from '@/api/certificatePinning';
import { api } from '@/lib/api';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AppNotification {
  id: string;
  type: 'match' | 'tournament' | 'wallet' | 'system' | 'achievement';
  title: string;
  body: string;
  read: boolean;
  createdAt: string; // ISO 8601
  href?: string;
  /** Present on co-organiser invites; renders Accept/Decline actions. */
  coOrganiserInvite?: { tournamentId: string; tournamentName?: string };
}

interface NotificationsPage {
  items: AppNotification[];
  /** Cursor for the next page, or null when there are no more pages. */
  nextCursor: string | null;
  /** Total unread count across all pages (from the server). */
  unreadCount: number;
}

// ─── API helpers ──────────────────────────────────────────────────────────────

const PAGE_SIZE = 20;

async function fetchPage(cursor: string | null): Promise<NotificationsPage> {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (cursor) params.set('cursor', cursor);
  const res = await pinnedFetch(`/api/v1/notifications?${params}`);
  if (!res.ok) throw new Error('Failed to fetch notifications');
  return res.json() as Promise<NotificationsPage>;
}

async function markOneRead(id: string): Promise<void> {
  const res = await pinnedFetch(`/api/v1/notifications/${id}/read`, {
    method: 'PATCH',
  });
  if (!res.ok) throw new Error('Failed to mark notification read');
}

async function markAllReadApi(): Promise<void> {
  const res = await pinnedFetch('/api/v1/notifications/read-all', {
    method: 'POST',
  });
  if (!res.ok) throw new Error('Failed to mark all notifications read');
}

// ─── Query key ────────────────────────────────────────────────────────────────

export const NOTIFICATIONS_QUERY_KEY = ['notifications'] as const;

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useNotifications() {
  const queryClient = useQueryClient();

  // ── Infinite query ──────────────────────────────────────────────────────────
  const query = useInfiniteQuery({
    queryKey: NOTIFICATIONS_QUERY_KEY,
    queryFn: ({ pageParam }) => fetchPage(pageParam as string | null),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  // Flatten all pages into a single ordered list
  const notifications: AppNotification[] =
    query.data?.pages.flatMap((p) => p.items) ?? [];

  // The server returns a fresh unreadCount on every page; the first page has
  // the most accurate figure because it's the most recently fetched.
  const unreadCount: number = query.data?.pages[0]?.unreadCount ?? 0;
  const badgeLabel = unreadCount > 99 ? '99+' : String(unreadCount);

  // ── Mutations ──────────────────────────────────────────────────────────────

  const markReadMutation = useMutation({
    mutationFn: markOneRead,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY }),
  });

  const markAllReadMutation = useMutation({
    mutationFn: markAllReadApi,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY }),
  });

  const dismissMutation = useMutation({
    mutationFn: (id: string) => api.deleteNotification(id),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY }),
  });

  // ── WebSocket push helper ──────────────────────────────────────────────────

  /**
   * Prepend a notification that arrived via WebSocket at the top of the list
   * without triggering a full server refetch.
   */
  const prependNotification = useCallback(
    (notification: AppNotification) => {
      queryClient.setQueryData<InfiniteData<NotificationsPage>>(
        NOTIFICATIONS_QUERY_KEY,
        (old) => {
          if (!old) return old;
          const [firstPage, ...rest] = old.pages;
          const updatedFirstPage: NotificationsPage = {
            ...firstPage,
            items: [notification, ...firstPage.items],
            unreadCount: firstPage.unreadCount + 1,
          };
          return { ...old, pages: [updatedFirstPage, ...rest] };
        }
      );
    },
    [queryClient]
  );

  return {
    notifications,
    unreadCount,
    badgeLabel,
    isLoading: query.isLoading,
    isError: query.isError,
    isFetchingNextPage: query.isFetchingNextPage,
    hasNextPage: !!query.hasNextPage,
    fetchNextPage: query.fetchNextPage,
    markRead: (id: string) => markReadMutation.mutate(id),
    markAllRead: () => markAllReadMutation.mutate(),
    dismissNotification: (id: string) => dismissMutation.mutateAsync(id),
    prependNotification,
    refetch: query.refetch,
  };
}

// ─── System announcements (#1673) ─────────────────────────────────────────────

export type AnnouncementSeverity = 'info' | 'warning' | 'error';

export interface SystemAnnouncement {
  id: string;
  title: string;
  message: string;
  severity: AnnouncementSeverity;
  /** ISO 8601 — when the announcement was published / becomes visible. */
  createdAt?: string;
  /** Optional deep link (maintenance page, changelog, etc.). */
  href?: string;
  linkLabel?: string;
}

/**
 * Map the server's severity vocabulary onto the three severities the banner
 * renders. Anything unrecognized degrades to `info` rather than throwing, so
 * a new server-side level never blanks the banner.
 */
export function normalizeSeverity(raw: unknown): AnnouncementSeverity {
  const value = String(raw ?? '').toLowerCase();
  switch (value) {
    case 'warning':
    case 'warn':
    case 'maintenance':
    case 'notice':
      return 'warning';
    case 'error':
    case 'critical':
    case 'danger':
    case 'alert':
    case 'urgent':
      return 'error';
    case 'info':
    default:
      return 'info';
  }
}

type RawAnnouncement = Record<string, unknown>;

function pickString(
  source: RawAnnouncement,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/**
 * Accepts one raw announcement object (snake_case or camelCase field names)
 * and returns the normalized shape the banner consumes, or null when the
 * payload has no usable identity (nothing to key dismissal on).
 */
export function normalizeAnnouncement(
  raw: unknown,
): SystemAnnouncement | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as RawAnnouncement;

  const rawId = source.id ?? source.announcement_id ?? source.uuid;
  const id =
    typeof rawId === 'string' || typeof rawId === 'number'
      ? String(rawId)
      : undefined;
  if (!id) return null;

  const title =
    pickString(source, ['title', 'headline', 'name']) ?? 'System announcement';
  const message =
    pickString(source, ['message', 'body', 'content', 'text', 'description']) ??
    '';

  return {
    id,
    title,
    message,
    severity: normalizeSeverity(
      source.severity ?? source.level ?? source.priority ?? source.type,
    ),
    createdAt: pickString(source, [
      'createdAt',
      'created_at',
      'publishedAt',
      'published_at',
      'startsAt',
      'starts_at',
    ]),
    href: pickString(source, ['href', 'link', 'url', 'cta_url']),
    linkLabel: pickString(source, ['linkLabel', 'link_label', 'cta_label']),
  };
}

/**
 * The endpoint is specified as `GET /announcements/active` (#1673); depending
 * on the API version the payload arrives as a bare array or wrapped in
 * `{ data | announcements | items }`. Normalize every shape so the banner
 * never depends on one backend revision.
 */
export function extractAnnouncementList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  const source = payload as RawAnnouncement;
  const nested =
    source.announcements ?? source.items ?? source.data ?? source.results;
  return Array.isArray(nested) ? nested : [];
}

async function fetchActiveAnnouncements(): Promise<SystemAnnouncement[]> {
  const res = await pinnedFetch('/api/v1/announcements/active');
  if (!res.ok) throw new Error('Failed to fetch active announcements');
  const payload: unknown = await res.json().catch(() => null);
  return extractAnnouncementList(payload)
    .map(normalizeAnnouncement)
    .filter((a): a is SystemAnnouncement => a !== null);
}

export const ANNOUNCEMENTS_QUERY_KEY = ['announcements', 'active'] as const;

/** Same localStorage key naming scheme as NotificationContext (`arenax_*`). */
export const DISMISSED_ANNOUNCEMENTS_STORAGE_KEY =
  'arenax_dismissed_announcements';

/** Re-check for newly published announcements every minute. */
const ANNOUNCEMENTS_POLL_MS = 60_000;

/** SSR-safe read of the persisted dismissal list; malformed data is ignored. */
function readDismissedIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(
      DISMISSED_ANNOUNCEMENTS_STORAGE_KEY,
    );
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (id): id is string => typeof id === 'string' && id.length > 0,
    );
  } catch {
    return [];
  }
}

function writeDismissedIds(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      DISMISSED_ANNOUNCEMENTS_STORAGE_KEY,
      JSON.stringify(ids),
    );
  } catch {
    // Quota exceeded / private browsing — the dismissal just won't persist.
  }
}

/**
 * Keep only dismissals whose announcement is still active, so the stored
 * list cannot grow without bound across months of banners.
 */
export function pruneDismissedIds(
  dismissedIds: string[],
  activeIds: string[],
): string[] {
  const active = new Set(activeIds);
  return dismissedIds.filter((id) => active.has(id));
}

/**
 * Issue #1673 — active system announcements that the current user has not
 * dismissed, for the persistent banner below the top navigation bar.
 *
 * Dismissals live in localStorage (not the API): announcements are
 * system-wide and the endpoint carries no per-user read state.
 */
export function useActiveAnnouncements() {
  const query = useQuery({
    queryKey: ANNOUNCEMENTS_QUERY_KEY,
    queryFn: fetchActiveAnnouncements,
    staleTime: 30_000,
    refetchInterval: ANNOUNCEMENTS_POLL_MS,
    retry: 1,
  });

  const [dismissedIds, setDismissedIds] = useState<string[]>(readDismissedIds);

  // Hydrate after mount (SSR renders with zero dismissals) and stay in sync
  // when another tab dismisses an announcement.
  useEffect(() => {
    function handleStorage(event: StorageEvent) {
      if (event.key !== DISMISSED_ANNOUNCEMENTS_STORAGE_KEY) return;
      setDismissedIds(readDismissedIds());
    }
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const dismissedSet = useMemo(
    () => new Set(dismissedIds),
    [dismissedIds],
  );
  const announcements = useMemo(
    () =>
      (query.data ?? []).filter(
        (announcement) => !dismissedSet.has(announcement.id),
      ),
    [query.data, dismissedSet],
  );

  // Drop dismissals for announcements the server no longer returns.
  useEffect(() => {
    const activeIds = (query.data ?? []).map((a) => a.id);
    const next = pruneDismissedIds(dismissedIds, activeIds);
    if (next.length !== dismissedIds.length) {
      writeDismissedIds(next);
      setDismissedIds(next);
    }
  }, [query.data, dismissedIds]);

  /** Hide one announcement until it leaves the active set. */
  const dismiss = useCallback((id: string) => {
    setDismissedIds((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      writeDismissedIds(next);
      return next;
    });
  }, []);

  /** Hide every currently active announcement at once. */
  const dismissAll = useCallback(() => {
    const ids = (query.data ?? []).map((a) => a.id);
    setDismissedIds((prev) => {
      const next = Array.from(new Set([...prev, ...ids]));
      writeDismissedIds(next);
      return next;
    });
  }, [query.data]);

  /** Restore every dismissed announcement (useful for QA / account resets). */
  const resetDismissals = useCallback(() => {
    writeDismissedIds([]);
    setDismissedIds([]);
  }, []);

  return {
    announcements,
    allActiveCount: query.data?.length ?? 0,
    isLoading: query.isLoading,
    isError: query.isError,
    dismiss,
    dismissAll,
    resetDismissals,
    refetch: query.refetch,
  };
}
