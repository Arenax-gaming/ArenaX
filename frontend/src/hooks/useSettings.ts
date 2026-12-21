"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type {
  UserSettings,
  AccountSettings,
  GamePreferences,
  NotificationPreference,
  PrivacySettings,
  AccessibilityOptions,
  ThemeSettings,
  ValidationError,
  SettingsExport,
  LinkedAccount,
  LinkedPlatform,
} from "@/types/settings";
import { API_BASE } from "@/lib/constants";
import {
  encryptSettingsText,
  decryptSettingsText,
  isEncryptedSettingsExport,
} from "@/lib/settingsCrypto";
import { mockUserSettings, defaultSettings } from "@/data/settings";
import { api } from "@/lib/api";
import { toast } from "@/components/ui/Toast";

// Local storage keys
const SETTINGS_STORAGE_KEY = "arenax_user_settings";
const SETTINGS_VERSION = "1.0";

// Debounce delay for backend sync (ms)
const SYNC_DEBOUNCE_MS = 800;

// ─── Validation helpers ───────────────────────────────────────────────────────

const validateEmail = (email: string): boolean =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

const validatePassword = (password: string): boolean =>
  password.length >= 8;

// ─── Strip sensitive account fields before syncing to backend ─────────────────

function sanitiseForSync(settings: UserSettings): Record<string, unknown> {
  const { account, ...rest } = settings;
  const safeAccount: Record<string, unknown> = { ...(account as unknown as Record<string, unknown>) };
  delete safeAccount.newPassword;
  delete safeAccount.confirmNewPassword;
  return { ...rest, account: safeAccount };
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export type SyncStatus = "idle" | "syncing" | "error";

export function useSettings() {
  const [settings, setSettings] = useState<UserSettings>(defaultSettings);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [errors, setErrors] = useState<ValidationError[]>([]);
  const [unsavedChanges, setUnsavedChanges] = useState(false);
  const [originalSettings, setOriginalSettings] = useState<UserSettings>(defaultSettings);

  // Track whether the initial load is complete so the debounce doesn't fire
  // on the very first state hydration.
  const isInitialLoad = useRef(true);
  const debounceTimer = useRef<ReturnType<typeof setTimeout>>();

  // ── Load settings on mount ──────────────────────────────────────────────────

  useEffect(() => {
    const loadSettings = async () => {
      // 1. Optimistically load from localStorage so the UI is instant.
      let localSettings: UserSettings = mockUserSettings;
      try {
        const saved = localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (saved) {
          localSettings = JSON.parse(saved) as UserSettings;
        }
      } catch {
        // ignore JSON parse errors
      }
      setSettings(localSettings);
      setOriginalSettings(localSettings);
      setIsLoading(false);

      // 2. Fetch from server and merge (server authoritative for non-account fields).
      try {
        const serverData = await api.getSettings();
        if (serverData && typeof serverData === "object") {
          setSettings((prev) => {
            const merged: UserSettings = {
              ...prev,
              ...(serverData as Partial<UserSettings>),
              // Always keep local account credentials; only take server fields.
              account: prev.account,
            };
            // Persist merged result to localStorage.
            localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(merged));
            return merged;
          });
          setOriginalSettings((prev) => ({
            ...prev,
            ...(serverData as Partial<UserSettings>),
            account: prev.account,
          }));
        }
      } catch {
        // Server fetch failed — silently stay with local data.
      } finally {
        isInitialLoad.current = false;
      }
    };

    loadSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Detect unsaved changes ──────────────────────────────────────────────────

  useEffect(() => {
    setUnsavedChanges(JSON.stringify(settings) !== JSON.stringify(originalSettings));
  }, [settings, originalSettings]);

  // ── Debounced backend sync ──────────────────────────────────────────────────

  const syncToBackend = useCallback(async (data: UserSettings) => {
    setSyncStatus("syncing");
    try {
      await api.updateSettings(sanitiseForSync(data) as Record<string, unknown>);
      setSyncStatus("idle");
    } catch (err) {
      setSyncStatus("error");
      const msg = err instanceof Error ? err.message : "Unknown error";
      toast.warning(`Settings sync failed: ${msg}. Your changes are saved locally.`);
    }
  }, []);

  useEffect(() => {
    // Skip the first render (initial hydration).
    if (isInitialLoad.current) return;

    clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => {
      syncToBackend(settings);
    }, SYNC_DEBOUNCE_MS);

    return () => clearTimeout(debounceTimer.current);
  }, [settings, syncToBackend]);

  // ── Validation ──────────────────────────────────────────────────────────────

  const validateSettings = useCallback((): ValidationError[] => {
    const newErrors: ValidationError[] = [];

    if (!validateEmail(settings.account.email)) {
      newErrors.push({ field: "email", message: "Please enter a valid email address" });
    }

    if (settings.account.newPassword) {
      if (!validatePassword(settings.account.newPassword)) {
        newErrors.push({
          field: "newPassword",
          message: "Password must be at least 8 characters long",
        });
      }
      if (settings.account.newPassword !== settings.account.confirmNewPassword) {
        newErrors.push({
          field: "confirmNewPassword",
          message: "Passwords do not match",
        });
      }
    }

    if (settings.game.fov < 60 || settings.game.fov > 120) {
      newErrors.push({ field: "fov", message: "FOV must be between 60 and 120" });
    }

    if (settings.game.sensitivity < 1 || settings.game.sensitivity > 100) {
      newErrors.push({ field: "sensitivity", message: "Sensitivity must be between 1 and 100" });
    }

    if (settings.accessibility.textScale < 50 || settings.accessibility.textScale > 200) {
      newErrors.push({ field: "textScale", message: "Text scale must be between 50% and 200%" });
    }

    if (settings.accessibility.uiScale < 50 || settings.accessibility.uiScale > 150) {
      newErrors.push({ field: "uiScale", message: "UI scale must be between 50% and 150%" });
    }

    setErrors(newErrors);
    return newErrors;
  }, [settings]);

  // ── Save settings (explicit save + backend sync) ────────────────────────────

  const saveSettings = useCallback(async (): Promise<boolean> => {
    setIsSaving(true);
    const validationErrors = validateSettings();

    if (validationErrors.length > 0) {
      setIsSaving(false);
      return false;
    }

    try {
      // Persist locally first for instant feedback.
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));

      // Flush debounce and sync to backend immediately on explicit save.
      clearTimeout(debounceTimer.current);
      await syncToBackend(settings);

      setOriginalSettings(settings);
      setErrors([]);
      setUnsavedChanges(false);
      return true;
    } catch (error) {
      console.error("Failed to save settings:", error);
      setErrors([{ field: "general", message: "Failed to save settings" }]);
      return false;
    } finally {
      setIsSaving(false);
    }
  }, [settings, validateSettings, syncToBackend]);

  // ── Reset ───────────────────────────────────────────────────────────────────

  const resetSettings = useCallback(() => {
    setSettings(originalSettings);
    setErrors([]);
  }, [originalSettings]);

  const resetToDefaults = useCallback(() => {
    setSettings(defaultSettings);
    setOriginalSettings(defaultSettings);
    setErrors([]);
    setUnsavedChanges(false);
  }, []);

  // ── Section updaters ────────────────────────────────────────────────────────

  const updateAccount = useCallback((updates: Partial<AccountSettings>) => {
    setSettings((prev) => ({ ...prev, account: { ...prev.account, ...updates } }));
  }, []);

  const updateGame = useCallback((updates: Partial<GamePreferences>) => {
    setSettings((prev) => ({ ...prev, game: { ...prev.game, ...updates } }));
  }, []);

  const updateNotifications = useCallback((updates: Partial<NotificationPreference>) => {
    setSettings((prev) => ({ ...prev, notifications: { ...prev.notifications, ...updates } }));
  }, []);

  const updatePrivacy = useCallback((updates: Partial<PrivacySettings>) => {
    setSettings((prev) => ({ ...prev, privacy: { ...prev.privacy, ...updates } }));
  }, []);

  const updateAccessibility = useCallback((updates: Partial<AccessibilityOptions>) => {
    setSettings((prev) => ({ ...prev, accessibility: { ...prev.accessibility, ...updates } }));
  }, []);

  const updateTheme = useCallback((updates: Partial<ThemeSettings>) => {
    setSettings((prev) => ({ ...prev, theme: { ...prev.theme, ...updates } }));
  }, []);

  const updateKeyBinding = useCallback(
    (
      action: string,
      key: string,
      isPrimary: boolean = true,
      modifier?: "Ctrl" | "Shift" | "Alt" | "None"
    ) => {
      setSettings((prev) => {
        const existing = prev.game.controls.find((b) => b.action === action);
        const newControls = existing
          ? prev.game.controls.map((binding) =>
              binding.action === action
                ? {
                    ...binding,
                    ...(isPrimary ? { primaryKey: key } : { secondaryKey: key }),
                    ...(modifier !== undefined ? { modifier } : {}),
                  }
                : binding
            )
          : [
              ...prev.game.controls,
              { action, primaryKey: key, modifier: modifier || "None" },
            ];

        return { ...prev, game: { ...prev.game, controls: newControls } };
      });
    },
    []
  );

  const resetKeyBinding = useCallback((action: string) => {
    const defaultBinding = defaultSettings.game.controls.find((b) => b.action === action);
    if (defaultBinding) {
      setSettings((prev) => ({
        ...prev,
        game: {
          ...prev.game,
          controls: prev.game.controls.map((binding) =>
            binding.action === action ? defaultBinding : binding
          ),
        },
      }));
    }
  }, []);

  // ── Import / export ─────────────────────────────────────────────────────────

  // Builds the plain SettingsExport JSON that backs both plain and encrypted files.
  const buildExportData = useCallback((): SettingsExport => {
    return {
      version: SETTINGS_VERSION,
      exportedAt: new Date().toISOString(),
      settings: {
        game: settings.game,
        notifications: settings.notifications,
        accessibility: settings.accessibility,
        theme: settings.theme,
      },
    };
  }, [settings]);

  /**
   * Serialize settings for backup.
   * - No passphrase: plain JSON (readable anywhere, only back up trusted data).
   * - Passphrase: encrypted with PBKDF2 + AES-256-GCM via the Web Crypto API.
   */
  const exportSettings = useCallback(
    async (passphrase?: string): Promise<string> => {
      const exportData = JSON.stringify(buildExportData(), null, 2);
      if (!passphrase) return exportData;
      return encryptSettingsText(exportData, passphrase);
    },
    [buildExportData],
  );

  /**
   * Restore settings from a backup file.
   * Throws when the file is encrypted and no passphrase (or a wrong one) is given.
   */
  const importSettings = useCallback(
    async (importData: string, passphrase?: string): Promise<boolean> => {
      try {
        let text = importData;
        if (isEncryptedSettingsExport(importData)) {
          text = await decryptSettingsText(importData, passphrase ?? "");
        }

        const parsed = JSON.parse(text) as SettingsExport;
        if (parsed.settings) {
          setSettings((prev) => ({
            ...prev,
            game: { ...prev.game, ...parsed.settings.game },
            notifications: { ...prev.notifications, ...parsed.settings.notifications },
            accessibility: { ...prev.accessibility, ...parsed.settings.accessibility },
            theme: { ...prev.theme, ...parsed.settings.theme },
          }));
          return true;
        }
        return false;
      } catch (error) {
        console.error("Failed to import settings:", error);
        return false;
      }
    },
    [],
  );

  const downloadSettings = useCallback(
    async (passphrase?: string) => {
      const exportData = await exportSettings(passphrase);
      const blob = new Blob([exportData], {
        type: isEncryptedSettingsExport(exportData)
          ? "text/plain"
          : "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const stamp = new Date().toISOString().split("T")[0];
      a.download = isEncryptedSettingsExport(exportData)
        ? `arenax-settings-${stamp}.arenax`
        : `arenax-settings-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    },
    [exportSettings],
  );

  // ── Error accessor ──────────────────────────────────────────────────────────

  const getFieldError = useCallback(
    (field: string): string | undefined =>
      errors.find((e) => e.field === field)?.message,
    [errors]
  );

  const hasErrors = useMemo(() => errors.length > 0, [errors]);

  return {
    // State
    settings,
    isLoading,
    isSaving,
    syncStatus,
    errors,
    unsavedChanges,
    hasErrors,

    // Actions
    saveSettings,
    resetSettings,
    resetToDefaults,
    validateSettings,
    updateAccount,
    updateGame,
    updateNotifications,
    updatePrivacy,
    updateAccessibility,
    updateTheme,
    updateKeyBinding,
    resetKeyBinding,
    exportSettings,
    importSettings,
    downloadSettings,
    getFieldError,
  };
}

// ─── Account deletion (#1634) ─────────────────────────────────────────────────

const DELETION_REASONS = [
  "I no longer want to use the service",
  "I have a duplicate account",
  "Privacy concerns",
  "Too many emails / notifications",
  "Other",
] as const;

export type DeletionReason = (typeof DELETION_REASONS)[number];
export { DELETION_REASONS };

export interface DeleteAccountState {
  /** 1 = reason, 2 = data export, 3 = password confirm */
  step: 1 | 2 | 3;
  reason: DeletionReason | "";
  isExporting: boolean;
  exportError: string | null;
  password: string;
  isDeleting: boolean;
  deleteError: string | null;
}

const INITIAL_DELETE_STATE: DeleteAccountState = {
  step: 1,
  reason: "",
  isExporting: false,
  exportError: null,
  password: "",
  isDeleting: false,
  deleteError: null,
};

export function useDeleteAccount() {
  const [state, setState] = useState<DeleteAccountState>(INITIAL_DELETE_STATE);

  const setStep = (step: 1 | 2 | 3) =>
    setState((s) => ({ ...s, step, deleteError: null }));

  const setReason = (reason: DeletionReason | "") =>
    setState((s) => ({ ...s, reason }));

  const setPassword = (password: string) =>
    setState((s) => ({ ...s, password, deleteError: null }));

  const reset = () => setState(INITIAL_DELETE_STATE);

  /** Downloads the user's full data archive then advances to step 3. */
  const downloadDataExport = useCallback(async () => {
    setState((s) => ({ ...s, isExporting: true, exportError: null }));
    try {
      const blob = await api.requestDataExport();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const stamp = new Date().toISOString().split("T")[0];
      // Prefer the filename the server advertises; fall back to a sensible default.
      a.download = `arenax-data-export-${stamp}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setState((s) => ({
        ...s,
        exportError:
          err instanceof Error ? err.message : "Export failed. Please try again.",
      }));
    } finally {
      setState((s) => ({ ...s, isExporting: false }));
    }
  }, []);

  /**
   * Submits the final deletion request.
   * On success: wipes every localStorage key then redirects to /.
   * On wrong-password: sets deleteError without resetting the modal.
   */
  const confirmDelete = useCallback(async () => {
    if (!state.password) {
      setState((s) => ({ ...s, deleteError: "Please enter your password." }));
      return;
    }

    setState((s) => ({ ...s, isDeleting: true, deleteError: null }));
    try {
      await api.deleteAccount({
        password: state.password,
        reason: state.reason || undefined,
      });

      // Clear all local data before leaving.
      try {
        localStorage.clear();
      } catch {
        // localStorage might be unavailable in some environments.
      }

      window.location.assign("/");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Something went wrong. Please try again.";
      // Surface the error without resetting the modal so the user can retry.
      setState((s) => ({ ...s, deleteError: message, isDeleting: false }));
    }
  }, [state.password, state.reason]);

  return {
    ...state,
    setStep,
    setReason,
    setPassword,
    reset,
    downloadDataExport,
    confirmDelete,
  };
}

