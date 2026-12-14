import { defineConfig } from "vitest/config";
import path from "path";

// Emulator-only tests (real Firestore transactions). Run through: firebase emulators:exec --only firestore ... "vitest run -c vitest.emulator.config.ts"
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  test: { environment: "node", include: ["tests/emulator/**/*.emu.ts"], testTimeout: 60000, fileParallelism: false },
});
