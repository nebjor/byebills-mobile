import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";

import { fetch as expoFetch } from "expo/fetch";
import { AppFormData, NodeFormData } from "./app-env.mjs";
import { native } from "./native-stub.mjs";
import { extractReceipt, setAccessTokenProvider } from "../src/lib/extract.ts";

const NodeResponse = globalThis.Response;
// Not valid UTF-8, so any text conversion on the way would show.
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x0d, 0x0a, 0x80, 0xfe]);
let dir;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "upload-"));
  process.env.EXPO_PUBLIC_EXTRACT_URL = "https://backend.example/api/mobile/extract";
  setAccessTokenProvider(async () => "token");
});
after(() => rm(dir, { recursive: true }));
beforeEach(() => {
  native.requests = [];
  native.status = 200;
  native.text = '{"extraction":{"type":"expense","amount":12.5}}';
});

async function photo(name) {
  const path = join(dir, name);
  await writeFile(path, PHOTO);
  return pathToFileURL(path).href;
}

/** Parses the sent bytes the way the Next.js route does (request.formData()). */
async function received() {
  assert.equal(native.requests.length, 1);
  const { init, body } = native.requests[0];
  globalThis.FormData = NodeFormData;
  try {
    return await new NodeResponse(body, { headers: init.headers }).formData();
  } finally {
    globalThis.FormData = AppFormData;
  }
}

test("Expo's fetch rejects React Native's { uri } part", async () => {
  const form = new FormData();
  form.append("file", { uri: await photo("a.jpg"), name: "receipt.jpg", type: "image/jpeg" });
  await assert.rejects(expoFetch("https://x.example", { method: "POST", body: form }), /Unsupported FormDataPart/);
});

const GLOBAL_FETCH = {
  "Expo's fetch (the default)": expoFetch,
  // EXPO_PUBLIC_USE_RN_FETCH=1 leaves React Native's fetch in place; the upload must not depend on it.
  "React Native's fetch": async () => assert.fail("the upload used the global fetch"),
};
for (const [label, globalFetch] of Object.entries(GLOBAL_FETCH)) {
  for (const [name, type] of [["a.jpg", "image/jpeg"], ["b.png", "image/png"], ["c.heic", "image/heic"]]) {
    test(`${name} reaches the server as "file" when the global fetch is ${label}`, async () => {
      globalThis.fetch = globalFetch;
      const result = await extractReceipt(await photo(name));
      assert.equal(result.amount, 12.5);

      const { url, init } = native.requests[0];
      assert.equal(url, process.env.EXPO_PUBLIC_EXTRACT_URL);
      assert.equal(init.method, "POST");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer token");

      const form = await received();
      assert.deepEqual([...form.keys()], ["file"]);
      const file = form.get("file");
      assert.equal(file.name, "receipt.jpg");
      assert.equal(file.type, type);
      assert.deepEqual(new Uint8Array(await file.arrayBuffer()), PHOTO);
    });
  }
}

test("error statuses from Expo's response are still mapped", async () => {
  globalThis.fetch = expoFetch;
  native.status = 503;
  await assert.rejects(extractReceipt(await photo("a.jpg")), { kind: "busy" });
  native.status = 402;
  native.text = '{"reason":"daily_cap"}';
  await assert.rejects(extractReceipt(await photo("a.jpg")), { name: "QuotaError", reason: "daily_cap" });
});
