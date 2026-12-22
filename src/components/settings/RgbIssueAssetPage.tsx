import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, FilterChipGroup, Input, Label, useToast } from "kaleido-ui";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import {
  MAX_RGB_ATTACHMENTS,
  MAX_RGB_MEDIA_BYTES,
  RGB_MEDIA_MIME,
  bytesToBase64,
  type RgbIssueSchema,
  type RgbMediaPayload,
} from "@/protocols/rgb-l1/collectibles";
import { SettingsShell } from "./SettingsShell";

type PickedFile = RgbMediaPayload & { fileName: string; size: number };

async function readPickedFile(file: File): Promise<PickedFile> {
  const mime = (file.type || "").toLowerCase();
  if (!RGB_MEDIA_MIME.test(mime)) throw new Error(`Unsupported file type: ${file.name}`);
  if (file.size === 0) throw new Error(`${file.name} is empty`);
  if (file.size > MAX_RGB_MEDIA_BYTES) {
    throw new Error(`${file.name} is larger than ${MAX_RGB_MEDIA_BYTES / 1024} KiB`);
  }
  const data = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  return { data, mime, fileName: file.name, size: file.size };
}

/**
 * Issue a new asset on the node-less RGB-L1 (wasm) wallet: a fungible NIA, a
 * UDA (one collectible token with a media and attachments) or a CFA (a
 * fungible collectible series with a media). Issuance needs a colorable UTXO
 * and writes RGB state that can't be rebuilt from the seed — the background
 * schedules a VSS backup after every successful issue.
 */
