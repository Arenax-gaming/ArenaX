"use client";

import { ExternalLink } from "lucide-react";
import { CopyButton } from "@/components/common/CopyButton";
import { cn } from "@/lib/utils";
import { stellarExplorerUrl, truncateTxHash } from "@/lib/stellarExplorer";

export interface StellarExplorerLinkProps {
  /** Full transaction hash. */
  hash: string;
  /** Explicit explorer URL (e.g. from the backend); defaults to Stellar Expert for the configured network. */
  href?: string;
  /** Show a copy-to-clipboard button next to the link. */
  showCopy?: boolean;
  className?: string;
}

/**
 * Renders a transaction hash as a truncated (8...8) link to Stellar Expert,
 * on testnet or mainnet according to NEXT_PUBLIC_STELLAR_NETWORK, with an
 * optional copy button that copies the full hash and shows a toast.
 */
export function StellarExplorerLink({
  hash,
  href,
  showCopy = true,
  className,
}: StellarExplorerLinkProps) {
  return (
    <span className={cn("inline-flex items-center gap-1 font-mono", className)}>
      <a
        href={href ?? stellarExplorerUrl(hash)}
        target="_blank"
        rel="noopener noreferrer"
        title={hash}
        aria-label={`View transaction ${hash} on Stellar Expert (opens in new tab)`}
        className="inline-flex items-center gap-1 text-primary hover:underline"
      >
        {truncateTxHash(hash)}
        <ExternalLink className="h-3 w-3" aria-hidden="true" />
      </a>
      {showCopy && (
        <CopyButton
          value={hash}
          label="transaction hash"
          successMessage="Transaction hash copied"
        />
      )}
    </span>
  );
}
