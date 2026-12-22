import { ProviderRequestError } from "./provider-errors";

/** Raised before a protected operation starts, including when cancelling its prompt. */
export class DappAuthorityChangedError extends ProviderRequestError {
  constructor(message: string) {
    super(message, "AUTHORITY_CHANGED");
  }
}

export type RunWithDappAuthority = <T>(operation: () => T) => Promise<Awaited<T>>;
export type DappAuthority = readonly [origin: AbortSignal, wallet: AbortSignal];

export function assertDappAuthorityCurrent(authority?: DappAuthority): void {
  authority?.forEach((signal) => signal.throwIfAborted());
}

let walletAuthority = new AbortController();
const originAuthorities = new Map<string, AbortController>();

export function getDappWalletAuthority(): AbortSignal {
  return walletAuthority.signal;
}

export function getDappOriginAuthority(origin: string): AbortSignal {
  let authority = originAuthorities.get(origin);
  if (!authority) {
    authority = new AbortController();
    originAuthorities.set(origin, authority);
  }
  return authority.signal;
}

export function invalidateDappWalletAuthority(): void {
  const previous = walletAuthority;
  walletAuthority = new AbortController();
  previous.abort(new DappAuthorityChangedError("The wallet session changed. Retry the request."));
}

export function invalidateDappOriginAuthority(origin: string): void {
  const previous = originAuthorities.get(origin);
  originAuthorities.delete(origin);
  previous?.abort(new DappAuthorityChangedError("Website permissions changed. Retry the request."));
}
