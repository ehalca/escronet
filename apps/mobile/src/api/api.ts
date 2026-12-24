import { getAuth } from "@react-native-firebase/auth";
import { createApiClient } from "@escronet/shared";

// Dev: localhost works on both emulator and USB-connected phones because the
// port is forwarded with `adb reverse tcp:3010 tcp:3010` (done by dev-android.js).
const BACKEND_URL = __DEV__
  ? "http://localhost:3010/api"
  : "https://api.escronet.com/api";

export const api = createApiClient(
  BACKEND_URL,
  () => getAuth().currentUser?.getIdToken() ?? null,
);
