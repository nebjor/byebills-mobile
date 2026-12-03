/**
 * What the user sees when a scan fails. Pure module (no React Native imports),
 * covered by tests/scanError.test.mjs.
 *
 * Only the failure kind travels to the review screen, never server text.
 */

const MESSAGES = {
  busy: "Billie is very busy right now. Please try again in a short while, or add the details below.",
  offline: "We couldn't connect. Check your internet connection and try again, or add the details below.",
  signed_out: "You're signed out. Please sign in again to scan receipts, or add the details below.",
  too_large: "This file is too large to scan. Try a smaller photo, or add the details below.",
  unsupported: "This file type isn't supported. Try a normal photo, or add the details below.",
  general: "Something went wrong while reading your receipt. Please try again, or add the details below.",
} as const;

export type ScanErrorKind = keyof typeof MESSAGES;

/** Longer than the server's worst case (60 s route limit) plus the upload. */
export const SCAN_TIMEOUT_MS = 90_000;

/** `message` is technical detail for the log only; show `scanMessage(kind)`. */
export class ScanError extends Error {
  kind: ScanErrorKind;
  constructor(kind: ScanErrorKind, message: string) {
    super(message);
    this.name = "ScanError";
    this.kind = kind;
  }
}

/** Thrown when the backend blocks a scan (402): daily cap hit or trial ended. */
export class QuotaError extends Error {
  used?: number;
  cap?: number;
  reason?: string; // 'daily_cap' | 'trial_ended'
  constructor(message: string, used?: number, cap?: number, reason?: string) {
    super(message);
    this.name = "QuotaError";
    this.used = used;
    this.cap = cap;
    this.reason = reason;
  }
}

export function kindFromStatus(status: number): ScanErrorKind {
  switch (status) {
    case 408:
    case 429:
    case 503:
    case 504:
      return "busy";
    case 401:
      return "signed_out";
    case 413:
      return "too_large";
    case 415:
      return "unsupported";
    default:
      return "general";
  }
}

function kindFromError(err: unknown): ScanErrorKind {
  if (err instanceof ScanError) return err.kind;
  const message = err instanceof Error ? err.message : "";
  if (/timed? ?out/i.test(message)) return "busy";
  // React Native's fetch says the first, expo/fetch prefixes with the second.
  if (/^(network request failed|fetch failed)/i.test(message)) return "offline";
  return "general";
}

/** Unknown values (the kind arrives as a route param) get the general text. */
export function scanMessage(kind: string): string {
  return Object.hasOwn(MESSAGES, kind) ? MESSAGES[kind as ScanErrorKind] : MESSAGES.general;
}

/** Sending the same photo again only helps for these. */
export function canRetryScan(kind: string): boolean {
  return kind === "busy" || kind === "offline" || kind === "general";
}

/** Removes tokens, email addresses and file paths, and keeps it short. */
function forLog(text: string): string {
  return text
    .replace(/[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, "[token]")
    .replace(/[^\s"'<>]+@[^\s"'<>]+/g, "[email]")
    .replace(/(file|content):\/\/[^\s"']+/g, "[file]")
    .slice(0, 300);
}

/** Where to go after a failed scan: quota -> paywall, anything else -> review. */
export function scanFailureRoute(err: unknown, uri: string) {
  if (err instanceof QuotaError) {
    return { pathname: "/paywall" as const, params: { reason: err.reason ?? "" } };
  }
  const kind = kindFromError(err);
  // A JSON parse error can quote the receipt data, so only its name is logged.
  const detail = err instanceof SyntaxError ? "Invalid JSON" : err instanceof Error ? err.message : String(err);
  console.log("[scan] failed", kind, forLog(detail));
  return { pathname: "/capture/review" as const, params: { uri, error: kind } };
}
