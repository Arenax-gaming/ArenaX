"use client";

import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useNavigationGuard } from "@/hooks/useNavigationGuard";

interface SettingsUnsavedChangesGuardProps {
  /** True while the form differs from the last saved snapshot. */
  when: boolean;
}

/**
 * Asks before leaving a settings page with unsaved edits (Issue #1488).
 * Covers in-app links, browser back/forward, and tab close/reload.
 */
export function SettingsUnsavedChangesGuard({
  when,
}: SettingsUnsavedChangesGuardProps) {
  const { isBlocked, confirm, cancel } = useNavigationGuard(when);

  return (
    <ConfirmDialog
      isOpen={when && isBlocked}
      title="Unsaved changes"
      description="You have unsaved changes. Leave anyway?"
      confirmLabel="Leave"
      cancelLabel="Stay"
      variant="warning"
      onConfirm={confirm}
      onCancel={cancel}
    />
  );
}
