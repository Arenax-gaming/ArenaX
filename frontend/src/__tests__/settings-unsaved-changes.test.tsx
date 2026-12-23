/**
 * Unsaved-changes navigation guard on settings pages (Issue #1488).
 */

import React from "react";
import { act, render, renderHook, screen, waitFor, fireEvent } from "@testing-library/react";
import { useSettings } from "@/hooks/useSettings";
import { SettingsUnsavedChangesGuard } from "@/components/settings/SettingsUnsavedChangesGuard";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/lib/api", () => ({
  api: { getSettings: jest.fn(), updateSettings: jest.fn() },
}));
jest.mock("@/components/ui/Toast", () => ({
  toast: { warning: jest.fn(), success: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

import { api } from "@/lib/api";

const mockGetSettings = api.getSettings as jest.Mock;
const mockUpdateSettings = api.updateSettings as jest.Mock;

function clickLink(href: string) {
  const anchor = document.createElement("a");
  anchor.href = href;
  document.body.appendChild(anchor);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  anchor.dispatchEvent(event);
  anchor.remove();
  const prevented = event.defaultPrevented;
  // Keep jsdom from attempting a real navigation when the click wasn't guarded.
  if (!prevented) event.preventDefault();
  return prevented;
}

function SettingsHarness() {
  const { settings, unsavedChanges, updateGame, saveSettings } = useSettings();
  return (
    <div>
      <SettingsUnsavedChangesGuard when={unsavedChanges} />
      <span data-testid="fov">{settings.game.fov}</span>
      <span data-testid="dirty">{String(unsavedChanges)}</span>
      <button onClick={() => updateGame({ fov: settings.game.fov + 5 })}>Change</button>
      <button onClick={() => void saveSettings()}>Save</button>
    </div>
  );
}

describe("useSettings dirty state", () => {
  beforeEach(() => {
    localStorage.clear();
    mockPush.mockClear();
    mockGetSettings.mockReset().mockResolvedValue(null);
    mockUpdateSettings.mockReset().mockResolvedValue({});
  });

  it("tracks changes against the last saved snapshot and clears after save", async () => {
    const { result } = renderHook(() => useSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const savedFov = result.current.settings.game.fov;
    expect(result.current.unsavedChanges).toBe(false);

    act(() => result.current.updateGame({ fov: savedFov + 5 }));
    await waitFor(() => expect(result.current.unsavedChanges).toBe(true));

    // Reverting to the saved value clears dirty state.
    act(() => result.current.updateGame({ fov: savedFov }));
    await waitFor(() => expect(result.current.unsavedChanges).toBe(false));

    act(() => result.current.updateGame({ fov: savedFov + 5 }));
    await waitFor(() => expect(result.current.unsavedChanges).toBe(true));

    let saved = false;
    await act(async () => {
      saved = await result.current.saveSettings();
    });
    expect(saved).toBe(true);
    expect(mockUpdateSettings).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.unsavedChanges).toBe(false));
  });
});

describe("SettingsUnsavedChangesGuard", () => {
  beforeEach(() => {
    localStorage.clear();
    mockPush.mockClear();
    mockGetSettings.mockReset().mockResolvedValue(null);
    mockUpdateSettings.mockReset().mockResolvedValue({});
    window.history.replaceState(null, "", "/settings/game");
  });

  it("confirms before leaving a dirty form; Stay keeps edits and Leave navigates", async () => {
    render(<SettingsHarness />);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    // Clean form: links are not intercepted.
    expect(clickLink("/dashboard")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    await waitFor(() => expect(screen.getByTestId("fov")).toHaveTextContent("105"));

    // Dirty form: link is held and dialog asks.
    let prevented = false;
    act(() => {
      prevented = clickLink("/dashboard");
    });
    expect(prevented).toBe(true);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByText("You have unsaved changes. Leave anyway?")).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();

    // Stay closes the dialog and keeps the edits.
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("fov")).toHaveTextContent("105");

    // Leave completes navigation.
    act(() => {
      clickLink("/dashboard");
    });
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(mockPush).toHaveBeenCalledWith("/dashboard");
  });

  it("intercepts browser back/forward while dirty", async () => {
    render(<SettingsHarness />);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    await waitFor(() => expect(screen.getByTestId("fov")).toHaveTextContent("105"));

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByText("You have unsaved changes. Leave anyway?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("does not prompt after a successful save", async () => {
    render(<SettingsHarness />);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    await waitFor(() => expect(screen.getByTestId("fov")).toHaveTextContent("105"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockUpdateSettings).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("dirty")).toHaveTextContent("false"));

    let prevented = true;
    act(() => {
      prevented = clickLink("/dashboard");
    });
    expect(prevented).toBe(false);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });
});
