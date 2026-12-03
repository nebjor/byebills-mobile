import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import "./app-env.mjs";
import { native } from "./native-stub.mjs";
import { extractReceipt, setAccessTokenProvider } from "../src/lib/extract.ts";
import { canRetryScan, SCAN_TIMEOUT_MS, scanFailureRoute, scanMessage } from "../src/lib/scanError.ts";

const URI = import.meta.url; // any readable file
const TOKEN = "aaaaaaaa.bbbbbbbb.cccccccc";
let logged;

beforeEach(() => {
  process.env.EXPO_PUBLIC_EXTRACT_URL = "https://backend.example/api/mobile/extract";
  setAccessTokenProvider(async () => TOKEN);
  Object.assign(native, { requests: [], status: 200, text: "{}", start: async () => {}, cancel: () => {} });
  logged = [];
  mock.method(console, "log", (...args) => logged.push(JSON.stringify(args)));
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

/** Runs a scan that must fail and returns where the app goes, as the processing screen does. */
async function failedScan() {
  try {
    await extractReceipt(URI);
  } catch (err) {
    return scanFailureRoute(err, URI);
  }
  assert.fail("scan should have failed");
}
const respond = (status, body = '{"error":"Gemini overloaded at internal-host"}') => {
  Object.assign(native, { status, text: body });
};

const TEXTS = {
  busy: /busy right now.*try again in a short while/i,
  offline: /connection/i,
  signed_out: /sign in again/i,
  too_large: /too large/i,
  unsupported: /isn't supported/i,
  general: /something went wrong/i,
};

for (const [status, kind] of [
  [503, "busy"], [504, "busy"], [429, "busy"], [408, "busy"],
  [401, "signed_out"], [413, "too_large"], [415, "unsupported"],
  [400, "general"], [404, "general"], [500, "general"], [502, "general"],
]) {
  test(`HTTP ${status} shows the ${kind} text and nothing from the server`, async () => {
    respond(status);
    const route = await failedScan();
    assert.deepEqual(route, { pathname: "/capture/review", params: { uri: URI, error: kind } });
    const text = scanMessage(route.params.error);
    assert.match(text, TEXTS[kind]);
    assert.doesNotMatch(text, /\d|[{}]|gemini|internal|error/i);
    assert.match(logged.join(), new RegExp(`${status}`));
  });
}

test("402 still goes to the paywall with its reason", async () => {
  respond(402, '{"error":"x","reason":"daily_cap","used":30,"cap":30}');
  assert.deepEqual(await failedScan(), { pathname: "/paywall", params: { reason: "daily_cap" } });
  respond(402, "not json");
  assert.deepEqual(await failedScan(), { pathname: "/paywall", params: { reason: "" } });
});

for (const [message, kind] of [
  ["Unable to resolve host", "offline"],
  ["The request timed out.", "busy"],
]) {
  test(`the network layer failing with "${message}" is ${kind}`, async () => {
    native.start = async () => { throw new Error(message); };
    assert.equal((await failedScan()).params.error, kind);
  });
}

test("a photo that cannot be read is general, not offline", async () => {
  await assert.rejects(extractReceipt(`${URI}.missing`), (err) => {
    assert.equal(scanFailureRoute(err, URI).params.error, "general");
    return true;
  });
  assert.equal(native.requests.length, 0);
});

test("no token is signed out, a token refresh without network is offline", async () => {
  setAccessTokenProvider(async () => null);
  assert.equal((await failedScan()).params.error, "signed_out");
  setAccessTokenProvider(async () => { throw new Error("Network request failed"); });
  assert.equal((await failedScan()).params.error, "offline");
});

test("missing configuration and a broken success body are general", async () => {
  respond(200, "<html>");
  assert.equal((await failedScan()).params.error, "general");
  delete process.env.EXPO_PUBLIC_EXTRACT_URL;
  assert.equal((await failedScan()).params.error, "general");
});

test("the client gives up only after the server's 60 s limit plus upload, then says busy", async () => {
  assert.ok(SCAN_TIMEOUT_MS >= 75_000);
  mock.timers.enable({ apis: ["setTimeout"] });
  let aborted = false;
  let started;
  const start = new Promise((r) => (started = r));
  native.start = () =>
    new Promise((_resolve, reject) => {
      native.cancel = () => {
        aborted = true;
        reject(new Error("Fetch request has been canceled"));
      };
      started();
    });
  const result = failedScan();
  await Promise.race([start, result]); // result only wins if the upload never starts
  mock.timers.tick(SCAN_TIMEOUT_MS - 1);
  assert.equal(aborted, false);
  mock.timers.tick(1);
  assert.equal((await result).params.error, "busy");
});

test("log keeps details but no tokens or email addresses", async () => {
  respond(500, `{"error":"boom for someone@example.com, Bearer ${TOKEN}"}`);
  await failedScan();
  assert.match(logged.join(), /boom/);
  assert.doesNotMatch(logged.join(), /someone@|aaaaaaaa|file:/);
});

test("unknown route values fall back to the general text; retry only where it can help", () => {
  assert.equal(scanMessage('Extraction failed (503): {"error":1}'), scanMessage("general"));
  assert.equal(scanMessage("toString"), scanMessage("general"));
  assert.deepEqual(Object.keys(TEXTS).filter(canRetryScan), ["busy", "offline", "general"]);
});

test("a successful scan still returns the extraction", async () => {
  respond(200, '{"extraction":{"type":"income","amount":12.5}}');
  const e = await extractReceipt(URI);
  assert.equal(e.type, "income");
  assert.equal(e.amount, 12.5);
});
