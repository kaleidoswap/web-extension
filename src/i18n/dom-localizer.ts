import { useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { normalizeLanguage, SUPPORTED_LANGUAGES } from "./index";
import {
  areStaticTranslationsLoaded,
  ensureStaticTranslations,
  translateStaticText,
} from "./static/runtime";
import type { AppLanguage } from "./index";

const ATTRIBUTES_TO_LOCALIZE = ["placeholder", "title", "aria-label"] as const;
const SKIP_TEXT_NODE_PARENTS = new Set([
  "SCRIPT",
  "STYLE",
  "TEXTAREA",
  "INPUT",
  "SELECT",
  "OPTION",
  "CODE",
  "PRE",
  "KBD",
]);

/**
 * Sanitize translated text to prevent XSS attacks.
 * Ensures the translation contains only safe text content (no HTML/scripts).
 * @param text - The translated text to sanitize
 * @returns Sanitized text safe for DOM insertion
 */
function sanitizeTranslation(text: string): string {
  // Remove any HTML tags, script tags, and event handlers
  // This is a defense-in-depth measure since translations should be trusted,
  // but protects against future dynamic translation loading scenarios
  const withoutTags = text.replace(/<[^>]*>/g, "");
  const withoutEvents = withoutTags.replace(/on\w+\s*=\s*["'][^"']*["']/gi, "");
  return withoutEvents;
}

const originalTextNodes = new WeakMap<Text, string>();
const originalAttributes = new WeakMap<
  Element,
  Partial<Record<(typeof ATTRIBUTES_TO_LOCALIZE)[number], string>>
>();

function applyWhitespace(original: string, translated: string): string {
  const leading = original.match(/^\s*/)?.[0] ?? "";
  const trailing = original.match(/\s*$/)?.[0] ?? "";
  return `${leading}${sanitizeTranslation(translated)}${trailing}`;
}

function translateWithWhitespace(original: string, language: AppLanguage): string {
  const trimmed = original.trim();
  return applyWhitespace(original, translateStaticText(trimmed, language));
}

function isKnownTranslationOfOriginal(current: string, original: string): boolean {
  return SUPPORTED_LANGUAGES.some(
    (language) => current === translateWithWhitespace(original, language),
  );
}

function isKnownAttributeTranslationOfOriginal(current: string, original: string): boolean {
  return SUPPORTED_LANGUAGES.some(
    (language) => current === sanitizeTranslation(translateStaticText(original, language)),
  );
}

export function localizeTextValueForTest(
  current: string,
  previousOriginal: string | undefined,
  language: AppLanguage,
): { original: string; value: string } {
  const currentIsOurTranslation =
    previousOriginal !== undefined && isKnownTranslationOfOriginal(current, previousOriginal);
  const original = currentIsOurTranslation ? previousOriginal : current;
  const trimmed = original.trim();
  if (!trimmed) return { original, value: current };

  const translated = translateStaticText(trimmed, language);
  if (translated === trimmed && language !== "en") {
    return { original, value: current };
  }

  return { original, value: applyWhitespace(original, translated) };
}

/**
 * Sentences a library renders as `[head, value, tail]` text nodes (e.g.
 * kaleido-ui's "Receive a new ", tickers, " asset"). Word order differs per
 * language, so the head and tail are rewritten together from one template.
 */
const COMPOSITES: ReadonlyArray<{ head: string; tail: string; template: string }> = [
  { head: "Receive a new", tail: "asset", template: "Receive a new {{list}} asset" },
];
/** Values the composite pass wrote, so a re-entry can find the English original. */
const compositeWritten = new WeakMap<Text, string>();

function compositeOriginal(node: Text): string {
  const current = node.nodeValue ?? "";
  if (compositeWritten.get(node) === current) return originalTextNodes.get(node) ?? current;
  return current;
}

function writeComposite(node: Text, original: string, value: string) {
  originalTextNodes.set(node, original);
  compositeWritten.set(node, value);
  if (node.nodeValue !== value) node.nodeValue = value;
}

/** Returns true when `node` is part of a composite and was handled. */
export function localizeCompositeForTest(node: Text, language: AppLanguage): boolean {
  let head: Text | null = null;
  const prev = node.previousSibling?.previousSibling;
  for (const candidate of [node, prev]) {
    if (!(candidate instanceof Text)) continue;
    const original = compositeOriginal(candidate).trim();
    if (COMPOSITES.some((composite) => composite.head === original)) {
      head = candidate;
      break;
    }
  }
  if (!head) return false;
  const headOriginal = compositeOriginal(head);
  const composite = COMPOSITES.find((entry) => entry.head === headOriginal.trim());
  const middle = head.nextSibling;
  const tail = middle?.nextSibling;
  if (!composite || !(middle instanceof Text) || !(tail instanceof Text)) return false;
  const tailOriginal = compositeOriginal(tail);
  if (tailOriginal.trim() !== composite.tail) return false;

  const translated = sanitizeTranslation(translateStaticText(composite.template, language));
  const [before, after = ""] = translated.split("{{list}}");
  if (before === undefined) return false;
  writeComposite(head, headOriginal, before);
  writeComposite(tail, tailOriginal, after);
  return true;
}

function localizeTextNode(node: Text, language: AppLanguage) {
  const parent = node.parentElement;
  if (!parent || SKIP_TEXT_NODE_PARENTS.has(parent.tagName)) return;
  if (localizeCompositeForTest(node, language)) return;

  const current = node.nodeValue ?? "";
  const result = localizeTextValueForTest(current, originalTextNodes.get(node), language);
  originalTextNodes.set(node, result.original);
  const nextValue = result.value;
  if (node.nodeValue !== nextValue) {
    node.nodeValue = nextValue;
  }
}

function localizeAttributes(element: Element, language: AppLanguage) {
  for (const attribute of ATTRIBUTES_TO_LOCALIZE) {
    const current = element.getAttribute(attribute);
    if (!current) continue;

    const originals = originalAttributes.get(element) ?? {};
    const previousOriginal = originals[attribute];
    const currentIsOurTranslation =
      previousOriginal !== undefined &&
      isKnownAttributeTranslationOfOriginal(current, previousOriginal);
    const original = currentIsOurTranslation ? previousOriginal : current;
    const translated = translateStaticText(original, language);
    if (translated === original && language !== "en") {
      originalAttributes.set(element, { ...originals, [attribute]: original });
      continue;
    }

    originalAttributes.set(element, { ...originals, [attribute]: original });
    const sanitized = sanitizeTranslation(translated);
    if (current !== sanitized) {
      element.setAttribute(attribute, sanitized);
    }
  }
}

function localizeTree(root: ParentNode, language: AppLanguage) {
  if (root instanceof Element) {
    localizeAttributes(root, language);
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.TEXT_NODE) {
      localizeTextNode(current as Text, language);
    } else if (current.nodeType === Node.ELEMENT_NODE) {
      localizeAttributes(current as Element, language);
    }
    current = walker.nextNode();
  }
}

