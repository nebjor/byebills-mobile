import "react-native-url-polyfill/auto";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient, isAuthRetryableFetchError } from "@supabase/supabase-js";

import { setAccessTokenProvider } from "@/lib/extract";

export const supabase = createClient(
  process.env.EXPO_PUBLIC_SUPABASE_URL!,
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!,
  {
    auth: {
      storage: AsyncStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  },
);

// Let extract.ts fetch the current access token without importing Supabase
// itself (keeps that module dependency-light).
setAccessTokenProvider(async () => {
  const { data, error } = await supabase.auth.getSession();
  // Refreshing an expired token without network is "offline", not "signed out".
  if (error && isAuthRetryableFetchError(error)) throw error;
  return data.session?.access_token ?? null;
});
