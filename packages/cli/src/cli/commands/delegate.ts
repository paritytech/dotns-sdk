import { printCommandHeader } from "../ui";
import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import { type Address } from "viem";
import {
  setNameDelegate,
  revokeNameDelegate,
  getNameDelegate,
  setRecordDelegate,
  getRecordDelegate,
  buildRecordDelegateCall,
} from "../../commands/delegate";
import { ownEvmAddress } from "../../core/context";
import { isSs58Address } from "../../utils/validation";
import { formatTokenAmount } from "./governance";
import { resolveTransferRecipient } from "../transfer";
import { inspectName } from "../../commands/inspectName";
import { assertIsToken, assertIsOwner, assertRegistered } from "../../commands/preflight";
import { addAuthOptions } from "./authOptions";
import { prepareAssetHubContext, buildDotnsContext, buildReadOnlyDotnsContext } from "../context";
import { makeOnStatus } from "../txStatus";
import { prepareReadOnlyContext } from "./lookup";
import {
  getMergedOptions,
  getJsonFlag,
  maybeQuiet,
  emitJsonResult,
  handleCommandError,
} from "./jsonHelpers";

interface DelegateCommonOptions {
  rpc?: string;
}

interface DelegateRecordsOptions extends DelegateCommonOptions {
  revoke?: boolean;
  dryRun?: boolean;
  owner?: string;
}

interface DelegateRecordsStatusOptions extends DelegateCommonOptions {
  owner?: string;
}

