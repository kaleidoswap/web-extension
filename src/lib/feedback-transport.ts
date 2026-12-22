/**
 * Feedback transport.
 *
 * Two paths, picked at runtime:
 *
 *  1. Web3Forms (preferred, when `VITE_WEB3FORMS_ACCESS_KEY` is set at build
 *     time). One HTTPS POST to api.web3forms.com using the JSON endpoint.
 *     The Free plan does NOT include file attachments, so when the user
 *     opts in to including diagnostics we append the redacted blob to the
 *     message body instead (truncated to MAX_DIAGNOSTICS_CHARS to stay well
 *     under any per-submission size limit / spam heuristics).
 *
 *  2. mailto fallback (when no access key is configured). Opens the user's
 *     mail client with the diagnostics inline. Kept as a zero-dependency
 *     safety net for dev builds.
 *
 * Why Web3Forms over a JS widget: Manifest V3 forbids loading remote scripts,
 * which rules out drop-in chat/feedback widgets. A direct HTTPS POST is the
 * only viable transport from inside the popup.
 */

const WEB3FORMS_ENDPOINT = "https://api.web3forms.com/submit";
/**
 * Where feedback lands. Not support@ — Web3Forms blacklisted that address, so
 * the form silently accepted submissions it never delivered. support@ is still
 * a working mailbox and stays the contact for privacy and legal requests; the
 * feedback pipeline (form, crash reports, and this mailto fallback) converges
 * here so a keyless build does not scatter reports across two inboxes.
 */
export const FEEDBACK_EMAIL = "support@kaleidoswap.com";

/**
 * Hard cap on how much diagnostics text we append to the message body.
 * Web3Forms' Free plan accepts large messages but flags suspiciously long
 * ones; ~30 KB keeps us well under any plausible threshold while still
 * carrying enough recent log entries to be useful for triage. The newest
 * entries are kept — older ones get trimmed.
 */
const MAX_DIAGNOSTICS_CHARS = 30_000;

// Vite/esbuild replaces `process.env.VITE_WEB3FORMS_ACCESS_KEY` at build time
// with the literal string. No runtime `process` reference survives the
// replacement — do NOT add a `typeof process` guard here, the popup bundle
// has no Node polyfill and the guard would short-circuit to "".
const ACCESS_KEY: string = process.env.VITE_WEB3FORMS_ACCESS_KEY || "";

export type FeedbackTransport = "web3forms" | "mailto";

export function getActiveTransport(): FeedbackTransport {
  return ACCESS_KEY ? "web3forms" : "mailto";
}

export interface FeedbackSubmission {
  name: string;
  email: string;
  message: string;
  /** Plain-text diagnostics blob (already redacted). */
  diagnostics?: string;
  /** Subject line for both transports. */
  subject?: string;
}

export interface SubmissionResult {
  ok: boolean;
  /** Set when ok=false. Caller surfaces this in a toast. */
  error?: string;
}

/**
 * Submit via the active transport. For mailto this opens a new window/tab
 * and resolves with `ok: true` immediately — there is no way to know whether
 * the user actually pressed Send in their MUA.
 */
export async function submitFeedback(input: FeedbackSubmission): Promise<SubmissionResult> {
  if (getActiveTransport() === "web3forms") {
    return submitWeb3Forms(input);
  }
  return submitMailto(input);
}

function truncateDiagnostics(blob: string): { text: string; truncated: boolean } {
  if (blob.length <= MAX_DIAGNOSTICS_CHARS) return { text: blob, truncated: false };
  // Keep the tail — most recent activity is the most diagnostic.
  return { text: blob.slice(-MAX_DIAGNOSTICS_CHARS), truncated: true };
}

function buildMessageWithDiagnostics(message: string, diagnostics: string | undefined): string {
  if (!diagnostics) return message;
  const { text, truncated } = truncateDiagnostics(diagnostics);
  const banner = truncated
    ? `--- diagnostics (already redacted, truncated to last ${MAX_DIAGNOSTICS_CHARS} chars) ---`
    : "--- diagnostics (already redacted) ---";
  return `${message}\n\n${banner}\n${text}\n`;
}

async function submitWeb3Forms(input: FeedbackSubmission): Promise<SubmissionResult> {
  const subject = input.subject ?? `KaleidoSwap feedback from ${input.name || input.email}`;
  const fullMessage = buildMessageWithDiagnostics(input.message, input.diagnostics);

  // JSON endpoint — Free plan does not allow file attachments, so the
  // diagnostics ride along inside the message body instead. JSON is also
  // cheaper than multipart for the popup's tiny payload.
  const payload = {
    access_key: ACCESS_KEY,
    subject,
    from_name: "KaleidoSwap Extension",
    name: input.name,
    email: input.email,
    message: fullMessage,
    // Web3Forms honeypot — left empty by humans.
    botcheck: "",
  };

  try {
    const res = await fetch(WEB3FORMS_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, error: `Web3Forms ${res.status}: ${text || res.statusText}` };
    }
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      message?: string;
    } | null;
    if (json?.success !== true) {
      return {
        ok: false,
        error:
          json?.success === false
            ? json.message || "Web3Forms rejected the submission"
            : "Web3Forms did not confirm the submission",
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error",
    };
  }
}

function submitMailto(input: FeedbackSubmission): SubmissionResult {
  const subject = input.subject ?? `KaleidoSwap feedback from ${input.name || input.email}`;
  const lines = [input.message, ""];
  if (input.diagnostics) {
    lines.push("---", "Diagnostics (already redacted):", "", input.diagnostics);
  }
  const body = lines.join("\n");
  const url = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(
    subject,
  )}&body=${encodeURIComponent(body)}`;
  // mailto URLs have a practical length cap (~2k on Windows, ~32k elsewhere).
  // For long diagnostics blobs Chrome silently truncates. We accept that —
  // testers using mailto are rare, and Web3Forms is the prod path.
  window.open(url, "_blank", "noopener,noreferrer");
  return { ok: true };
}
