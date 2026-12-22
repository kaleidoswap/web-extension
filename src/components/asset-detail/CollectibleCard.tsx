import { useTranslation } from "react-i18next";
import { Icon } from "kaleido-ui";
import { parseCollectibleDetails } from "@/lib/assets/collectible-details";
import { isRenderableRgbImage, isRenderableRgbVideo, useRgbMediaUrl } from "@/hooks/use-rgb-media";
import type { RgbCollectibleView, RgbMediaRef } from "@/protocols/rgb-l1/collectibles";

function MediaTile({ media, alt, large }: { media: RgbMediaRef; alt: string; large?: boolean }) {
  const url = useRgbMediaUrl(media);
  const size = large
    ? "mx-auto aspect-square w-full max-w-[280px] rounded-2xl"
    : "size-16 rounded-xl";
  // The main artwork keeps its own proportions: a square frame put bars beside
  // portrait cards.
  const artwork = large
    ? "mx-auto block h-auto max-h-[360px] w-auto max-w-full rounded-2xl"
    : `${size} bg-black/30 object-contain`;
  if (url && isRenderableRgbVideo(media)) {
    return (
      <video
        src={url}
        aria-label={alt}
        muted
        loop
        playsInline
        autoPlay
        data-testid="collectible-video"
        className={artwork}
      />
    );
  }
  if (url) {
    return <img src={url} alt={alt} className={artwork} />;
  }
  return (
    <div
      className={`${size} flex flex-col items-center justify-center gap-1 bg-black/30 text-muted-foreground`}
      title={media.mime}
    >
      <Icon
        name={isRenderableRgbImage(media) || isRenderableRgbVideo(media) ? "token" : "description"}
        className="text-icon-md"
      />
      {large && <span className="text-xxs">{media.mime}</span>}
    </div>
  );
}

/** The issuer's details: laid out when they are JSON, as plain text otherwise. */
function CollectibleDetailsView({ details }: { details: string }) {
  const { t } = useTranslation();
  const parsed = parseCollectibleDetails(details);
  if (!parsed) {
    return <p className="whitespace-pre-wrap break-words text-xs text-white/85">{details}</p>;
  }
  const { collection, edition, description, traits } = parsed;
  return (
    <div className="space-y-3" data-testid="collectible-details">
      {(collection || edition) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {collection && (
            <p className="min-w-0 break-words text-sm font-bold text-foreground">{collection}</p>
          )}
          {edition && (
            <span className="max-w-full break-words rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold tabular-nums text-primary">
              {edition}
            </span>
          )}
        </div>
      )}
      {description && (
        <p className="whitespace-pre-wrap break-words text-xs text-white/85">{description}</p>
      )}
      {traits.length > 0 && (
        <details className="group rounded-xl bg-white/[0.04]" data-testid="collectible-traits">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3 text-sm font-semibold text-foreground transition-colors hover:bg-white/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
            {t("collectible.traits", { total: traits.length })}
            <Icon
              name="expand_more"
              className="text-icon-md text-muted-foreground transition-transform group-open:rotate-180"
            />
          </summary>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 px-3 pb-3 pt-1">
            {traits.map((trait, i) => (
              <div key={`${trait.label}-${i}`} className="min-w-0">
                <dt className="break-words text-xxs text-muted-foreground">{trait.label}</dt>
                <dd className="break-words text-sm font-semibold text-foreground">{trait.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}

/** The media, description and attachments of an RGB UDA/CFA. */
export function CollectibleCard({
  collectible,
  name,
}: {
  collectible: RgbCollectibleView;
  name: string;
}) {
  return (
    <section className="space-y-2" data-testid="collectible-card">
      <h2 className="px-1 text-xs font-bold uppercase tracking-widest text-foreground/80">
        {collectible.schema === "Uda" ? "Collectible" : "Collectible series"}
      </h2>
      <div className="space-y-3 rounded-2xl bg-card p-3">
        {collectible.media && <MediaTile media={collectible.media} alt={name} large />}
        {collectible.details && <CollectibleDetailsView details={collectible.details} />}
        {collectible.attachments.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xxs font-semibold uppercase tracking-widest text-muted-foreground">
              Attachments
            </p>
            <div className="flex flex-wrap gap-2">
              {collectible.attachments.map((a, i) => (
                <MediaTile key={`${a.digest}-${i}`} media={a} alt={`${name} attachment ${i + 1}`} />
              ))}
            </div>
          </div>
        )}
        {!collectible.media && !collectible.details && collectible.attachments.length === 0 && (
          <p className="text-xs text-muted-foreground">This collectible has no media.</p>
        )}
      </div>
    </section>
  );
}
