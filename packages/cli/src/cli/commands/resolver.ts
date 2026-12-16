import { printCommandHeader } from "../ui";
import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import { getResolver, setContentResolver } from "../../commands/resolver";
import { addAuthOptions } from "./authOptions";
import { buildDotnsContext, buildReadOnlyDotnsContext, prepareAssetHubContext } from "../context";
import { prepareReadOnlyContext } from "./lookup";
import { makeOnStatus } from "../txStatus";
import {
  getMergedOptions,
  getJsonFlag,
  maybeQuiet,
  emitJsonResult,
  handleCommandError,
} from "./jsonHelpers";

export function attachResolverCommands(root: Command) {
  const resolverCommand = root
    .command("resolver")
    .description("View or set the resolver that stores a name's content hash and text records");

  addAuthOptions(resolverCommand);

  const viewCommand = resolverCommand
    .command("view <name>")
    .description("Show which resolver a name points at")
    .option("--json", "Output result as JSON (suppresses all other output)", false);
  addAuthOptions(viewCommand).action(async (name: string, options: object, command: Command) => {
    const jsonOutput = getJsonFlag(command);
    try {
      const mergedOptions = getMergedOptions(command, options);
      const context = await maybeQuiet(jsonOutput, () =>
        prepareReadOnlyContext(mergedOptions as never),
      );
      if (!jsonOutput) printCommandHeader("Resolver View");
      const ctx = buildReadOnlyDotnsContext(context, { onStatus: makeOnStatus(ora()) });

      const result = await maybeQuiet(jsonOutput, () => getResolver(ctx, name));

      if (!emitJsonResult(jsonOutput, result)) {
        console.log(chalk.gray("  domain:   ") + chalk.cyan(result.domain));
        console.log(
          chalk.gray("  resolver: ") +
            (result.resolver ? chalk.white(result.resolver) : chalk.yellow("(not set)")),
        );
        if (!result.isContentResolver) {
          console.log(
            chalk.yellow(
              "\n  Content hash and text records of this name do not resolve; `dotns resolver set` points it at the content resolver.",
            ),
          );
        }
        console.log(chalk.green("\n✓ Complete\n"));
      }
      process.exit(0);
    } catch (error) {
      handleCommandError(jsonOutput, error);
    }
  });

  const setCommand = resolverCommand
    .command("set <name>")
    .description(
      "Point a name, or a subname under a name you manage, at the content resolver, so its content hash and text records resolve",
    )
    .option("--json", "Output result as JSON (suppresses all other output)", false);
  addAuthOptions(setCommand).action(async (name: string, options: object, command: Command) => {
    const jsonOutput = getJsonFlag(command);
    try {
      const mergedOptions = getMergedOptions(command, options);
      const context = await maybeQuiet(jsonOutput, () => prepareAssetHubContext(mergedOptions));
      if (!jsonOutput) printCommandHeader("Resolver Set");
      const ctx = buildDotnsContext(context, { onStatus: makeOnStatus(ora(), "resolver") });

      const result = await maybeQuiet(jsonOutput, () => setContentResolver(ctx, name));

      if (!emitJsonResult(jsonOutput, result)) {
        console.log(chalk.gray("  domain:   ") + chalk.cyan(result.domain));
        console.log(chalk.gray("  resolver: ") + chalk.white(result.resolver));
        console.log(
          chalk.gray("  tx:       ") +
            (result.txHash
              ? chalk.blue(result.txHash)
              : chalk.gray("(already set, transaction not sent)")),
        );
        console.log(chalk.green("\n✓ Complete\n"));
      }
      process.exit(0);
    } catch (error) {
      handleCommandError(jsonOutput, error);
    }
  });
}