export function RgbIssueAssetPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const goBack = useWalletStore((s) => s.goBack);
  const loadAssets = useWalletStore((s) => s.loadAssets);

  const [schemas, setSchemas] = useState<RgbIssueSchema[]>(["nia"]);
  const [schema, setSchema] = useState<RgbIssueSchema>("nia");
  const [ticker, setTicker] = useState("");
  const [name, setName] = useState("");
  const [details, setDetails] = useState("");
  const [supply, setSupply] = useState("1");
  const [precision, setPrecision] = useState("0");
  const [media, setMedia] = useState<PickedFile | null>(null);
  const [attachments, setAttachments] = useState<PickedFile[]>([]);
  const [issuing, setIssuing] = useState(false);
  const [issuedAssetId, setIssuedAssetId] = useState<string | null>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    void backgroundApi
      .getRgbIssueSchemas()
      .then((s) => {
        if (cancelled) return;
        const known = s.filter(
          (x): x is RgbIssueSchema => x === "nia" || x === "uda" || x === "cfa",
        );
        if (known.length > 0) setSchemas(known);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const isUda = schema === "uda";
  const isCfa = schema === "cfa";
  const tickerValid = isCfa || /^[A-Z][A-Z0-9]{0,7}$/.test(ticker);
  const nameValid = name.trim().length > 0 && name.trim().length <= 32;
  const supplyNum = Number(supply);
  const supplyValid = isUda || (Number.isInteger(supplyNum) && supplyNum > 0);
  const precisionNum = Number(precision);
  const precisionValid =
    isUda || (Number.isInteger(precisionNum) && precisionNum >= 0 && precisionNum <= 18);
  const canIssue = tickerValid && nameValid && supplyValid && precisionValid && !issuing;

  const pickFiles = async (files: FileList | null, target: "media" | "attachments") => {
    if (!files || files.length === 0) return;
    try {
      const picked = await Promise.all(Array.from(files).map(readPickedFile));
      if (target === "media") {
        setMedia(picked[0] ?? null);
      } else {
        setAttachments((prev) => [...prev, ...picked].slice(0, MAX_RGB_ATTACHMENTS));
      }
    } catch (error) {
      toast({
        title: "File not added",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    }
  };

  const handleIssue = async () => {
    if (!canIssue) return;
    setIssuing(true);
    setIssuedAssetId(null);
    const toPayload = (f: PickedFile | null) => (f ? { data: f.data, mime: f.mime } : null);
    try {
      const result = isUda
        ? await backgroundApi.issueRgbAsset({
            schema: "uda",
            ticker,
            name: name.trim(),
            details: details.trim() || null,
            media: toPayload(media),
            attachments: attachments.map((a) => ({ data: a.data, mime: a.mime })),
          })
        : isCfa
          ? await backgroundApi.issueRgbAsset({
              schema: "cfa",
              name: name.trim(),
              details: details.trim() || null,
              precision: precisionNum,
              amounts: [supplyNum],
              media: toPayload(media),
            })
          : await backgroundApi.issueRgbAsset({
              ticker,
              name: name.trim(),
              precision: precisionNum,
              amounts: [supplyNum],
            });
      setIssuedAssetId(result.assetId ?? null);
      toast({
        title: "Asset issued",
        description: t("toasts.assetInWallet", { ticker: isCfa ? name.trim() : ticker }),
      });
      void loadAssets({ force: true }).catch(() => {});
    } catch (error) {
      log.error("[RGB issue] issuance failed:", error);
      const message = error instanceof Error ? error.message : "";
      // rgb-lib's "insufficient allocations" means no colorable UTXO is free.
      const needsUtxos = /allocat|utxo/i.test(message);
      toast({
        title: "Issuance failed",
        description: needsUtxos
          ? "No colorable UTXO is available. Create UTXOs first, then retry."
          : message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setIssuing(false);
    }
  };

  return (
    <SettingsShell
      accountId="RGB"
      title="Issue asset"
      subtitle="Mint a new asset on the node-less RGB wallet."
      onBack={() => goBack("settings-account-rgb")}
    >
      {schemas.length > 1 && (
        <FilterChipGroup<RgbIssueSchema>
          value={schema}
          onChange={setSchema}
          options={[
            { value: "nia", label: "Fungible" },
            ...(schemas.includes("uda") ? [{ value: "uda" as const, label: "Collectible" }] : []),
            ...(schemas.includes("cfa")
              ? [{ value: "cfa" as const, label: "Collectible series" }]
              : []),
          ]}
        />
      )}

      {!isCfa && (
        <div className="space-y-2">
          <Label htmlFor="rgb-issue-ticker">Ticker</Label>
          <Input
            id="rgb-issue-ticker"
            value={ticker}
            onChange={(e) => setTicker(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
            maxLength={8}
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">1 to 8 uppercase letters or digits.</p>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="rgb-issue-name">Name</Label>
        <Input
          id="rgb-issue-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={32}
          autoComplete="off"
        />
      </div>

      {!isUda && (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor="rgb-issue-supply">Total supply</Label>
            <Input
              id="rgb-issue-supply"
              type="number"
              min={1}
              value={supply}
              onChange={(e) => setSupply(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="rgb-issue-precision">Precision</Label>
            <Input
              id="rgb-issue-precision"
              type="number"
              min={0}
              max={18}
              value={precision}
              onChange={(e) => setPrecision(e.target.value)}
            />
          </div>
        </div>
      )}

      {(isUda || isCfa) && (
        <>
          <div className="space-y-2">
            <Label htmlFor="rgb-issue-details">Description</Label>
            <textarea
              id="rgb-issue-details"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              maxLength={1000}
              rows={3}
              className="w-full rounded-xl border border-white/10 bg-card px-3 py-2 text-sm text-foreground outline-none focus:border-white/30"
            />
          </div>

          <div className="space-y-2">
            <Label className="block">Media</Label>
            <input
              ref={mediaInputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                void pickFiles(e.target.files, "media");
                e.target.value = "";
              }}
            />
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => mediaInputRef.current?.click()}>
                {media ? "Replace file" : "Choose file"}
              </Button>
              {media && (
                <>
                  <span className="min-w-0 flex-1 truncate text-xs text-white/80">
                    {media.fileName}
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => setMedia(null)}>
                    Remove
                  </Button>
                </>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              An image or any file up to 1 MiB, uploaded to the recipient&apos;s proxy on each send.
            </p>
          </div>

          {isUda && (
            <div className="space-y-2">
              <Label className="block">Attachments</Label>
              <input
                ref={attachmentInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  void pickFiles(e.target.files, "attachments");
                  e.target.value = "";
                }}
              />
              {attachments.map((a, i) => (
                <div key={`${a.fileName}-${i}`} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-xs text-white/80">
                    {a.fileName}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              {attachments.length < MAX_RGB_ATTACHMENTS && (
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => attachmentInputRef.current?.click()}
                  >
                    Add attachment
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      <Button onClick={handleIssue} disabled={!canIssue}>
        {issuing ? "Issuing…" : "Issue asset"}
      </Button>
      <p className="text-xs text-muted-foreground">
        Issuance uses a colorable UTXO. Create UTXOs first if none are available.
      </p>
      {isUda && (
        <p className="text-xs text-muted-foreground">
          A collectible is a single token: it cannot be split, and sending it moves the whole token.
        </p>
      )}

      {issuedAssetId && (
        <div className="space-y-1 rounded-xl bg-card/70 p-3 text-sm">
          <Label>Asset ID</Label>
          <p className="break-all font-mono text-xs">{issuedAssetId}</p>
        </div>
      )}
    </SettingsShell>
  );
}

export default RgbIssueAssetPage;
