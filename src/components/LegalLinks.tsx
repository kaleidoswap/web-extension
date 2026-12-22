export function LegalLinks() {
  return (
    <div className="text-center text-xs text-muted-foreground">
      <nav aria-label="Legal documents" className="flex flex-wrap justify-center gap-4">
        <a
          href="https://kaleidoswap.com/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-4 hover:text-foreground"
        >
          Privacy Policy
        </a>
        <a
          href="https://kaleidoswap.com/terms"
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-4 hover:text-foreground"
        >
          Terms of Use
        </a>
      </nav>
    </div>
  );
}
