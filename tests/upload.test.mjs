import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { fetch as expoFetch } from "expo/fetch";
import { AppFormData, NodeFormData } from "./app-env.mjs";
import { native, photo as decoded, RESIZED } from "./native-stub.mjs";
import { extractReceipt, setAccessTokenProvider } from "../src/lib/extract.ts";
import { scanFailureRoute } from "../src/lib/scanError.ts";
import { uploadSize } from "../src/lib/uploadSize.ts";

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
  Object.assign(decoded, { width: 3024, height: 4032, fails: false, sources: [], resizes: [], saves: [], files: [] });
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
    test(`${name} falls back to the original as "file" when resizing fails and the global fetch is ${label}`, async () => {
      globalThis.fetch = globalFetch;
      decoded.fails = true;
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

for (const name of ["a.jpg", "b.png", "c.heic"]) {
  test(`${name} is sent as a resized JPEG, and the temporary file is removed`, async () => {
    const uri = await photo(name);
    await extractReceipt(uri);
    assert.deepEqual(decoded.sources, [uri]);
    assert.deepEqual(decoded.saves, [{ width: 1200, height: 1600, format: "jpeg", compress: 0.7 }]);

    const file = (await received()).get("file");
    assert.equal(file.name, "receipt.jpg");
    assert.equal(file.type, "image/jpeg");
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), RESIZED);
    assert.equal(existsSync(fileURLToPath(decoded.files[0])), false);
    assert.equal(existsSync(fileURLToPath(uri)), true);
  });
}

test("a small photo is converted to JPEG without resizing", async () => {
  Object.assign(decoded, { width: 800, height: 1000 });
  await extractReceipt(await photo("c.heic"));
  assert.deepEqual(decoded.resizes, []);
  assert.deepEqual(decoded.saves, [{ width: 800, height: 1000, format: "jpeg", compress: 0.7 }]);
});

test("trying again starts from the original photo, not the resized one", async () => {
  const uri = await photo("a.jpg");
  native.status = 503;
  let next = uri;
  for (let i = 0; i < 2; i++) {
    await extractReceipt(next).catch((err) => (next = scanFailureRoute(err, next).params.uri));
  }
  assert.deepEqual(decoded.sources, [uri, uri]);
  assert.equal(decoded.files.length, 2);
  assert.ok(decoded.files.every((f) => !existsSync(fileURLToPath(f))));
});

test("the size limit keeps long receipts readable and never enlarges", () => {
  const size = (w, h) => Object.values(uploadSize(w, h));
  assert.deepEqual(size(3024, 4032), [1200, 1600]);
  assert.deepEqual(size(4032, 3024), [1600, 1200]);
  assert.deepEqual(size(1200, 1600), [1200, 1600]);
  assert.deepEqual(size(640, 480), [640, 480]);
  // A long receipt keeps its width, where a 1600 px longest side would leave 400 px.
  assert.deepEqual(size(2000, 6000), [1155, 3464]);
  assert.deepEqual(size(1000, 4000), [1000, 4000]);
  for (const [w, h] of [[1, 20000], [20000, 900], [9000, 12000], [1000, 30000], [1199, 3335]]) {
    const [a, b] = size(w, h);
    assert.ok(a >= 1 && b >= 1 && a <= w && b <= h);
    assert.ok(a * b <= 4_000_000 * 1.002, `${w}x${h} -> ${a}x${b}`);
    assert.ok(Math.min(a, b) <= 1200);
  }
});
