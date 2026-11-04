import { afterEach, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals(); // puts the real fetch back
  vi.unstubAllEnvs(); // drops LEADFORGE_* / GEMINI_API_KEY stubs
  vi.useRealTimers(); // ends any toFake:["Date"] window
});