export function useDomLocalization() {
  const { i18n } = useTranslation();
  const language = normalizeLanguage(i18n.language);

  useLayoutEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;

    // Startup and language switches preload their tables. Apply synchronously
    // in the layout effect so the browser never paints fallback English.
    if (areStaticTranslationsLoaded(language)) {
      localizeTree(document.body, language);
      return startObserver();
    }

    // Other languages need the translation chunks in the cache first: the
    // observer callback is synchronous and can't await, and translating before
    // the cache is warm would leave English text in place with no second pass.
    let disconnect: (() => void) | undefined;
    let cancelled = false;

    void ensureStaticTranslations(language)
      .then(() => {
        if (cancelled) return;
        localizeTree(document.body, language);
        disconnect = startObserver();
      })
      .catch(() => {
        if (cancelled) return;
        // Chunk failure leaves readable fallback text; a later request can retry.
        localizeTree(document.body, "en");
        disconnect = startObserver();
      });

    return () => {
      cancelled = true;
      disconnect?.();
    };

    function startObserver(): () => void {
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.type === "characterData" && mutation.target.nodeType === Node.TEXT_NODE) {
            localizeTextNode(mutation.target as Text, language);
            continue;
          }

          if (mutation.type === "attributes" && mutation.target.nodeType === Node.ELEMENT_NODE) {
            localizeAttributes(mutation.target as Element, language);
            continue;
          }

          for (const node of mutation.addedNodes) {
            if (node.nodeType === Node.TEXT_NODE) {
              localizeTextNode(node as Text, language);
            } else if (node.nodeType === Node.ELEMENT_NODE) {
              localizeTree(node as Element, language);
            }
          }
        }
      });

      observer.observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: [...ATTRIBUTES_TO_LOCALIZE],
      });

      return () => observer.disconnect();
    }
  }, [language]);
}
