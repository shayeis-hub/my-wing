import { initializeApp, getApps } from "firebase/app";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import { getFirestore, connectFirestoreEmulator } from "firebase/firestore";
import { getStorage, connectStorageEmulator } from "firebase/storage";
import { assertSafeClientTarget } from "@/lib/firebase/targets";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

assertSafeClientTarget(firebaseConfig.projectId, {
  NEXT_PUBLIC_BLOCK_PROD_FIREBASE: process.env.NEXT_PUBLIC_BLOCK_PROD_FIREBASE,
  NEXT_PUBLIC_FIREBASE_USE_EMULATOR: process.env.NEXT_PUBLIC_FIREBASE_USE_EMULATOR,
});

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];

export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);

// Local development against the Firebase emulators (NEXT_PUBLIC_FIREBASE_USE_EMULATOR=1).
if (process.env.NEXT_PUBLIC_FIREBASE_USE_EMULATOR === "1" && typeof window !== "undefined" && !(globalThis as { __fbEmu?: boolean }).__fbEmu) {
  (globalThis as { __fbEmu?: boolean }).__fbEmu = true;
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectStorageEmulator(storage, "127.0.0.1", 9199);
}

export const getMessagingInstance = async () => {
  if (typeof window === "undefined") return null;
  const { getMessaging, isSupported } = await import("firebase/messaging");
  const supported = await isSupported();
  if (!supported) return null;
  return getMessaging(app);
};

export default app;
