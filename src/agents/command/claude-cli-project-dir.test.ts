import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as processEnv from "../../infra/process-env.js";
import { resolveClaudeCliProjectsDir } from "./claude-cli-project-dir.js";

const resolveEnvironmentValue = processEnv.resolveEnvironmentValue;
afterEach(() => vi.restoreAllMocks());

it.each([
  { platform: "win32", config: true, expected: "config" },
  { platform: "win32", config: false, expected: "home" },
  { platform: "linux", config: true, expected: "home" },
] as const)(
  "resolves $platform projected environment casing with config=$config",
  ({ platform, config, expected }) => {
    // Exercise the real platform-aware reader without changing the native worker platform.
    vi.spyOn(processEnv, "resolveEnvironmentValue").mockImplementation((env, name) =>
      resolveEnvironmentValue(env, name, platform),
    );
    const home = path.resolve("fixture-home");
    const root = path.resolve("fixture-claude-config");
    const env = {
      ...(platform === "win32" ? { hOmE: home } : { HOME: home }),
      ...(config ? { Claude_Config_Dir: root } : {}),
    };
    expect(resolveClaudeCliProjectsDir(undefined, env)).toBe(
      expected === "config" ? path.join(root, "projects") : path.join(home, ".claude", "projects"),
    );
  },
);
