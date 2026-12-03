/**
 * Receipt/invoice extraction.
 *
 * The image is always sent to our backend (/api/mobile/extract) with the user's
 * Supabase access token. The backend holds the AI key and enforces the quota.
 * Never call an AI provider from the app: every EXPO_PUBLIC_* value is readable
 * by anyone who has the build.
 */

import { File } from "expo-file-system";
import { fetch } from "expo/fetch";

import { kindFromStatus, QuotaError, SCAN_TIMEOUT_MS, ScanError } from "./scanError.ts";
import { resizeForUpload } from "./uploadImage.ts";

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
  if (!token) throw new ScanError("signed_out", "No access token");

  const resized = await resizeForUpload(uri);
  try {
    return await extractViaBackend(resized ?? uri, backendUrl, token);
  } finally {
    if (resized) deleteQuietly(resized);
  }
}

/** The resized copy lives in the cache, so a failed delete does no harm. */
function deleteQuietly(uri: string) {
  try {
    new File(uri).delete();
  } catch {
    // ignore
  }
}

/** Image goes to our backend; key + quota live there. */
async function extractViaBackend(uri: string, url: string, token: string): Promise<Extracted> {
  const form = new FormData();
  // expo/fetch rejects React Native's { uri } parts; it reads a part through
  // bytes(), as on expo-file-system's File. Always use expo/fetch here: the
  // global fetch differs per build (EXPO_PUBLIC_USE_RN_FETCH).
  form.append("file", {
    name: "receipt.jpg",
    type: mimeFromUri(uri),
    bytes: () => new File(uri).bytes(),
  } as unknown as Blob);

  // The timer also covers reading the body.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SCAN_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: controller.signal,
    });
    return await readResponse(res);
  } catch (err) {
    if (controller.signal.aborted) throw new ScanError("busy", `No answer within ${SCAN_TIMEOUT_MS} ms`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function readResponse(res: Pick<Response, "ok" | "status" | "json" | "text">): Promise<Extracted> {
  if (res.status === 402) {
    const body = await res.json().catch(() => ({}));
    throw new QuotaError(body.error ?? "Scan limit reached", body.used, body.cap, body.reason);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new ScanError(kindFromStatus(res.status), `HTTP ${res.status}: ${body}`);
  }

  const json = await res.json();
  return mapExtraction(json.extraction ?? json);
}
