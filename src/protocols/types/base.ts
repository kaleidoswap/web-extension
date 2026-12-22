/**
 * Base protocol types.
 *
 * The canonical definitions now live in @kaleidoswap/wallet-engine (migration
 * Phase C). This file re-exports them so existing `@/protocols/types/base`
 * imports keep working and the whole extension shares ONE type graph — do NOT
 * add definitions here; edit the shared engine's types instead.
 */
export * from "@kaleidoswap/wallet-engine";
