import { cn } from "@/lib/utils";
import { formatListingMoney } from "@/features/marketplace/marketplace-format";

type Fact = { label: string; amount: string | number | null | undefined };
export function FinancialFacts({
  facts,
  currency,
  className,
}: {
  facts: Fact[];
  currency: string;
  className?: string;
}) {
  return (
    <dl
      className={cn(
        "financial-summary grid grid-cols-2 gap-x-4 gap-y-3 py-4",
        className,
      )}
    >
      {facts.map(({ label, amount }, index) => (
        <div
          key={label}
          className={cn(
            "min-w-0",
            index === 0 && facts.length > 2 && "col-span-2",
          )}
        >
          <dt className="text-xs leading-5 text-ink-soft">{label}</dt>
          <dd
            className={cn(
              "mt-1 break-words font-medium text-navy-950 tabular-nums",
              index === 0 ? "text-xl" : "text-base",
            )}
          >
            {amount === undefined
              ? "View listing"
              : formatListingMoney(amount, currency)}
          </dd>
        </div>
      ))}
    </dl>
  );
}
