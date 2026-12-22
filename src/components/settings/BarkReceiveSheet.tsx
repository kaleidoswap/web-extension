import { qrNetworkLogo } from "@/components/shared/qr-network-logo";
import { useCallback, useEffect, useState } from "react";
import { BottomSheet, Button, Icon, Input, Label, QrCode, cn, useToast } from "kaleido-ui";
import { log } from "@/lib/log";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";

/**
 * Receiving into the Bark account.
 *
 * Bark is absent from the shared deposit flow: kaleido-ui's `DepositAccountId`
 * is `'RGB' | 'SPARK' | 'ARKADE' | 'LIQUID'`, and widening it means a design
 * system release plus re-cutting the twenty-hunk dist patch this repo carries.
 * The two rails the adapter serves are built here out of generic primitives
 * instead, and fold into the shared picker whenever that union grows.
 *
 * Boarding is a two-step rail and says so: the on-chain send lands at a funding
 * address, and the amount only becomes a VTXO once it confirms and a board is
 * submitted for it.
 */

type Rail = "address" | "invoice" | "onchain";

interface Boarding {
  address: string;
  minBoardAmountSats: number;
  requiredConfirmations: number;
}

interface BarkReceiveSheetProps {
  open: boolean;
  onClose: () => void;
}

export function BarkReceiveSheet({ open, onClose }: BarkReceiveSheetProps) {
  const { toast } = useToast();
  const [rail, setRail] = useState<Rail>("address");
  const [address, setAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [invoice, setInvoice] = useState("");
  const [boarding, setBoarding] = useState<Boarding | null>(null);
  const [loading, setLoading] = useState(false);

  const loadAddress = useCallback(async () => {
    setLoading(true);
    try {
      const result = await backgroundApi.getReceiveAddress(undefined, "BARK");
      setAddress(result.address);
    } catch (error) {
      log.error("[Bark] receive address failed:", error);
      toast({
        title: "Could not get an address",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const loadBoarding = useCallback(async () => {
    setLoading(true);
    try {
      const info = await backgroundApi.getBarkBoarding();
      setBoarding(info);
    } catch (error) {
      log.error("[Bark] boarding address failed:", error);
      toast({
        title: "Could not get a funding address",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (open && rail === "address" && !address) void loadAddress();
    if (open && rail === "onchain" && !boarding) void loadBoarding();
  }, [open, rail, address, boarding, loadAddress, loadBoarding]);

  const handleBoard = async () => {
    setLoading(true);
    try {
      await backgroundApi.barkBoardAll();
      toast({
        title: "Boarding started",
        description: "The funds join the account once the board settles.",
      });
    } catch (error) {
      log.error("[Bark] board failed:", error);
      toast({
        title: "Could not board",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  // Every call to the wallet hands out a fresh address, so the sheet keeps the
  // one it showed until the user asks for another.
  const handleNewAddress = () => {
    setAddress("");
    void loadAddress();
  };

  const handleCreateInvoice = async () => {
    const sats = Number.parseInt(amount, 10);
    if (!Number.isFinite(sats) || sats <= 0) {
      toast({
        title: "Amount required",
        description: "Bark invoices are issued for an exact amount.",
        variant: "destructive",
      });
      return;
    }
    setLoading(true);
    try {
      const result = await backgroundApi.createInvoice({ amount: sats }, "BARK");
      setInvoice(result.invoice);
    } catch (error) {
      log.error("[Bark] invoice failed:", error);
      toast({
        title: "Could not create the invoice",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const copy = async (value: string, what: string) => {
    await navigator.clipboard.writeText(value);
    toast({ title: "Copied", description: `${what} copied to the clipboard.` });
  };

  const shown =
    rail === "address" ? address : rail === "invoice" ? invoice : (boarding?.address ?? "");

  return (
    <BottomSheet open={open} onClose={onClose} title="Receive to Bark">
      <div className="space-y-4 pb-2">
        <div className="flex gap-2">
          {(
            [
              { id: "address" as const, label: "Bark address" },
              { id: "invoice" as const, label: "Lightning" },
              { id: "onchain" as const, label: "On-chain" },
            ] satisfies { id: Rail; label: string }[]
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setRail(option.id)}
              className={cn(
                "flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors",
                rail === option.id
                  ? "border-network-arkade/40 bg-network-arkade/10 text-network-arkade"
                  : "border-border text-muted-foreground hover:border-network-arkade/25",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>

        {rail === "invoice" && !invoice && (
          <div className="space-y-2">
            <Label htmlFor="bark-receive-amount">Amount in sats</Label>
            <Input
              id="bark-receive-amount"
              inputMode="numeric"
              placeholder="0"
              value={amount}
              onChange={(event) => setAmount(event.target.value.replace(/[^0-9]/g, ""))}
            />
            <Button className="w-full" onClick={handleCreateInvoice} disabled={loading}>
              {loading ? "Creating…" : "Create invoice"}
            </Button>
          </div>
        )}

        {shown && (
          <div className="space-y-3">
            <div className="flex justify-center rounded-xl bg-card/60 p-4">
              <QrCode
                value={shown}
                size={180}
                tone="onDark"
                logoSrc={qrNetworkLogo(
                  rail === "invoice" ? "lightning" : rail === "onchain" ? "onchain" : "arkade",
                )}
              />
            </div>
            <p
              className="break-all rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground"
              data-testid="bark-receive-value"
            >
              {shown}
            </p>
            {rail === "onchain" && boarding && (
              <p className="text-xs text-muted-foreground">
                {`Send at least ${boarding.minBoardAmountSats.toLocaleString()} sats here. It becomes spendable in the account once it has ${boarding.requiredConfirmations} confirmation${boarding.requiredConfirmations === 1 ? "" : "s"} and the board settles.`}
              </p>
            )}

            <div className="flex gap-2">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => copy(shown, rail === "invoice" ? "Invoice" : "Address")}
              >
                <Icon name="content_copy" size="sm" className="mr-1" />
                Copy
              </Button>
              {rail === "onchain" ? (
                <Button
                  variant="outline"
                  className="flex-1"
                  onClick={handleBoard}
                  disabled={loading}
                >
                  {loading ? "Boarding…" : "Board now"}
                </Button>
              ) : rail === "address" ? (
                <Button variant="outline" className="flex-1" onClick={handleNewAddress}>
                  New address
                </Button>
              ) : (
                <Button
                  variant="outline"
                  className="flex-1"
                  onClick={() => {
                    setInvoice("");
                    setAmount("");
                  }}
                >
                  New invoice
                </Button>
              )}
            </div>
          </div>
        )}

        {rail === "address" && !address && loading && (
          <p className="text-center text-xs text-muted-foreground">Getting an address…</p>
        )}
      </div>
    </BottomSheet>
  );
}
