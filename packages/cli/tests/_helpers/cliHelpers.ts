import { Command, CommanderError } from "commander";
import path from "node:path";
import { expect } from "bun:test";
import fs from "node:fs/promises";

import { attachAuthCommands } from "../../src/cli/commands/auth";
import { attachRegisterCommand } from "../../src/cli/commands/registerCommand";
import { pathExists, readKeystoreFile } from "../../src/cli/keystore/file";
import { decryptKeystorePayload } from "../../src/cli/keystore/crypto";
import { attachLookupCommands } from "../../src/cli/commands/lookup";
import { attachBulletinCommands } from "../../src/cli/commands/bulletin";
import { attachPopCommands } from "../../src/cli/commands/pop";
import { attachContentCommands } from "../../src/cli/commands/content";
import { attachResolverCommands } from "../../src/cli/commands/resolver";
import { attachTextCommands } from "../../src/cli/commands/text";
import { attachStoreCommands } from "../../src/cli/commands/store";
import { attachAccountCommands } from "../../src/cli/commands/info";
import { attachEscrowCommands } from "../../src/cli/commands/escrow";
import { attachDelegateCommands } from "../../src/cli/commands/delegate";
import { attachPrimaryCommands } from "../../src/cli/commands/primary";
import { attachGovernanceCommands } from "../../src/cli/commands/governance";
import { attachWhitelistCommands } from "../../src/cli/commands/whitelist";
import { generateRandomLabel } from "../../src/cli/labels";
import { ProofOfPersonhoodStatus } from "../../src/types/types";
import { createClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws-provider/node";
import { paseo } from "@polkadot-api/descriptors";
import { ReviveClientWrapper, type PolkadotApiClient } from "../../src/client/polkadotClient";
import { createDotnsContext } from "../../src/core/context";
import { resolveTldInfo } from "../../src/core/naming";
import { ENV, resolveRpc, selectDotnsEnvironment } from "../../src/cli/env";
import { attachNetworkSelection } from "../../src/cli/program";
import { getActiveDotnsEnvironment } from "../../src/utils/environments";

// The suite signs with dev keys, so it targets a testnet unless DOTNS_ENV or DOTNS_STACK picks one.
if (!process.env[ENV.STACK]) process.env[ENV.DOTNS_ENV] ??= "paseo-v2";
// Tests that build contexts directly run on the network the CLI would select.
await selectDotnsEnvironment({});

export const HARNESS_SUCCESS_EXIT_CODE = 1;
export const HARNESS_HELP_SUCCESS_EXIT_CODE = 0;
export const TEST_PASSWORD = "test-password";
export const TEST_MNEMONIC =
  "bottom drive obey lake curtain smoke basket hold race lonely fit walk";
export const ALICE_KEY_URI = "//Alice";
export const ALICE_SS58 = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY";
export const ALICE_EVM = "0xf24FF3a9CF04c71Dbc94D0b566f7A27B94566cac" as const;
export const BOB_EVM_ADDRESS = "0x0000000000000000000000000000000000000001" as const;
export const PLACEHOLDER_EVM_ADDRESS = "0x000000000000000000000000000000000000dead" as const;
export const TEST_OWNER_EVM_ADDRESS = "0x3Cd0A705a2DC65e5b1E1205896BaA2be8A07c6e0" as const;
export const TEST_ACCOUNT = "default";
export const TEST_TIMEOUT_MS = 120_000;

export type Output = { exitCode: number; combinedOutput: string };
export type CliRunResult = {
  exitCode: number;
  standardOutput: string;
  standardError: string;
  combinedOutput: string;
};

class ProcessExitError extends Error {
  public readonly exitCode: number;

  constructor(exitCode: number) {
    super(`process.exit(${exitCode})`);
    this.exitCode = exitCode;
  }
}

export function createDotnsTestProgram(): Command {
  const rootCommand = new Command();
  rootCommand.name("dotns");
  rootCommand.exitOverride();

  attachNetworkSelection(rootCommand).option("--keystore-path <path>").option("--password <pw>");
  attachBulletinCommands(rootCommand);
  attachPopCommands(rootCommand);
  attachAuthCommands(rootCommand);
  attachRegisterCommand(rootCommand);
  attachLookupCommands(rootCommand);
  attachContentCommands(rootCommand);
  attachResolverCommands(rootCommand);
  attachTextCommands(rootCommand);
  attachStoreCommands(rootCommand);
  attachAccountCommands(rootCommand);
  attachEscrowCommands(rootCommand);
  attachDelegateCommands(rootCommand);
  attachPrimaryCommands(rootCommand);
  attachGovernanceCommands(rootCommand);
  attachWhitelistCommands(rootCommand);
  return rootCommand;
}

export async function runDotnsCli(
  argumentsList: string[],
  environment?: Record<string, string | undefined>,
): Promise<CliRunResult> {
  const program = createDotnsTestProgram();
  const originalProcessExit = process.exit;
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  const originalProcessArgv = process.argv;
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);

  const standardOutputChunks: string[] = [];
  const standardErrorChunks: string[] = [];

  const isProcessExitNoise = (text: string): boolean =>
    /^\{"error":"process\.exit\(\d+\)"\}\n?$/.test(text);

  const outputConfiguration = {
    writeOut: (text: string) => standardOutputChunks.push(text),
    writeErr: (text: string) => standardErrorChunks.push(text),
  };

  {
    const stack: Command[] = [program];
    while (stack.length > 0) {
      const current = stack.pop()!;
      current.configureOutput(outputConfiguration);
      for (const child of current.commands) stack.push(child);
    }
  }

  const previousEnvironmentValues: Record<string, string | undefined> = {};
  if (environment) {
    for (const [key, value] of Object.entries(environment)) {
      previousEnvironmentValues[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  (process as any).exit = (exitCode?: number) => {
    throw new ProcessExitError(Number(exitCode ?? 0));
  };

  console.log = (...values: any[]) => {
    standardOutputChunks.push(values.map(String).join(" ") + "\n");
  };

  console.error = (...values: any[]) => {
    if (values.length === 1 && String(values[0]).includes("process.exit(0)")) return;
    standardErrorChunks.push(values.map(String).join(" ") + "\n");
  };

  (process.stdout as any).write = (chunk: any, ...rest: any[]): boolean => {
    const text = typeof chunk === "string" ? chunk : String(chunk);
    if (isProcessExitNoise(text)) {
      const callback = rest.find((argument) => typeof argument === "function");
      if (callback) callback();
      return true;
    }
    standardOutputChunks.push(text);
    const callback = rest.find((argument) => typeof argument === "function");
    if (callback) callback();
    return true;
  };

  (process.stderr as any).write = (chunk: any, ...rest: any[]): boolean => {
    const text = typeof chunk === "string" ? chunk : String(chunk);
    if (isProcessExitNoise(text)) {
      const callback = rest.find((argument) => typeof argument === "function");
      if (callback) callback();
      return true;
    }
    standardErrorChunks.push(text);
    const callback = rest.find((argument) => typeof argument === "function");
    if (callback) callback();
    return true;
  };

  let exitCode = 0;

  // Critical: make argv look like a real invocation for any code reading process.argv
  const simulatedArgv = ["node", "dotns", ...argumentsList];
  process.argv = simulatedArgv;

  try {
    await program.parseAsync(simulatedArgv, { from: "node" });
  } catch (error: any) {
    if (error instanceof ProcessExitError) {
      exitCode = error.exitCode;
    } else if (error instanceof CommanderError) {
      if (error.cause instanceof ProcessExitError) exitCode = error.cause.exitCode;
      else exitCode = error.exitCode ?? 1;
    } else {
      exitCode = 1;
      standardErrorChunks.push(String(error?.message ?? error) + "\n");
    }
  } finally {
    process.argv = originalProcessArgv;

    (process as any).exit = originalProcessExit;
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
    (process.stdout as any).write = originalStdoutWrite;
    (process.stderr as any).write = originalStderrWrite;

    if (environment) {
      for (const [key, value] of Object.entries(previousEnvironmentValues)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  const standardOutput = standardOutputChunks.join("");
  const standardError = standardErrorChunks.join("");
  const combinedOutput = standardOutput + standardError;

  return { exitCode, standardOutput, standardError, combinedOutput };
}

/**
 * Register a fresh, randomly-named NoStatus domain owned by the given key
 * (defaults to Alice) and return its label. Lets suites provision their own
 * on-chain fixture instead of depending on a pre-existing registered domain.
 */
export async function registerFreshDomain(keyUri: string = ALICE_KEY_URI): Promise<string> {
  const label = generateRandomLabel(ProofOfPersonhoodStatus.NoStatus);

  const result = await runDotnsCli(["register", "domain", "--name", label, "--key-uri", keyUri]);

  expect(result.exitCode).toBe(HARNESS_SUCCESS_EXIT_CODE);
  expect(result.combinedOutput).not.toContain("✗ Error:");
  expect(result.combinedOutput).toContain("✓ Operation Complete");

  return label;
}

export async function readKeystoreDirectory(
  keystoreDirectoryPath: string,
  password: string,
): Promise<{ defaultAccount?: string; accounts: Record<string, any> }> {
  const accounts: Record<string, any> = {};

  if (!(await pathExists(keystoreDirectoryPath))) {
    return { accounts };
  }

  const defaultPointerPath = path.join(keystoreDirectoryPath, ".default");
  let defaultAccount: string | undefined;

  try {
    const defaultContent = await fs.readFile(defaultPointerPath, "utf8");
    defaultAccount = defaultContent.trim();
  } catch {
    defaultAccount = undefined;
  }

  const entries = await fs.readdir(keystoreDirectoryPath, { withFileTypes: true });
  const accountFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json"));

  for (const accountFile of accountFiles) {
    const accountFilePath = path.join(keystoreDirectoryPath, accountFile.name);

    try {
      const encrypted = await readKeystoreFile(accountFilePath);
      const decrypted: any = decryptKeystorePayload(encrypted, password);

      // Use the account name from the payload; the filename may have sanitised
      // characters (e.g., @ becomes _)
      const accountName = decrypted.account || path.basename(accountFile.name, ".json");
      accounts[accountName] = decrypted.auth;
    } catch {
      continue;
    }
  }

  return { defaultAccount, accounts };
}

export async function createDefaultAccountKeystore(
  keystoreDirectoryPath: string,
  keystorePassword: string,
  accountName: string = "default",
): Promise<{ testMnemonic: string }> {
  const testMnemonic = TEST_MNEMONIC;

  const createResult = await runDotnsCli([
    "--keystore-path",
    keystoreDirectoryPath,
    "--password",
    keystorePassword,
    "auth",
    "set",
    "--account",
    accountName,
    "--mnemonic",
    testMnemonic,
  ]);

  expect(createResult.exitCode).toBe(1);

  return { testMnemonic };
}

export async function expectJsonHelpOption(args: string[]): Promise<void> {
  const result = await runDotnsCli([...args, "--help"]);
  expect(result.exitCode).toBe(HARNESS_HELP_SUCCESS_EXIT_CODE);
  expect(result.combinedOutput).toContain("--json");
  expect(result.combinedOutput).toContain("Output result as JSON");
}

// The TLD of the deployment under test, read from chain once so integration
// assertions build fully-qualified names against the deployment's suffix; a
// hardcoded ".dot" would be wrong elsewhere. The target environment is chosen with DOTNS_ENV, so pointing
// the suite at a different deployment keeps its expectations correct.
let cachedExpectedTld: string | undefined;

export async function resolveExpectedTld(): Promise<string> {
  if (cachedExpectedTld !== undefined) return cachedExpectedTld;
  const environment = getActiveDotnsEnvironment();
  const rpc = resolveRpc();
  const client = createClient(getWsProvider(rpc));
  try {
    const clientWrapper = new ReviveClientWrapper(client.getTypedApi(paseo) as PolkadotApiClient);
    const ctx = createDotnsContext({ clientWrapper, origin: ALICE_SS58, environment });
    const { tld } = await resolveTldInfo(ctx);
    cachedExpectedTld = tld;
    return tld;
  } finally {
    client.destroy();
  }
}

export function generateGovernanceLabel(maxLen = 5): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz";
  const len = Math.max(1, Math.min(5, maxLen));
  let out = "";
  for (let i = 0; i < len; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}
