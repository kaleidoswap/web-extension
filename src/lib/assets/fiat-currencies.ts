/**
 * The fiat currencies the wallet can price BTC in.
 *
 * One list, three consumers: the Settings preference, the send amount field and
 * the receive amount field. They have to agree — a currency offered for entry
 * that the price fetch doesn't ask for converts against nothing.
 */

export interface FiatCurrency {
  code: string;
  symbol: string;
}

export const FIAT_CURRENCIES: readonly FiatCurrency[] = [
  { code: "USD", symbol: "$" },
  { code: "EUR", symbol: "€" },
  { code: "GBP", symbol: "£" },
  { code: "JPY", symbol: "¥" },
  { code: "CHF", symbol: "₣" },
  { code: "CAD", symbol: "C$" },
  { code: "CNY", symbol: "CN¥" },
  { code: "KRW", symbol: "₩" },
];

export const FIAT_CURRENCY_CODES: readonly string[] = FIAT_CURRENCIES.map(({ code }) => code);

/** A missing quote disables conversion for that currency. */
export function btcRateFor(prices: Record<string, number>, currency: string): number {
  const rate = prices[currency.toUpperCase()];
  return Number.isFinite(rate) && rate > 0 ? rate : 0;
}

export function fiatSymbol(code: string): string {
  return FIAT_CURRENCIES.find((currency) => currency.code === code)?.symbol ?? code;
}
