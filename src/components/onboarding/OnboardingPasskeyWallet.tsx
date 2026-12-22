import { OnboardingStepDots } from "./OnboardingStepDots";
import { AlertBanner, Button, Icon, PageHeader, ScrollArea } from "kaleido-ui";

interface Props {
  /** "create" makes a new passkey wallet; "restore" opens an existing one. */
  mode: "create" | "restore";
  available: boolean;
  busy: boolean;
  error: string;
  configured: boolean;
  /** Short wallet ID of the wallet the passkey derived, once configured. */
  walletId?: string | null;
  /** The configured wallet came from "Sign in with an existing passkey". */
  restored?: boolean;
  /** An interrupted registration exists; "Create" retries the same passkey. */
  pending?: boolean;
  /** The last attempt created a passkey that cannot open a wallet (no PRF). */
  leftoverPasskey?: boolean;
  onCreate: () => void;
  onRestore: () => void;
  onPassword: () => void;
  onBack: () => void;
  onContinue: () => void;
  onDiscardPending?: () => void;
  onRejectRestore?: () => void;
}

function WalletIdCard({ walletId, restored }: { walletId: string; restored: boolean }) {
  return (
    <div className="rounded-2xl bg-card p-5" data-testid="passkey-wallet-id-card">
      <Icon name="check_circle" className="text-success text-icon-3xl" />
      <h1 className="mt-4 text-xl font-bold">{restored ? "Wallet found" : "Wallet created"}</h1>
      <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Wallet ID
      </p>
      <p className="mt-1 text-2xl font-bold tracking-widest" data-testid="passkey-wallet-id">
        {walletId}
      </p>
      <p className="mt-3 text-sm text-muted-foreground">
        {restored
          ? "Check that this is the wallet you expect. Each passkey opens a different wallet, even if they have the same name."
          : "Note this wallet ID. When you sign in with a passkey later, check that the same ID is shown."}
      </p>
    </div>
  );
}

export function OnboardingPasskeyWallet(props: Props) {
  const showWalletId = props.configured && !!props.walletId;
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <PageHeader
        title="Your wallet, your passkey"
        onBack={showWalletId ? undefined : props.onBack}
        right={<OnboardingStepDots count={2} index={0} />}
      />
      <ScrollArea className="flex-1" viewportClassName="space-y-5 px-5 py-6">
        {showWalletId ? (
          <WalletIdCard walletId={props.walletId!} restored={!!props.restored} />
        ) : props.mode === "restore" ? (
          <div className="rounded-2xl bg-card p-5">
            <Icon name="fingerprint" className="text-primary text-icon-3xl" />
            <h1 className="mt-4 text-xl font-bold">Sign in with an existing passkey</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {
                "Restore with the same passkey and the same extension on another device. Web and mobile apps cannot use this passkey. RGB data needs a separate backup."
              }
            </p>
          </div>
        ) : (
          <>
            <div className="rounded-2xl bg-card p-5">
              <Icon name="fingerprint" className="text-primary text-icon-3xl" />
              <h1 className="mt-4 text-xl font-bold">Create with passkey</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                {
                  "Open your wallet with your device PIN or biometrics. No wallet password required."
                }
              </p>
            </div>
            <AlertBanner variant="warning" className="bg-warning/10">
              {
                "Keep this passkey. A new passkey creates a different wallet. If you lose it without a recovery phrase backup, you lose access to your funds."
              }
            </AlertBanner>
            <p className="text-sm text-muted-foreground">
              {
                "Restore with the same passkey and the same extension on another device. Web and mobile apps cannot use this passkey. RGB data needs a separate backup."
              }
            </p>
          </>
        )}
        {props.pending && !props.configured && (
          <div data-testid="passkey-pending-notice">
            <AlertBanner variant="info" className="bg-info/10">
              {
                "A passkey setup was not finished. “Create with passkey” continues it with the same passkey, so no extra passkey is created."
              }
            </AlertBanner>
          </div>
        )}
        {props.error && <AlertBanner variant="error">{props.error}</AlertBanner>}
        {props.leftoverPasskey && !props.configured && (
          <div data-testid="passkey-leftover-hint">
            <AlertBanner variant="warning" className="bg-warning/10">
              {
                "A passkey named “KaleidoSwap Wallet” may remain in your passkey manager. It cannot open a wallet, so you can delete it."
              }
            </AlertBanner>
          </div>
        )}
        {!props.available && (
          <AlertBanner variant="warning" className="bg-warning/10">
            {"Passkeys are unavailable here. Use a recovery phrase instead."}
          </AlertBanner>
        )}
        <div className="flex flex-col gap-3">
          {props.configured ? (
            <>
              <Button variant="cta" size="cta-lg" onClick={props.onContinue} disabled={props.busy}>
                Continue
              </Button>
              {props.restored && props.onRejectRestore && (
                <Button
                  variant="surface"
                  size="cta-lg"
                  className="h-auto min-h-[60px] whitespace-normal py-3 text-base"
                  onClick={props.onRejectRestore}
                  disabled={props.busy}
                >
                  Not this wallet? Use another passkey
                </Button>
              )}
            </>
          ) : props.mode === "restore" ? (
            <>
              <Button
                variant="cta"
                size="cta-lg"
                onClick={props.onRestore}
                disabled={props.busy || !props.available}
              >
                <Icon name="fingerprint" />
                {props.busy ? "Follow your device prompt…" : "Sign in with an existing passkey"}
              </Button>
              <Button variant="link" size="cta-lg" onClick={props.onPassword} disabled={props.busy}>
                Use a recovery phrase and password
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="cta"
                size="cta-lg"
                onClick={props.onCreate}
                disabled={props.busy || !props.available}
              >
                <Icon name="fingerprint" />
                {props.busy ? "Follow your device prompt…" : "Create with passkey"}
              </Button>
              {props.pending && props.onDiscardPending && (
                <Button
                  variant="surface"
                  size="cta-lg"
                  className="h-auto min-h-[60px] whitespace-normal py-3 text-base"
                  onClick={props.onDiscardPending}
                  disabled={props.busy}
                >
                  Discard and use a new passkey
                </Button>
              )}
              <Button variant="link" size="cta-lg" onClick={props.onPassword} disabled={props.busy}>
                Use a recovery phrase and password
              </Button>
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
