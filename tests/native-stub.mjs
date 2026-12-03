/** Stands in for the native side of expo/fetch and expo-file-system. */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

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
class FileSystemFile {
  constructor(uri) {
    this.uri = uri;
  }
  validatePath() {}
  async bytes() {
    return new Uint8Array(await readFile(fileURLToPath(this.uri)));
  }
}
const MODULES = {
  ExpoFetchModule: { NativeRequest, NativeResponse },
  FileSystem: { FileSystemFile, FileSystemDirectory: class {} },
};

export function requireNativeModule(name) {
  if (!MODULES[name]) throw new Error(`No stub for native module ${name}`);
  return MODULES[name];
}
export const uuid = {};
