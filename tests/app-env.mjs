/** Globals as the app has them: React Native's FormData with Expo's patch on top. */
import { installFormDataPatch } from "../node_modules/expo/src/winter/FormData.ts";
import RNFormData from "../node_modules/react-native/Libraries/Network/FormData.js";

export const NodeFormData = globalThis.FormData;
export const AppFormData = installFormDataPatch(RNFormData);
globalThis.FormData = AppFormData;
