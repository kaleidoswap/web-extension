// Types for the guard so its spec can be held to the zero-error bar that
// check-test-types.mjs applies to new files.
export declare function resolveAccessKey(cwd?: string): string;

export interface FeedbackTransportCheck {
  ok: boolean;
  error: string;
  transport: "web3forms" | "mailto";
  strict: boolean;
  /** dist-relative paths of the bundles carrying the key. */
  carriers: string[];
}

export declare function runFeedbackTransportCheck(options?: {
  distDir?: string;
  accessKey?: string;
  strict?: boolean;
}): FeedbackTransportCheck;
