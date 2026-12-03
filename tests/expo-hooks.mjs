/**
 * Lets node:test run the installed expo, expo-file-system and react-native
 * sources as they are. Only the native modules behind them are replaced
 * (tests/native-stub.mjs).
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const babel = require("@babel/core");

const at = (path) => new URL(`../${path}`, import.meta.url).href;
const ENTRIES = {
  "expo/fetch": at("node_modules/expo/src/winter/fetch/index.ts"),
  "expo-file-system": at("node_modules/expo-file-system/src/index.ts"),
  "expo-modules-core": at("tests/native-stub.mjs"),
};
const isPackage = (url) => url?.includes("/node_modules/expo/src/") || url?.includes("/node_modules/expo-file-system/src/");

registerHooks({
  resolve(specifier, context, next) {
    if (ENTRIES[specifier]) return { url: ENTRIES[specifier], shortCircuit: true };
    if (specifier.startsWith(".") && isPackage(context.parentURL)) {
      for (const suffix of [".ts", "/index.ts"]) {
        const url = new URL(specifier + suffix, context.parentURL);
        if (existsSync(url)) return { url: url.href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const module = (source) => ({ format: "module", source, shortCircuit: true });
    if (isPackage(url)) {
      const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, isolatedModules: true },
      });
      return module(outputText);
    }
    if (url.endsWith("/react-native/Libraries/Network/FormData.js")) {
      const { code } = babel.transformSync(readFileSync(fileURLToPath(url), "utf8"), {
        babelrc: false,
        configFile: false,
        plugins: ["babel-plugin-syntax-hermes-parser", "@babel/plugin-transform-flow-strip-types"],
      });
      return module(code);
    }
    return next(url, context);
  },
});
