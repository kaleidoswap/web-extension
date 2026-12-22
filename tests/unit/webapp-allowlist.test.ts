/**
 * The web-page request allowlist must never let a page create a swap.
 *
 * A page that could make the extension create swaps would be creating them in
 * the user's name, with the user's funds. Swap and
 * maker routes therefore stay internal to the extension's own UI
 * (`handleRouteMessage`) and never appear in `VALID_WEBAPP_REQUEST_TYPES`.
 *
 * One exception, named below: `window.rgb.createReverseSwap` lets a page ask
 * for a Lightning to USDT-RGB swap the wallet claims itself, because a page has
 * no other way to receive an RGB payout. Each swap opens its own prompt (under
 * the dApp confirmation limit), moves no funds when created, and is readable
 * only by the origin that created it.
 */
import { describe, expect, it } from "vitest";
import { VALID_WEBAPP_REQUEST_TYPES } from "@/background/messages";
import { BACKGROUND_ACTIONS } from "@/protocols/types/messages";

/**
 * Names that mark a message as reaching a maker or creating a swap: the
 * maker-rs v2 venue (`MAKER_V2_*`), the legacy RGB maker (`INIT_SWAP`,
 * `EXECUTE_SWAP`, `GET_MARKET_QUOTE`, `TAKER_WHITELIST`, ...), Arkade intents
 * (`ARK_INTENTS_*`, a maker `/v1/swap` through `@arkade-os/swap`), Flashnet and
 * Orchestra. Deliberately broad: a false positive costs a rename, a false
 * negative lets a page spend the user's swap budget.
 */
const MAKER_OR_SWAP =
  /SWAP|MAKER|TAKER|QUOTE|RFQ|ORDER|MARKET|TRADING_PAIRS|ORCHESTRA|FLASHNET|ARK_INTENTS|BOLTZ|VENUE/;

/** Page request types allowed to reach the maker, each behind its own prompt or origin check. */
const PAGE_SWAP_TYPES = new Set(["RGB_CREATE_REVERSE_SWAP", "RGB_GET_REVERSE_SWAP"]);

const makerOrSwapActions = BACKGROUND_ACTIONS.filter((action) => MAKER_OR_SWAP.test(action));

describe("VALID_WEBAPP_REQUEST_TYPES", () => {
  it("recognises the extension's own maker and swap routes", () => {
    // Guards the pattern itself: if these stop matching, the checks below
    // pass without checking anything.
    expect(makerOrSwapActions).toEqual(
      expect.arrayContaining([
        "MAKER_V2_QUOTE_SUBMARINE",
        "MAKER_V2_FUND_SUBMARINE",
        "INIT_SWAP",
        "EXECUTE_SWAP",
        "CONFIRM_SWAP",
        "GET_MARKET_QUOTE",
        "ARK_INTENTS_QUOTE_SEND",
        "ARK_INTENTS_FUND_SEND",
        "ORCHESTRA_SPARK_FUND",
        "ORCHESTRA_SPARK_QUOTE",
        "ORCHESTRA_SUBMIT_ORDER",
      ]),
    );
  });

  it("contains none of the extension's maker or swap routes", () => {
    expect(makerOrSwapActions.filter((action) => VALID_WEBAPP_REQUEST_TYPES.has(action))).toEqual(
      [],
    );
  });

  it("contains no request type named like a maker or swap route", () => {
    // Catches a web-only type added later (say a `WEBBTC_SWAP`) that is not a
    // background action and so escapes the check above.
    expect(
      [...VALID_WEBAPP_REQUEST_TYPES].filter(
        (type) => MAKER_OR_SWAP.test(type) && !PAGE_SWAP_TYPES.has(type),
      ),
    ).toEqual([]);
  });

  it("names its page swap exceptions exactly", () => {
    expect([...PAGE_SWAP_TYPES].every((type) => VALID_WEBAPP_REQUEST_TYPES.has(type))).toBe(true);
    expect(PAGE_SWAP_TYPES.has("RGB_CREATE_REVERSE_SWAP")).toBe(true);
    expect(PAGE_SWAP_TYPES.size).toBe(2);
  });
});
