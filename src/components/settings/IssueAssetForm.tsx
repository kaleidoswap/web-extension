import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, cn, Icon, useToast } from "kaleido-ui";
import { useWalletStore } from "@/store/wallet-store";
import {
  parseIssueAssetInput,
  type IssueAssetError,
  type IssueAssetNetwork,
} from "@/components/dashboard/network-dashboard-model";

const FIELD_CLASS =
  "w-full rounded-xl bg-muted/40 px-3 py-2 text-sm text-white/90 placeholder:text-white/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

const ERROR_FIELD: Record<IssueAssetError, "ticker" | "name" | "precision" | "supply" | "domain"> =
  {
    ticker: "ticker",
    liquidTicker: "ticker",
    name: "name",
    nameAscii: "name",
    precision: "precision",
    liquidPrecision: "precision",
    supply: "supply",
    domain: "domain",
  };

/**
 * Collapsible issue-asset form. `onIssue` receives the validated draft with the
 * supply already in base units and resolves with the new asset id.
 */
export function IssueAssetForm({
  network,
  note,
  testId,
  onIssue,
}: {
  network: IssueAssetNetwork;
  note: string;
  testId: string;
  onIssue: (draft: {
    ticker: string;
    name: string;
    precision: number;
    amount: number;
    domain?: string;
  }) => Promise<{ assetId?: string }>;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const loadAssets = useWalletStore((s) => s.loadAssets);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<IssueAssetError | null>(null);
  const errorField = error ? ERROR_FIELD[error] : null;
  const emptyInput = { ticker: "", name: "", precision: "0", supply: "", domain: "" };
  const [input, setInput] = useState(emptyInput);

  const field = (key: keyof typeof input, inputMode?: "numeric" | "decimal" | "url") => (
    <label className="block">
      <span className="text-xxs font-medium text-white/45">
        {t(`networkDashboard.issue.${key}`)}
      </span>
      <input
        value={input[key]}
        inputMode={inputMode}
        autoComplete="off"
        spellCheck={false}
        data-testid={`${testId}-${key}`}
        aria-invalid={errorField === key}
        onChange={(event) => {
          setInput((prev) => ({ ...prev, [key]: event.target.value }));
          setError(null);
        }}
        className={cn(FIELD_CLASS, "mt-1", errorField === key && "ring-2 ring-destructive/60")}
      />
    </label>
  );

  const submittingRef = useRef(false);

  const submit = async () => {
    if (submittingRef.current || busy) return;
    const draft = parseIssueAssetInput(input, network);
    if (!draft.ok) {
      setError(draft.error);
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    try {
      const { ok: _ok, ...params } = draft;
      const result = await onIssue(params);
      toast({ title: t("networkDashboard.issue.issued"), description: result.assetId });
      setInput(emptyInput);
      setOpen(false);
      void loadAssets({ force: true });
    } catch (err) {
      toast({
        title: t("networkDashboard.loadFailed"),
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        data-testid={testId}
        className="w-full"
        onClick={() => setOpen(true)}
      >
        <Icon name="add_circle" size="sm" />
        {t("networkDashboard.issue.title")}
      </Button>
    );
  }

  return (
    <form
      className="space-y-2 rounded-2xl bg-muted/25 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="text-sm font-semibold text-white/90">{t("networkDashboard.issue.title")}</div>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2">
        {field("ticker")}
        {field("precision", "numeric")}
      </div>
      {field("name")}
      {field("supply", "decimal")}
      {network === "liquid" && field("domain", "url")}
      {error && (
        <p role="alert" className="text-xxs text-destructive">
          {t(`networkDashboard.issue.${error}Error`)}
        </p>
      )}
      <p className="text-xs leading-relaxed text-white/45">{note}</p>
      <div className="flex gap-2 pt-1">
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="submit"
          data-testid={`${testId}-submit`}
          className="flex-1 bg-primary text-primary-foreground hover:bg-primary/90"
          disabled={busy}
        >
          {busy ? t("common.processing") : t("networkDashboard.issue.submit")}
        </Button>
      </div>
    </form>
  );
}
