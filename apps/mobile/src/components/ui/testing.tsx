import { vi } from "vite-plus/test";

// Every pill can show the native spinner. Each test has its own React Native mock, and most do not
// have the parts of a spinner. BusyMark.test.tsx tests the real one.
vi.mock("./BusyMark", () => ({ BusyMark: () => <i data-spinner /> }));
