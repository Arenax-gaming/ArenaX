/**
 * Skip-to-main-content link (Issue #1676, WCAG 2.4.1 Bypass Blocks).
 *
 * Covers the SkipLink component itself and two layout invariants it relies
 * on: AppLayout renders it before anything else focusable, and no page adds
 * a second <main> landmark inside AppLayout's #main-content.
 */

import fs from "fs";
import path from "path";
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { SkipLink } from "@/components/ui/SkipLink";
import { a11yAnalytics } from "@/lib/accessibility";

jest.mock("@/lib/accessibility", () => ({
  a11yAnalytics: { track: jest.fn() },
}));

beforeAll(() => {
  // jsdom does not implement scrolling.
  Element.prototype.scrollIntoView = jest.fn();
});

function renderWithTarget(targetProps: React.HTMLAttributes<HTMLElement> = {}) {
  return render(
    <>
      <SkipLink targetId="main-content" />
      <nav>
        <a href="/a">A</a>
        <a href="/b">B</a>
      </nav>
      <main id="main-content" {...targetProps}>
        content
      </main>
    </>,
  );
}

describe("SkipLink", () => {
  it("links to the target id with the default label", () => {
    renderWithTarget();
    const link = screen.getByRole("link", { name: "Skip to main content" });
    expect(link).toHaveAttribute("href", "#main-content");
  });

  it("uses a translated label when one is passed", () => {
    render(<SkipLink targetId="main-content" label="Aller au contenu principal" />);
    expect(
      screen.getByRole("link", { name: "Aller au contenu principal" }),
    ).toBeInTheDocument();
  });

  it("moves focus to the main element when activated", () => {
    renderWithTarget();
    fireEvent.click(screen.getByRole("link", { name: "Skip to main content" }));

    const main = screen.getByRole("main");
    expect(main).toHaveFocus();
    expect(main).toHaveAttribute("tabindex", "-1");
    expect(a11yAnalytics.track).toHaveBeenCalledWith("skip_link_used", "main-content");
  });

  it("keeps an existing tabindex on the target", () => {
    renderWithTarget({ tabIndex: 0 });
    fireEvent.click(screen.getByRole("link", { name: "Skip to main content" }));
    expect(screen.getByRole("main")).toHaveAttribute("tabindex", "0");
  });

  it("does not throw when the target is missing", () => {
    render(<SkipLink targetId="does-not-exist" />);
    expect(() =>
      fireEvent.click(screen.getByRole("link", { name: "Skip to main content" })),
    ).not.toThrow();
  });
});

describe("layout invariants", () => {
  const SRC = path.resolve(__dirname, "..");

  it("AppLayout renders the translated SkipLink before any other content", () => {
    const layout = fs.readFileSync(
      path.join(SRC, "components/layout/AppLayout.tsx"),
      "utf8",
    );
    const body = layout.slice(layout.indexOf("<SessionTimeoutProvider>"));
    const firstElement = body
      .slice("<SessionTimeoutProvider>".length)
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .match(/<([A-Za-z]+)/);

    expect(firstElement?.[1]).toBe("SkipLink");
    expect(body).toContain('label={tNav("skipToMain")}');
    expect(layout).toMatch(/<main id="main-content" tabIndex=\{-1\}/);
  });

  it("no page or component other than AppLayout renders a <main> landmark", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "__tests__" && entry.name !== "node_modules") walk(full);
        } else if (/\.tsx$/.test(entry.name) && !/\.(test|stories)\.tsx$/.test(entry.name)) {
          const rel = path.relative(SRC, full);
          if (rel === path.join("components", "layout", "AppLayout.tsx")) continue;
          // Ignore usage examples inside doc comments.
          const code = fs
            .readFileSync(full, "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "");
          if (/<main[\s>]/.test(code)) offenders.push(rel);
        }
      }
    };
    walk(path.join(SRC, "app"));
    walk(path.join(SRC, "components"));

    expect(offenders).toEqual([]);
  });
});
