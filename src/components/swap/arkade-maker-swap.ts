import {
  assertSameSwapEnvironment,
  makerAccountId,
  type SwapEnvironment,
} from "@/lib/swap/environments";
import * as api from "@/lib/runtime/background-api-protocol";
import { issueInvoice } from "@/hooks/use-maker-swap";
import {
  buildMakerRoutes,
  sameEndpoint,
  type MakerEstimate,
  type MakerRoute,
} from "./maker-routes";

export interface ArkadeMakerQuote {
  route: MakerRoute;
  environment: SwapEnvironment;
  id: string;
  expiresAt: number;
  provider: string;
  estimate: MakerEstimate;
  invoice?: string;
}

/** An RFQ moves no funds. Freeze the actual solver amounts before confirmation. */
export async function prepareArkadeMakerSwap(
  route: MakerRoute,
  estimate: MakerEstimate,
): Promise<ArkadeMakerQuote> {
  const environment = await assertArkadeRouteEnvironment(route);
  if (route.kind !== "intents") throw new Error("Not an Arkade Intents route");
  const sending = route.from.account === "ARKADE";
  const quote = sending
    ? await api.quoteArkadeIntentsSend(await issueInvoice(route.to.account, estimate.receive))
    : await api.quoteArkadeIntentsReceive(estimate.receive);
  const debit = "fundAmountSats" in quote ? quote.fundAmountSats : quote.payAmountSats;
  const receive = "invoiceAmountSats" in quote ? quote.invoiceAmountSats : quote.expectedAmountSats;
  const expiresAt = "validUntil" in quote ? quote.validUntil : quote.invoiceExpiresAt;
  if (
    ![debit, receive].every((n) => Number.isSafeInteger(n) && n > 0) ||
    debit < receive ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now() / 1000
  ) {
    throw new Error("Invalid or expired solver quote");
  }
  return {
    route,
    environment,
    id: quote.rfqId,
    expiresAt,
    provider:
      quote.solverName || (quote.solverThirdParty ? "External solver" : "Arkade Intents solver"),
    estimate: {
      ...estimate,
      sendSat: debit,
      debitSat: debit,
      receive,
      feeSat: debit - receive,
      invoiceSat: receive,
    },
    ...("invoice" in quote ? { invoice: quote.invoice } : {}),
  };
}

/** Recheck the live corridor before accepting the exact reviewed quote. */
export async function validateArkadeMakerQuote(quote: ArkadeMakerQuote): Promise<void> {
  assertSameSwapEnvironment(quote.environment, await assertArkadeRouteEnvironment(quote.route));
  if (quote.expiresAt <= Date.now() / 1000)
    throw new Error("Quote expired. Review the swap again.");
  const [pairs, card] = await Promise.all([api.listMakerV2Pairs(), api.getArkadeIntentsCard()]);
  const routes = buildMakerRoutes(pairs, {
    bitcoin: false,
    spark: false,
    lightningNode: true,
    externalPay: true,
    externalInvoice: true,
    arkade: true,
    intentsSend: card.status === "live" && Boolean(card.send),
    intentsReceive: card.status === "live" && Boolean(card.receive),
  });
  if (
    !routes.some(
      (r) =>
        r.kind === "intents" &&
        sameEndpoint(r.from, quote.route.from) &&
        sameEndpoint(r.to, quote.route.to),
    )
  ) {
    throw new Error("Route unavailable");
  }
  if (quote.expiresAt <= Date.now() / 1000)
    throw new Error("Quote expired. Review the swap again.");
}

export async function executeArkadeMakerQuote(quote: ArkadeMakerQuote): Promise<void> {
  assertSameSwapEnvironment(quote.environment, await assertArkadeRouteEnvironment(quote.route));
  if (quote.route.from.account === "ARKADE") {
    await api.fundArkadeIntentsSend(quote.id, {
      environment: quote.environment,
      account: quote.route.to.account,
    });
    return;
  }
  if (!quote.invoice) throw new Error("Missing solver invoice");
  // Payment hash (and NWC request id) identifies this one payment on retries.
  if (quote.route.from.account === "EXTERNAL_LN") {
    const payment = await api.lightningNwcPayInvoice({
      bolt11: quote.invoice,
      requestId: `intents:${quote.id}`,
    });
    if (payment.status === "failed" || payment.status === "expired")
      throw new Error("Lightning payment failed");
  } else if (quote.route.from.account === "RGB_LN") {
    const payment = await api.sendPayment(
      {
        invoice: quote.invoice,
        swapContext: { environment: quote.environment, account: "RGB_LN" },
      },
      "RGB_LN",
    );
    if (payment.status === "failed") throw new Error("Lightning payment failed");
  } else {
    throw new Error("Unsupported Lightning account");
  }
}

async function assertArkadeRouteEnvironment(route: MakerRoute): Promise<SwapEnvironment> {
  const state = await api.getMakerV2State();
  const from = makerAccountId(route.from.account);
  const to = makerAccountId(route.to.account);
  assertSameSwapEnvironment(
    state.swapEnvironments?.ARKADE ?? null,
    from ? (state.swapEnvironments?.[from] ?? null) : null,
    to ? (state.swapEnvironments?.[to] ?? null) : null,
  );
  return state.swapEnvironments!.ARKADE!;
}
