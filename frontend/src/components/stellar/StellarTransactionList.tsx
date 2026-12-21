import {
  formatStroops,
  isPrizeDistribution,
  type StellarTransactionRecord,
} from "@/lib/stellarExplorer";
import { StellarExplorerLink } from "./StellarExplorerLink";

interface StellarTransactionListProps {
  transactions: StellarTransactionRecord[];
  emptyLabel?: string;
}

export function StellarTransactionList({
  transactions,
  emptyLabel = "No on-chain transactions recorded yet.",
}: StellarTransactionListProps) {
  if (transactions.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyLabel}</p>;
  }

  return (
    <ul className="space-y-3">
      {transactions.map((tx) => (
        <li
          key={tx.transaction_hash}
          className="flex flex-col gap-1 rounded-2xl border border-border p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <p className="font-medium text-foreground">
              {isPrizeDistribution(tx) ? "Prize distribution" : "Entry fee"} ·{" "}
              {formatStroops(tx.amount, tx.asset_code)}
            </p>
            <StellarExplorerLink
              hash={tx.transaction_hash}
              href={tx.explorer_url}
              className="text-xs"
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
