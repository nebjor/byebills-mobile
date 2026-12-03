/**
 * Receipt/invoice extraction.
 *
 * The image is always sent to our backend (/api/mobile/extract) with the user's
 * Supabase access token. The backend holds the AI key and enforces the quota.
 * Never call an AI provider from the app: every EXPO_PUBLIC_* value is readable
 * by anyone who has the build.
 */

export type Extracted = {
  type: "income" | "expense";
  status: string;
  counterparty: string | null;
  description: string | null;
  amount: number;
  currency: string;
  vatAmount: number | null;
  vatRate: number | null;
  paymentMethod: string | null;
  documentRef: string | null;
  documentDate: string | null;
  dueDate: string | null;
  confidence: number;
};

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

/**
 * The auth layer registers a function here that returns the current Supabase
 * access token (or null). Kept as a setter so this file never imports the
 * Supabase SDK directly — that keeps the dev build working before auth is
 * installed.
 */
let getAccessToken: (() => Promise<string | null>) | null = null;
export function setAccessTokenProvider(fn: () => Promise<string | null>) {
  getAccessToken = fn;
}

function mimeFromUri(uri: string): string {
  const m = /\.(jpe?g|png|heic|webp)$/i.exec(uri);
  const ext = m ? m[1].toLowerCase() : "jpeg";
  if (ext === "png") return "image/png";
  if (ext === "heic") return "image/heic";
  if (ext === "webp") return "image/webp";
  return "image/jpeg";
}

function mapExtraction(p: Record<string, unknown>): Extracted {
  const num = (v: unknown) => (v != null ? Number(v) : null);
  return {
    type: p.type === "income" ? "income" : "expense",
    status: (p.status as string) ?? "pending",
    counterparty: (p.counterparty as string) ?? null,
    description: (p.description as string) ?? null,
    amount: Number(p.amount) || 0,
    currency: (p.currency as string) ?? "CHF",
    vatAmount: num(p.vat_amount),
    vatRate: num(p.vat_rate),
    paymentMethod: (p.payment_method as string) ?? null,
    documentRef: (p.document_ref as string) ?? null,
    documentDate: (p.document_date as string) ?? null,
    dueDate: (p.due_date as string) ?? null,
    confidence: typeof p.confidence === "number" ? p.confidence : 0.5,
  };
}

export async function extractReceipt(uri: string): Promise<Extracted> {
  const backendUrl = process.env.EXPO_PUBLIC_EXTRACT_URL;
  const token = getAccessToken ? await getAccessToken() : null;

  if (!backendUrl) throw new Error("Scanning is not configured (EXPO_PUBLIC_EXTRACT_URL is missing).");
  if (!token) throw new Error("Please sign in to scan receipts.");
  return extractViaBackend(uri, backendUrl, token);
}

/** Image goes to our backend; key + quota live there. */
async function extractViaBackend(uri: string, url: string, token: string): Promise<Extracted> {
  const form = new FormData();
  // React Native FormData accepts a file descriptor object.
  form.append("file", {
    uri,
    name: "receipt.jpg",
    type: mimeFromUri(uri),
  } as unknown as Blob);

  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });

  if (res.status === 402) {
    const body = await res.json().catch(() => ({}));
    throw new QuotaError(body.error ?? "Scan limit reached", body.used, body.cap, body.reason);
  }
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Extraction failed (${res.status}): ${err}`);
  }

  const json = await res.json();
  return mapExtraction(json.extraction ?? json);
}
