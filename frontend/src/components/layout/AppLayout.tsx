"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Navbar } from "@/components/layout/Navbar";
import { MobileHeaderActions } from "@/components/layout/MobileHeaderActions";
import { Logo } from "@/components/common/Logo";
import { ToastContainer } from "@/components/notifications/Toast";
import { OfflineBanner } from "@/components/layout/OfflineBanner";
import { AnnouncementBanner } from "@/components/layout/AnnouncementBanner";
import { SkipLink } from "@/components/ui/SkipLink";
import { BottomNav } from "@/components/ui/BottomNav";
import { PageTransition } from "@/components/layout/PageTransition";
import { KeyboardShortcutsHelp } from "@/components/ui/KeyboardShortcutsHelp";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { SessionTimeoutProvider } from "@/contexts/SessionTimeoutContext";
import { NotificationBadgeEffect } from "@/hooks/useNotificationBadge";
import { SessionExpiryWarningModal } from "@/components/ui/SessionExpiryWarningModal";
import { OPEN_CONSENT_MODAL_EVENT } from "@/components/providers/ConsentBanner";
import { SplashScreen } from "@/components/pwa/SplashScreen";
// #759: next-intl's Link, not next/link. It prefixes the active locale
// automatically, so "/about" resolves to "/en/about" and following a footer
// link never resets the user's language.
import { Link } from "@/i18n/routing";

interface AppLayoutProps {
  children: React.ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  const router = useRouter();
  const tNav = useTranslations("nav");

  // Handle non-help shortcut actions (navigation, etc.)
  const handleShortcutAction = useCallback(
    (id: string) => {
      switch (id) {
        case "nav_home":
          router.push("/");
          break;
        case "nav_tournaments":
          router.push("/tournaments");
          break;
        case "nav_leaderboard":
          router.push("/leaderboard");
          break;
        case "nav_profile":
          router.push("/profile");
          break;
        case "nav_matches":
          router.push("/matches");
          break;
        case "nav_wallet":
          router.push("/wallet");
          break;
        default:
          break;
      }
    },
    [router],
  );

  const { shortcuts, customBindings, isHelpOpen, closeHelp } =
    useKeyboardShortcuts(handleShortcutAction);

  return (
      <SessionTimeoutProvider>
      {/* WCAG 2.4.1: the skip link must be the first focusable element on
          every page, ahead of the splash screen and the offline banner's
          retry button. */}
      <SkipLink targetId="main-content" label={tNav("skipToMain")} />
      <NotificationBadgeEffect />
      <SplashScreen />
      <div className="min-h-screen bg-background font-sans antialiased flex flex-col">
        <OfflineBanner />
        <header className="sticky top-0 z-50 w-full border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
          <div className="container flex h-14 items-center justify-between">
            <Logo className="md:hidden" />
            <Navbar />
            <MobileHeaderActions />
          </div>
        </header>
        {/* #1673: persistent banner for unread system announcements, below
            the top navigation bar. Renders nothing when all active
            announcements have been dismissed. */}
        <AnnouncementBanner />
        <main id="main-content" tabIndex={-1} className="container focus:outline-none py-6 md:py-10 flex-1 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:pb-10" role="main">
          <PageTransition>{children}</PageTransition>
        </main>
        <ToastContainer />
        <BottomNav />

      {/* Global keyboard shortcuts help modal */}
      <KeyboardShortcutsHelp
        shortcuts={shortcuts}
        customBindings={customBindings}
        isOpen={isHelpOpen}
        onClose={closeHelp}
      />
      <footer className="border-t py-8 md:py-10" role="contentinfo">
        <div className="container flex flex-col gap-8">
          {/* Top row: nav + social */}
          <div className="flex flex-col gap-6 sm:flex-row sm:justify-between">
            {/* Nav links */}
            <nav aria-label="Footer navigation" className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
              <Link href="/about" className="text-muted-foreground hover:text-foreground transition-colors">About</Link>
              <Link href="/tournaments" className="text-muted-foreground hover:text-foreground transition-colors">Tournaments</Link>
              <Link href="/leaderboard" className="text-muted-foreground hover:text-foreground transition-colors">Leaderboard</Link>
              <Link href="/reputation" className="text-muted-foreground hover:text-foreground transition-colors">Reputation</Link>
              <Link href="/contact" className="text-muted-foreground hover:text-foreground transition-colors">Contact</Link>
              <Link href="/privacy" className="text-muted-foreground hover:text-foreground transition-colors">Privacy Policy</Link>
              <Link href="/terms" className="text-muted-foreground hover:text-foreground transition-colors">Terms of Service</Link>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent(OPEN_CONSENT_MODAL_EVENT))}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                Manage cookies
              </button>
            </nav>

            {/* Social links */}
            <nav className="flex items-center gap-4" aria-label="ArenaX social media">
              <a href="https://twitter.com/arenaxgg" target="_blank" rel="noopener noreferrer" aria-label="Follow ArenaX on Twitter / X" className="text-muted-foreground hover:text-foreground transition-colors">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.737-8.835L1.254 2.25H8.08l4.253 5.622 5.911-5.622Zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
              </a>
              <a href="https://discord.gg/arenax" target="_blank" rel="noopener noreferrer" aria-label="Join the ArenaX Discord" className="text-muted-foreground hover:text-foreground transition-colors">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
              </a>
              <a href="https://instagram.com/arenaxgg" target="_blank" rel="noopener noreferrer" aria-label="Follow ArenaX on Instagram" className="text-muted-foreground hover:text-foreground transition-colors">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 1 0 0 12.324 6.162 6.162 0 0 0 0-12.324zM12 16a4 4 0 1 1 0-8 4 4 0 0 1 0 8zm6.406-11.845a1.44 1.44 0 1 0 0 2.881 1.44 1.44 0 0 0 0-2.881z"/></svg>
              </a>
            </nav>
          </div>

          {/* Bottom row: copyright */}
          <p className="text-sm text-muted-foreground">
            © {new Date().getFullYear()} ArenaX. All rights reserved.
          </p>
        </div>
      </footer>
      
      {/* JWT-expiry countdown warning — 2 min before the access token expires (#1090) */}
      <SessionExpiryWarningModal />

      </div>
    </SessionTimeoutProvider>
  );
}
