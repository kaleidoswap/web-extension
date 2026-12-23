import { useEffect, useState } from "react";
import { LegalLinks } from "@/components/LegalLinks";
import { Button, Icon, MobileHeroAnimation } from "kaleido-ui";
import { themes } from "kaleido-ui/tokens";

const [BRAND_GRADIENT_START, BRAND_GRADIENT_END] = themes.dark.gradientBrand;

interface OnboardingWelcomeProps {
  onCreateNew: () => void;
  onImport: () => void;
}

const HERO_MAX_SIZE = 340;
const HERO_MIN_SIZE = 145;
/** Height of the title, the three actions, the legal links and the spacing around them. */
const NON_HERO_HEIGHT = 455;
const COMPACT_VIEWPORT_HEIGHT = 700;

export function OnboardingWelcome({ onCreateNew, onImport }: OnboardingWelcomeProps) {
  // A side panel on a 768px-tall laptop screen is about 640px high. The hero
  // gives up height first, so "Import Existing Wallet" never starts below the
  // fold with nothing hinting that the screen scrolls.
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const heroSize = Math.max(
    HERO_MIN_SIZE,
    Math.min(HERO_MAX_SIZE, viewportHeight - NON_HERO_HEIGHT),
  );
  const compact = viewportHeight < COMPACT_VIEWPORT_HEIGHT;

  return (
    <div className="flex h-screen flex-col overflow-y-auto bg-background px-5 py-6">
      {/* One centered cluster — title, hero, and actions sit together in the
          middle of the viewport (not pinned to the edges), with generous
          breathing room between the three groups.

          `m-auto` rather than `justify-center` on the parent: auto margins
          centre the cluster when there is room and collapse when there is not.
          The cluster is taller than a 600px popup, and a centred flex child
          that overflows pushes its own top out of reach — the title was
          clipped and unscrollable. */}
      <div className={`m-auto flex w-full flex-col items-center ${compact ? "gap-6" : "gap-10"}`}>
        <div className="text-center animate-in fade-in slide-in-from-bottom-4 duration-700">
          <p className="text-2xl font-bold text-white leading-tight">Welcome to</p>
          <p
            className="bg-clip-text text-4xl font-bold leading-tight text-transparent"
            style={{
              backgroundImage: `linear-gradient(to right, ${BRAND_GRADIENT_START}, ${BRAND_GRADIENT_END})`,
            }}
          >
            KaleidoSwap
          </p>
        </div>

        <div className="flex items-center justify-center animate-in fade-in zoom-in duration-1000 delay-200 fill-mode-both">
          <MobileHeroAnimation size={heroSize} />
        </div>

        <div className="w-full max-w-sm flex flex-col gap-3 animate-in fade-in slide-in-from-bottom-4 duration-700 delay-300 fill-mode-both">
          <Button
            variant="cta"
            size="cta-lg"
            className="shadow-glow-primary-soft"
            onClick={onCreateNew}
          >
            <Icon name="add_circle" className="text-icon-xl" />
            Create New Wallet
          </Button>
          <Button variant="link" size="cta-lg" onClick={onImport}>
            <Icon name="download" className="text-icon-xl" />
            Import Existing Wallet
          </Button>
          <LegalLinks />
        </div>
      </div>
    </div>
  );
}