export function attachDelegateCommands(root: Command) {
  const delegateCommand = root
    .command("delegate")
    .description("Let another account manage and transfer one of your names");
  addAuthOptions(delegateCommand);

  const setCommand = delegateCommand
    .command("set <name> <delegate>")
    .description(
      "Delegate full control of a name; delegate may be an EVM address, SS58 address, or domain name",
    )
    .option("--json", "Output result as JSON (suppresses all other output)", false);
  addAuthOptions(setCommand).action(
    async (name: string, delegate: string, options: DelegateCommonOptions, command: Command) => {
      const jsonOutput = getJsonFlag(command);
      try {
        const mergedOptions = getMergedOptions(command, options);
        const context = await maybeQuiet(jsonOutput, () => prepareAssetHubContext(mergedOptions));

        if (!jsonOutput) printCommandHeader("Delegate name");
        const spinner = ora();
        const ctx = buildDotnsContext(context, { onStatus: makeOnStatus(spinner, "Delegating") });

        const delegateAddress = await maybeQuiet(jsonOutput, () =>
          resolveTransferRecipient(ctx, delegate),
        );

        if (!jsonOutput) {
          console.log(chalk.gray("  name:     ") + chalk.cyan(name));
          console.log(chalk.gray("  delegate: ") + chalk.white(delegateAddress));
        }

        // `approve` reverts on a node with no token, so refuse that up front. It succeeds on
        // a soulbound name even though the delegate can never transfer it; whether that
        // approval is still worth granting is the user's call, so this only warns.
        const inspection = await maybeQuiet(jsonOutput, () => inspectName(ctx, name));
        assertRegistered(inspection, "delegate");
        assertIsToken(inspection, "delegate");
        assertIsOwner(inspection, context.evmAddress as Address, "delegate");
        if (inspection.soulbound && !jsonOutput) {
          console.log(
            chalk.yellow(
              "  warning:  soulbound name issued through the gateway pallet; the delegate can never transfer or release it",
            ),
          );
        }

        const result = await maybeQuiet(jsonOutput, () =>
          setNameDelegate(ctx, name, delegateAddress as Address),
        );

        if (!emitJsonResult(jsonOutput, { ...result, soulbound: inspection.soulbound })) {
          console.log(chalk.gray("  tx:       ") + chalk.blue(result.txHash));
          console.log(chalk.green("\n✓ Complete\n"));
        }
        process.exit(0);
      } catch (error) {
        handleCommandError(jsonOutput, error);
      }
    },
  );

  const revokeCommand = delegateCommand
    .command("revoke <name>")
    .description("Revoke any delegate currently set on a name")
    .option("--json", "Output result as JSON (suppresses all other output)", false);
  addAuthOptions(revokeCommand).action(
    async (name: string, options: DelegateCommonOptions, command: Command) => {
      const jsonOutput = getJsonFlag(command);
      try {
        const mergedOptions = getMergedOptions(command, options);
        const context = await maybeQuiet(jsonOutput, () => prepareAssetHubContext(mergedOptions));

        if (!jsonOutput) printCommandHeader("Revoke delegate");
        const spinner = ora();
        const ctx = buildDotnsContext(context, {
          onStatus: makeOnStatus(spinner, "Revoking delegate on"),
        });

        const result = await maybeQuiet(jsonOutput, () => revokeNameDelegate(ctx, name));

        if (!emitJsonResult(jsonOutput, result)) {
          console.log(chalk.gray("  name: ") + chalk.cyan(result.name));
          console.log(chalk.gray("  tx:   ") + chalk.blue(result.txHash));
          console.log(chalk.green("\n✓ Complete\n"));
        }
        process.exit(0);
      } catch (error) {
        handleCommandError(jsonOutput, error);
      }
    },
  );

  const statusCommand = delegateCommand
    .command("status <name>")
    .description("Show the current delegate for a name")
    .option("--json", "Output result as JSON (suppresses all other output)", false);
  addAuthOptions(statusCommand).action(
    async (name: string, options: DelegateCommonOptions, command: Command) => {
      const jsonOutput = getJsonFlag(command);
      try {
        const mergedOptions = getMergedOptions(command, options);
        const context = await maybeQuiet(jsonOutput, () =>
          prepareReadOnlyContext(mergedOptions as never),
        );

        if (!jsonOutput) printCommandHeader("Delegate status");
        const spinner = ora();
        const ctx = buildReadOnlyDotnsContext(context, { onStatus: makeOnStatus(spinner) });

        const delegate = await maybeQuiet(jsonOutput, () => getNameDelegate(ctx, name));

        if (!emitJsonResult(jsonOutput, { name, delegate })) {
          if (delegate === null) {
            console.log(chalk.gray("  no delegate set"));
          } else {
            console.log(chalk.gray("  delegate: ") + chalk.white(delegate));
          }
          console.log(chalk.green("\n✓ Complete\n"));
        }
        process.exit(0);
      } catch (error) {
        handleCommandError(jsonOutput, error);
      }
    },
  );

  const recordsCommand = delegateCommand
    .command("records <operator>")
    .description(
      "Let another account edit records on all your names; operator may be an EVM address, SS58 address, or domain name",
    )
    .option("--revoke", "Revoke record-editing access instead of granting it", false)
    .option(
      "--dry-run",
      "Print the call for --owner to submit, for example through a multisig, without signing",
      false,
    )
    .option("--owner <ss58>", "With --dry-run: the owner account that submits the call")
    .option("--json", "Output result as JSON (suppresses all other output)", false);
  addAuthOptions(recordsCommand).action(
    async (operator: string, options: DelegateRecordsOptions, command: Command) => {
      const jsonOutput = getJsonFlag(command);
      try {
        const mergedOptions = getMergedOptions(command, options);
        const approved = !options.revoke;
        if (options.dryRun) {
          if (!options.owner || !isSs58Address(options.owner)) {
            throw new Error(
              "--dry-run builds the call for the account that submits it: pass its SS58 address with --owner.",
            );
          }
          await printRecordDelegateCall(
            mergedOptions as never,
            options.owner,
            operator,
            approved,
            jsonOutput,
          );
          process.exit(0);
        }
        if (options.owner) {
          throw new Error("--owner only works with --dry-run; without it the signer is the owner.");
        }
        const context = await maybeQuiet(jsonOutput, () => prepareAssetHubContext(mergedOptions));

        if (!jsonOutput) {
          printCommandHeader(approved ? "Delegate records" : "Revoke record delegate");
        }
        const spinner = ora();
        const ctx = buildDotnsContext(context, {
          onStatus: makeOnStatus(spinner, "Delegating record control to"),
        });

        const operatorAddress = await maybeQuiet(jsonOutput, () =>
          resolveTransferRecipient(ctx, operator),
        );

        if (!jsonOutput) {
          console.log(chalk.gray("  operator: ") + chalk.white(operatorAddress));
        }

        const result = await maybeQuiet(jsonOutput, () =>
          setRecordDelegate(ctx, operatorAddress as Address, approved),
        );

        if (!emitJsonResult(jsonOutput, result)) {
          console.log(chalk.gray("  tx:       ") + chalk.blue(result.txHash));
          console.log(chalk.green("\n✓ Complete\n"));
        }
        process.exit(0);
      } catch (error) {
        handleCommandError(jsonOutput, error);
      }
    },
  );

  const recordsStatusCommand = delegateCommand
    .command("records-status <operator>")
    .description(
      "Show whether an operator may edit records on all your names, or on those of --owner",
    )
    .option(
      "--owner <account>",
      "The owner whose approval to check, instead of the signing account",
    )
    .option("--json", "Output result as JSON (suppresses all other output)", false);
  addAuthOptions(recordsStatusCommand).action(
    async (operator: string, options: DelegateRecordsStatusOptions, command: Command) => {
      const jsonOutput = getJsonFlag(command);
      try {
        const mergedOptions = getMergedOptions(command, options);
        const context = await maybeQuiet(jsonOutput, () =>
          prepareReadOnlyContext(mergedOptions as never, { reportsOnCaller: !options.owner }),
        );

        if (!jsonOutput) printCommandHeader("Record delegate status");
        const spinner = ora();
        const ctx = buildReadOnlyDotnsContext(context, { onStatus: makeOnStatus(spinner) });

        const [operatorAddress, ownerAddress] = await maybeQuiet(jsonOutput, () =>
          Promise.all([
            resolveTransferRecipient(ctx, operator),
            options.owner ? resolveTransferRecipient(ctx, options.owner) : ownEvmAddress(ctx),
          ]),
        );

        const approved = await maybeQuiet(jsonOutput, () =>
          getRecordDelegate(ctx, operatorAddress, ownerAddress),
        );

        if (
          !emitJsonResult(jsonOutput, { owner: ownerAddress, operator: operatorAddress, approved })
        ) {
          console.log(chalk.gray("  owner:    ") + chalk.white(ownerAddress));
          console.log(chalk.gray("  operator: ") + chalk.white(operatorAddress));
          console.log(
            chalk.gray("  approved: ") + (approved ? chalk.green("yes") : chalk.gray("no")),
          );
          console.log(chalk.green("\n✓ Complete\n"));
        }
        process.exit(0);
      } catch (error) {
        handleCommandError(jsonOutput, error);
      }
    },
  );
}

