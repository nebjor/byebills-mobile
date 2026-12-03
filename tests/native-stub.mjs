/** Stands in for the native side of expo/fetch, expo-file-system and expo-image-manipulator. */
import { rmSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** What JS handed to the native network layer, and the answer it gives back. */
export const native = { requests: [], status: 200, text: "{}", start: async () => {}, cancel: () => {} };

class NativeResponse {
  addListener() {}
  removeListener() {}
  removeAllListeners() {}
  get status() {
    return native.status;
  }
  async text() {
    return native.text;
  }
}
class NativeRequest {
  async start(url, init, body) {
    native.requests.push({ url, init, body });
    await native.start();
  }
  cancel() {
    native.cancel();
  }
}
/** The photo the manipulator decodes, what it was asked to do, and the bytes it encodes. */
export const photo = { width: 3024, height: 4032, fails: false, sources: [], resizes: [], saves: [], files: [] };
export const RESIZED = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x81]);

class ImageContext {
  constructor(source) {
    this.source = source;
    this.size = typeof source === "string" ? { width: photo.width, height: photo.height } : source;
    if (typeof source === "string") photo.sources.push(source);
  }
  resize(size) {
    photo.resizes.push(size);
    this.size = size;
    return this;
  }
  async renderAsync() {
    if (photo.fails) throw new Error("Could not load the image");
    if (typeof this.source === "string") await readFile(fileURLToPath(this.source));
    return { ...this.size, release() {}, saveAsync: (options) => save(this.size, options) };
  }
  release() {}
}
async function save(size, options) {
  photo.saves.push({ width: size.width, height: size.height, ...options });
  const uri = pathToFileURL(join(await mkdtemp(join(tmpdir(), "resized-")), "x.jpg")).href;
  await writeFile(fileURLToPath(uri), RESIZED);
  photo.files.push(uri);
  return { uri, ...size };
}

class FileSystemFile {
  constructor(uri) {
    this.uri = uri;
  }
  validatePath() {}
  delete() {
    rmSync(fileURLToPath(this.uri));
  }
  async bytes() {
    return new Uint8Array(await readFile(fileURLToPath(this.uri)));
  }
}
const MODULES = {
  ExpoFetchModule: { NativeRequest, NativeResponse },
  ExpoImageManipulator: { manipulate: (source) => new ImageContext(source) },
  FileSystem: { FileSystemFile, FileSystemDirectory: class {} },
};

export function requireNativeModule(name) {
  if (!MODULES[name]) throw new Error(`No stub for native module ${name}`);
  return MODULES[name];
}
export const uuid = {};
export const useReleasingSharedObject = () => {}; // React hook, not used by the app code under test
