import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  InfoPanel,
} from "kaleido-ui";
import { useState } from "react";
import { LegalLinks } from "@/components/LegalLinks";
import { hasMainnetAccount } from "@/lib/wallet/accounts";
import { useWalletStore } from "@/store/wallet-store";

/**
 * Beta notice on the dashboard. It asks once for acceptance of the Terms of
 * Use and Privacy Policy (`betaAckAt`), and once more, as soon as any account
 * is on mainnet, for acknowledgement that real funds are at risk
 * (`mainnetRiskAckAt`). A test-network wallet sees the terms only, and the
 * risk warning the first time one of its accounts is switched to mainnet.
 *
 * Deliberately inescapable: no overlay/Escape dismissal and the built-in close
 * X is hidden, so the single button is the only way past it. Closing the popup
 * instead leaves the acknowledgement unset and the notice returns.
 */
export function BetaNoticeDialog() {
  const betaAckAt = useWalletStore((state) => state.betaAckAt);
  const mainnetRiskAckAt = useWalletStore((state) => state.mainnetRiskAckAt);
  const acknowledgeBeta = useWalletStore((state) => state.acknowledgeBeta);
  const onMainnet = useWalletStore((state) => hasMainnetAccount(state.accounts));
  const [accepted, setAccepted] = useState(false);

  const needsTerms = betaAckAt === null;
  const needsRisk = onMainnet && mainnetRiskAckAt === null;

  return (
    <Dialog open={needsTerms || needsRisk}>
      <DialogContent
        className="w-[calc(100%-2rem)] max-w-sm [&>button:last-child]:hidden"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        {onMainnet ? (
          <>
            <DialogHeader className="text-center">
              <DialogTitle>Real funds at risk</DialogTitle>
              <DialogDescription>
                Your Bitcoin, Lightning, RGB, Liquid, Spark and Arkade accounts can hold real funds
                on mainnet.
              </DialogDescription>
            </DialogHeader>
            <InfoPanel tone="warning" icon="warning">
              Bugs can lose money, and Bitcoin transactions cannot be reversed. Only load amounts
              you can afford to lose. Back up RGB too: the recovery phrase alone cannot restore its
              assets.
            </InfoPanel>
          </>
        ) : (
          <DialogHeader className="text-center">
            <DialogTitle>Test networks</DialogTitle>
            <DialogDescription>
              Your accounts are on test networks, where coins have no value. If you switch an
              account to mainnet, you will be asked to confirm the risks first.
            </DialogDescription>
          </DialogHeader>
        )}

        {needsTerms && (
          <>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-card p-4">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(event) => setAccepted(event.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-black [color-scheme:dark]"
              />
              <span className="text-sm text-muted-foreground">
                I have read and accept the Terms of Use and the Privacy Policy
              </span>
            </label>
            <LegalLinks />
          </>
        )}

        <DialogFooter>
          <Button
            variant="cta"
            size="cta-lg"
            disabled={needsTerms && !accepted}
            onClick={() => void acknowledgeBeta(onMainnet)}
          >
            I understand
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
