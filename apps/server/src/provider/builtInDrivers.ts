import {
  AcpRegistryDriver,
  type AcpRegistryDriverEnv,
} from "@deva/provider-acp-registry/server/driver";
import { AntigravityDriver, type AntigravityDriverEnv } from "./Drivers/AntigravityDriver.ts";
import { ClaudeDriver, type ClaudeDriverEnv } from "./Drivers/ClaudeDriver.ts";
import { CodexDriver, type CodexDriverEnv } from "./Drivers/CodexDriver.ts";
import { OpenCodeDriver, type OpenCodeDriverEnv } from "@deva/provider-opencode/server/driver";
import { DeepSeekHarnessDriver } from "@deva/provider-deepseek-harness/server";
import { PiDriver, type PiDriverEnv } from "@deva/provider-pi/server/driver";
import type { AnyProviderDriver, ProviderUsageReaderEnv } from "@deva/provider-core/server/driver";

export type BuiltInDriversEnv =
  | AcpRegistryDriverEnv
  | AntigravityDriverEnv
  | ClaudeDriverEnv
  | CodexDriverEnv
  | OpenCodeDriverEnv
  | PiDriverEnv;

export const BUILT_IN_DRIVERS: ReadonlyArray<AnyProviderDriver<BuiltInDriversEnv>> = [
  CodexDriver,
  ClaudeDriver,
  OpenCodeDriver,
  AntigravityDriver,
  PiDriver,
  DeepSeekHarnessDriver,
  AcpRegistryDriver,
];

export type BuiltInUsageReadersEnv =
  | ProviderUsageReaderEnv<typeof ClaudeDriver>
  | ProviderUsageReaderEnv<typeof CodexDriver>
  | ProviderUsageReaderEnv<typeof OpenCodeDriver>
  | ProviderUsageReaderEnv<typeof AntigravityDriver>
  | ProviderUsageReaderEnv<typeof DeepSeekHarnessDriver>
  | ProviderUsageReaderEnv<typeof PiDriver>;

/** Order matters: aggregation keeps the first duplicate record. */
export const BUILT_IN_USAGE_DRIVERS: ReadonlyArray<
  AnyProviderDriver<BuiltInDriversEnv, BuiltInUsageReadersEnv>
> = [ClaudeDriver, CodexDriver, PiDriver, OpenCodeDriver, AntigravityDriver, DeepSeekHarnessDriver];