// ─── Linked platform accounts (#1710) ─────────────────────────────────────────

export const LINKED_ACCOUNTS_STORAGE_KEY = "arenax_linked_accounts";
const LINK_STATE_KEY = "arenax_link_oauth_state";

export const LINKABLE_PLATFORMS: { id: LinkedPlatform; name: string }[] = [
  { id: "xbox", name: "Xbox Live" },
  { id: "psn", name: "PlayStation Network" },
  { id: "steam", name: "Steam" },
];

function readCachedLinkedAccounts(): LinkedAccount[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(LINKED_ACCOUNTS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as LinkedAccount[]) : [];
  } catch {
    return [];
  }
}

function writeCachedLinkedAccounts(accounts: LinkedAccount[]) {
  try {
    localStorage.setItem(LINKED_ACCOUNTS_STORAGE_KEY, JSON.stringify(accounts));
  } catch {
    // storage unavailable
  }
}

async function linkedAccountsRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}/users/me/linked-accounts${path}`, {
    ...init,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init.headers as Record<string, string>) },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { message?: string }).message ?? `HTTP ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json();
  return ((body as { data?: T }).data ?? body) as T;
}

/**
 * Builds the platform's OAuth / OpenID authorization URL. The callback lands
 * back on the current settings page with `?link_platform=<id>` so the hook can
 * hand the code (or Steam OpenID assertion) to the server to complete linking.
 */
