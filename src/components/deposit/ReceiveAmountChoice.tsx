import { isPositiveReceiveAmount } from "./amount-helpers";
import { useEffect, type ReactNode } from "react";

/** A blank optional amount leaves the amount up to the sender. */
export function ReceiveAmountChoice({
  amount,
  precision,
  required = false,
  onValidityChange,
  children,
}: {
  amount: string;
  precision?: number;
  required?: boolean;
  onValidityChange?: (valid: boolean) => void;
  children: ReactNode;
}) {
  const valid = (!required && amount.trim() === "") || isPositiveReceiveAmount(amount, precision);
  useEffect(() => {
    onValidityChange?.(valid);
  }, [valid, onValidityChange]);
  return (
    <div className="space-y-2">
      {children}
      {!valid &&
        // An untouched required field is a prompt, not a mistake.
        (amount.trim() === "" ? (
          <p className="text-xs text-white/60">Enter an amount greater than zero.</p>
        ) : (
          <p role="alert" className="text-xs text-danger">
            Enter an amount greater than zero.
          </p>
        ))}
    </div>
  );
}