async function printRecordDelegateCall(
  options: Parameters<typeof prepareReadOnlyContext>[0],
  owner: string,
  operator: string,
  approved: boolean,
  jsonOutput: boolean,
): Promise<void> {
  const context = await maybeQuiet(jsonOutput, () => prepareReadOnlyContext(options));
  if (!jsonOutput) {
    printCommandHeader(
      approved ? "Delegate records (call only)" : "Revoke record delegate (call only)",
    );
  }
  const ctx = buildReadOnlyDotnsContext(context, { onStatus: makeOnStatus(ora()) });
  const operatorAddress = await maybeQuiet(jsonOutput, () =>
    resolveTransferRecipient(ctx, operator),
  );
  const call = await maybeQuiet(jsonOutput, () =>
    buildRecordDelegateCall(ctx, owner, operatorAddress as Address, approved),
  );
  if (emitJsonResult(jsonOutput, call)) return;
  const fee = formatTokenAmount(call.estimatedFee, ctx.nativeTokenDecimals, ctx.nativeTokenSymbol);
  console.log(chalk.gray("  owner:    ") + chalk.white(call.owner));
  console.log(chalk.gray("  operator: ") + chalk.white(call.operator));
  console.log(chalk.gray("  action:   ") + chalk.white(approved ? "approve" : "revoke"));
  console.log(
    chalk.gray("  fee:      ") + chalk.white(`about ${fee}, without the multisig's own fee`),
  );
  console.log(chalk.gray("  call:     ") + chalk.cyan(call.callData));
  console.log(
    chalk.gray(
      `\n  Submit this call from ${call.owner}, for example as the call of a multisig proposal. ` +
        "The dry run from that account succeeded.\n",
    ),
  );
}