export function buildPlatformAuthUrl(platform: LinkedPlatform, state: string): string {
  const origin = window.location.origin;
  const returnTo = `${origin}${window.location.pathname}?link_platform=${platform}`;

  switch (platform) {
    case "xbox": {
      const params = new URLSearchParams({
        client_id: process.env.NEXT_PUBLIC_XBOX_CLIENT_ID ?? "",
        response_type: "code",
        scope: "XboxLive.signin offline_access",
        redirect_uri: returnTo,
        state,
      });
      return `https://login.live.com/oauth20_authorize.srf?${params.toString()}`;
    }
    case "psn": {
      const base =
        process.env.NEXT_PUBLIC_PSN_AUTH_URL ?? "https://ca.account.sony.com/api/authz/v3/oauth/authorize";
      const params = new URLSearchParams({
        client_id: process.env.NEXT_PUBLIC_PSN_CLIENT_ID ?? "",
        response_type: "code",
        scope: "psn:s2s openid id",
        redirect_uri: returnTo,
        state,
      });
      return `${base}?${params.toString()}`;
    }
    case "steam": {
      const returnWithState = `${returnTo}&state=${encodeURIComponent(state)}`;
      const params = new URLSearchParams({
        "openid.ns": "http://specs.openid.net/auth/2.0",
        "openid.mode": "checkid_setup",
        "openid.return_to": returnWithState,
        "openid.realm": origin,
        "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
        "openid.claimed_id": "http://specs.openid.net/auth/2.0/identifier_select",
      });
      return `https://steamcommunity.com/openid/login?${params.toString()}`;
    }
  }
}

export function useLinkedAccounts() {
  const [linkedAccounts, setLinkedAccounts] = useState<LinkedAccount[]>(() => readCachedLinkedAccounts());
  const [isLoading, setIsLoading] = useState(false);
  const [pendingPlatform, setPendingPlatform] = useState<LinkedPlatform | null>(null);
  const [error, setError] = useState<string | null>(null);

  const commit = useCallback((accounts: LinkedAccount[]) => {
    setLinkedAccounts(accounts);
    writeCachedLinkedAccounts(accounts);
  }, []);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      commit(await linkedAccountsRequest<LinkedAccount[]>(""));
      setError(null);
    } catch {
      // Keep the cached list when the API is unavailable.
    } finally {
      setIsLoading(false);
    }
  }, [commit]);

  /** Starts the platform OAuth flow (full-page redirect). */
  const linkAccount = useCallback((platform: LinkedPlatform) => {
    const state =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2);
    sessionStorage.setItem(LINK_STATE_KEY, JSON.stringify({ platform, state }));
    setPendingPlatform(platform);
    window.location.assign(buildPlatformAuthUrl(platform, state));
  }, []);

  const unlinkAccount = useCallback(
    async (platform: LinkedPlatform) => {
      setPendingPlatform(platform);
      try {
        await linkedAccountsRequest<void>(`/${platform}`, { method: "DELETE" });
        commit(linkedAccounts.filter((a) => a.platform !== platform));
        setError(null);
        toast.success("Account unlinked");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to unlink account");
      } finally {
        setPendingPlatform(null);
      }
    },
    [commit, linkedAccounts],
  );

  // Complete an OAuth/OpenID callback when returning to the settings page.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const platform = params.get("link_platform") as LinkedPlatform | null;

    if (!platform) {
      void refresh();
      return;
    }

    const stored = sessionStorage.getItem(LINK_STATE_KEY);
    sessionStorage.removeItem(LINK_STATE_KEY);
    window.history.replaceState({}, document.title, window.location.pathname);

    let expected: { platform: string; state: string } | null = null;
    try {
      expected = stored ? JSON.parse(stored) : null;
    } catch {
      expected = null;
    }
    if (!expected || expected.platform !== platform || params.get("state") !== expected.state) {
      setError("Account linking failed: invalid or expired state. Please try again.");
      return;
    }
    if (params.get("error")) {
      setError(params.get("error_description") ?? "Account linking was cancelled.");
      return;
    }

    const payload: Record<string, string> = { redirectUri: `${window.location.origin}${window.location.pathname}?link_platform=${platform}` };
    params.forEach((value, key) => {
      if (key === "code" || key.startsWith("openid.")) payload[key] = value;
    });

    setPendingPlatform(platform);
    linkedAccountsRequest<LinkedAccount>(`/${platform}`, { method: "POST", body: JSON.stringify(payload) })
      .then((account) => {
        const next = [...readCachedLinkedAccounts().filter((a) => a.platform !== platform), account];
        commit(next);
        setError(null);
        toast.success(`Linked ${account.username}`);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to link account"))
      .finally(() => setPendingPlatform(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    linkedAccounts,
    isVerified: linkedAccounts.length > 0,
    isLoading,
    pendingPlatform,
    error,
    linkAccount,
    unlinkAccount,
    refresh,
  };
}
