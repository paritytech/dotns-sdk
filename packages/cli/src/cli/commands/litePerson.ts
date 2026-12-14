import { Command, InvalidArgumentError } from "commander";
import chalk from "chalk";
import { createClient, type PolkadotClient, type PolkadotSigner } from "polkadot-api";
import { encodeAddress } from "@polkadot/util-crypto";
import { getWsProvider } from "polkadot-api/ws-provider/node";
import { toHex } from "polkadot-api/utils";
import { polkadotPeople } from "@polkadot-api/descriptors";
import { chain } from "@parity/trinity-stack/reader";
import { createAccountFromSource, createSubstrateSigner } from "../../commands/auth";
import {
  buildLiteRegistration,
  readLitePersonState,
  readLiteRegistrationTerms,
  readMembership,
  readNetworkSuffix,
  submitLiteRegistration,
  waitForLiteRingInclusion,
  type LiteMembership,
  type LiteRegistration,
  type LiteRegistrant,
  type LiteRegistrationSubmission,
  type LiteRegistrationTerms,
  type PeopleApi,
} from "../../commands/litePerson";
import {
  deriveLitePersonKey,
  liteProductId,
  parseMnemonicEntropy,
  type LitePersonKey,
} from "../../commands/litePersonKey";
import { getChainTokenInfo, type NativeTokenInfo } from "../../client/polkadotClient";
import { READ_TIMEOUT_MILLISECONDS, SUBSTRATE_SS58_PREFIX } from "../../utils/constants";
import { getActiveDotnsEnvironment } from "../../utils/environments";
import {
  formatDispatchError,
  formatErrorMessage,
  formatUnixSeconds,
  withTimeout,
} from "../../utils/formatting";
import type { AuthSource } from "../../types/types";
import { assertExpectedChain, resolveSigningAuth } from "../context";
import { ENV, resolveKeystorePath, resolveSignerKind } from "../env";
import { confirm } from "../io";
import { printCommandHeader, step } from "../ui";
import { addKeystoreOptions, addNetworkOptions } from "./authOptions";
import { formatTokenAmount, typedAmount } from "./governance";
import {
  emitJsonResult,
  getJsonFlag,
  getMergedOptions,
  handleCommandError,
  maybeQuiet,
} from "./jsonHelpers";
import { resolveReadOnlyAuth } from "./lookup";

type LiteStatusOptions = AuthSource & {
  signer?: string;
  allowDevAccount?: boolean;
  showEntropy: boolean;
};

type LiteRegisterOptions = LiteStatusOptions & { wait: number; yes: boolean };

// A connection to the People chain of the selected network, with the account's Lite person key.
type LiteSession = {
  client: PolkadotClient;
  api: PeopleApi;
  token: NativeTokenInfo;
  registrant: LiteRegistrant;
  signer: PolkadotSigner;
  productId: string;
  key: LitePersonKey;
  memberKeyHex: string;
};

/** Whether the chain would take the registration, and the fee it would charge. */
export type LiteRegistrationCheck =
  | { kind: "ready"; registrationFee: bigint }
  | { kind: "refused"; reason: string };

type PaidRegistration = LiteRegistrationSubmission & { registrationFee: bigint };

const NOT_SUBMITTED_NOTE = "The command did not submit a transaction.";

function parseWaitMinutes(value: string): number {
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new InvalidArgumentError("Expected a number of minutes, 0 or more.");
  }
  return minutes;
}

function formatAmount(token: NativeTokenInfo, value: bigint): string {
  return formatTokenAmount(value, token.nativeTokenDecimals, token.nativeTokenSymbol);
}

/**
 * Resolves the account, connects to the People chain of the selected stack and derives the
 * account's Lite person key there. Signing resolves the account the way write commands do;
 * otherwise it resolves the way reads do. A credential without a recovery phrase fails before
 * any network access.
 */
async function openLiteSession(options: LiteStatusOptions, signing: boolean): Promise<LiteSession> {
  if (resolveSignerKind(options.signer) === "qr") {
    throw new Error(
      "Devicehood derives the ring-VRF key from the account's recovery phrase, and a " +
        "QR-paired wallet does not share it. Use a credential that contains the phrase: " +
        `--mnemonic, ${ENV.MNEMONIC}, a key URI that starts with it, or a keystore account.`,
    );
  }
  const auth = signing
    ? await resolveSigningAuth(options, resolveKeystorePath(options.keystorePath))
    : await resolveReadOnlyAuth(options, true);
  const rootEntropy = parseMnemonicEntropy(auth.source);
  const account = await step("Loading keypair", () =>
    createAccountFromSource(auth.source, auth.isKeyUri),
  );

  const environment = getActiveDotnsEnvironment();
  const people = chain(environment.descriptor, "People");
  const client = createClient(getWsProvider([...people.rpc]));
  try {
    const { properties } = await step(`Connecting to the ${environment.label} People chain`, () =>
      withTimeout(
        assertExpectedChain(client, "people", environment).then(() => client.getChainSpecData()),
        READ_TIMEOUT_MILLISECONDS,
        `Connecting to the ${environment.label} People chain`,
      ),
    );
    const api = client.getTypedApi(polkadotPeople);
    const [token, networkSuffix] = await Promise.all([
      getChainTokenInfo(client),
      readNetworkSuffix(api),
    ]);
    const key = await step("Deriving the devicehood key", () =>
      deriveLitePersonKey(rootEntropy, networkSuffix),
    );
    const productId = liteProductId(networkSuffix);
    const address = encodeAddress(
      account.publicKey,
      typeof properties?.ss58Format === "number" ? properties.ss58Format : SUBSTRATE_SS58_PREFIX,
    );
    console.log(chalk.gray("\n  Env:        ") + chalk.white(environment.label));
    console.log(chalk.gray("  Account:    ") + chalk.white(address));
    console.log(chalk.gray("  Product:    ") + chalk.white(productId));
    const memberKeyHex = toHex(key.memberKey);
    console.log(chalk.gray("  Member key: ") + chalk.white(memberKeyHex));
    return {
      client,
      api,
      token,
      registrant: { address, publicKey: account.publicKey },
      signer: createSubstrateSigner(account),
      productId,
      key,
      memberKeyHex,
    };
  } catch (error) {
    client.destroy();
    throw error;
  }
}

function describeMembership(membership: LiteMembership): string {
  switch (membership.kind) {
    case "absent":
      return "not in the people-lite collection";
    case "suspended":
      return "suspended from the people-lite collection";
    case "onboarding":
      return (
        `in the onboarding queue since ${formatUnixSeconds(membership.queuedAt)}, with ` +
        `${membership.queuedKeys} key(s) queued; rings take queued keys in groups of ${membership.groupSize}`
      );
    case "awaiting-root":
      return (
        `in devicehood ring ${membership.ringIndex} at position ${membership.ringPosition}, ` +
        "which the ring's root does not cover yet"
      );
    case "included":
      return (
        `in devicehood ring ${membership.ringIndex} at position ${membership.ringPosition}, ` +
        `covered by root revision ${membership.revision}`
      );
  }
}

/**
 * Turns the chain's dry run of the registration into a decision: the fee to confirm, or the
 * reason the registration cannot go ahead. The free balance must cover the fee, the estimated
 * transaction fee, and the existential deposit or the frozen funds that reserved funds do not
 * cover, whichever is larger, which must remain for the account to stay alive.
 */
export function checkLiteRegistration(
  address: string,
  token: NativeTokenInfo,
  terms: LiteRegistrationTerms,
): LiteRegistrationCheck {
  const formatTokens = (value: bigint) => formatAmount(token, value);
  const reject = (text: string): LiteRegistrationCheck => ({
    kind: "refused",
    reason: `${text} ${NOT_SUBMITTED_NOTE}`,
  });
  const { free, reserved, frozen } = terms.balance;
  const minimumRemainder =
    frozen - reserved > terms.existentialDeposit ? frozen - reserved : terms.existentialDeposit;
  if (!terms.dryRun.ok) {
    const error = terms.dryRun.error;
    if (error.type === "Module" && error.value.type === "PeopleLite") {
      switch (error.value.value.type) {
        case "AlreadyRegistered":
          return reject(`${address} already has devicehood.`);
        case "AccountInUse":
          return reject(
            `${address} is set as the account of a devicehood alias, so it cannot register for ` +
              "devicehood. Register from another account.",
          );
        case "KeyAlreadyInUse":
          return reject("Another account registered the ring-VRF key of this recovery phrase.");
        case "TooManyLitePeople":
          return reject(
            "The People chain is at its cap on devicehood registrations and does not accept new ones.",
          );
        case "PaidRegistrationLimitReached":
          return reject(
            "Paid devicehood registrations on the People chain are closed for now. Try again later.",
          );
        case "InvalidProofOfOwnership":
          return reject("The People chain rejects the proof of ownership of the ring-VRF key.");
      }
    }
    if (error.type === "Token" || (error.type === "Module" && error.value.type === "Balances")) {
      const spendable = free > minimumRemainder ? free - minimumRemainder : 0n;
      return reject(
        `${address} can spend ${formatTokens(spendable)} on the People chain, which does not ` +
          `cover the registration fee (${formatDispatchError(error)}). Send more to it on the ` +
          "People chain and run the command again.",
      );
    }
    return reject(`The People chain rejects the registration with ${formatDispatchError(error)}.`);
  }

  const registrationFee = terms.dryRun.registrationFee;
  const requiredBalance = registrationFee + terms.transactionFee + minimumRemainder;
  if (free < requiredBalance) {
    // The exact shortfall: the shown amounts are cut to 4 decimals and would understate it.
    const shortfall = typedAmount(requiredBalance - free, token.nativeTokenDecimals);
    return reject(
      `${address} has ${formatTokens(free)} on the People chain, and registering costs ` +
        `${formatTokens(requiredBalance)}: the ${formatTokens(registrationFee)} registration ` +
        `fee, about ${formatTokens(terms.transactionFee)} in transaction fees, and ` +
        `${formatTokens(minimumRemainder)} that must remain for the account to stay alive. ` +
        `Send at least ${shortfall} ${token.nativeTokenSymbol} more to it on the People chain.`,
    );
  }
  return { kind: "ready", registrationFee };
}

function printEntropy(key: LitePersonKey): void {
  console.log(chalk.bold("\n  PERSON_RING_VRF_ENTROPY=") + chalk.white(toHex(key.ringVrfEntropy)));
  console.log(
    chalk.yellow(
      "  ⚠ Secret: this entropy controls the account's devicehood. Store it like a mnemonic, for example " +
        "as a CI secret, and do not write it to logs.",
    ),
  );
}

/**
 * Dry-runs the registration, shows the fee and prompts for confirmation unless `--yes` is set,
 * then submits it. Throws when the chain would reject the registration, and exits when the
 * prompt is declined.
 */
async function registerAfterConfirmation(
  session: LiteSession,
  options: LiteRegisterOptions,
): Promise<PaidRegistration> {
  const registration = await buildLiteRegistration(session.api, session.registrant, session.key);
  const terms = await step("Dry-running the registration", () =>
    readLiteRegistrationTerms(session.api, session.registrant.address, registration),
  );
  const check = checkLiteRegistration(session.registrant.address, session.token, terms);
  if (check.kind === "refused") throw new Error(check.reason);

  const fee = formatAmount(session.token, check.registrationFee);
  console.log(chalk.gray("\n  Fee:        ") + chalk.white(`${fee}, not refundable`));
  console.log(
    chalk.gray("  Tx fee:     ") +
      chalk.white(`about ${formatAmount(session.token, terms.transactionFee)}`),
  );
  console.log(
    chalk.gray("  Balance:    ") + chalk.white(formatAmount(session.token, terms.balance.free)),
  );
  if (!options.yes) {
    if (!process.stdin.isTTY) {
      throw new Error(
        `Registering pays a non-refundable ${fee} fee, and the command prompts for ` +
          "confirmation first. Run it in an interactive terminal, or pass --yes to confirm in " +
          "advance.",
      );
    }
    if (!(await confirm(`Pay the non-refundable ${fee} registration fee?`))) {
      console.log(chalk.gray(`\nCancelled. ${NOT_SUBMITTED_NOTE}\n`));
      process.exit(0);
    }
  }
  const submission = await step("Submitting PeopleLite.register_with_fee", () =>
    submitLiteRegistration(registration, session.signer),
  );
  return { ...submission, registrationFee: check.registrationFee };
}

function sessionFields(session: LiteSession, showEntropy: boolean) {
  return {
    address: session.registrant.address,
    productId: session.productId,
    memberKey: session.memberKeyHex,
    ...(showEntropy ? { ringVrfEntropy: toHex(session.key.ringVrfEntropy) } : {}),
  };
}

async function runRegister(options: LiteRegisterOptions, command: Command): Promise<void> {
  const jsonOutput = getJsonFlag(command);
  try {
    const merged = getMergedOptions(command, options) as LiteRegisterOptions;
    if (jsonOutput && !merged.yes) {
      throw new Error(
        "--json requires --yes: registering pays a non-refundable fee, and --json leaves " +
          "the confirmation prompt out.",
      );
    }
    if (!jsonOutput) printCommandHeader("Register devicehood");
    const session = await maybeQuiet(jsonOutput, () => openLiteSession(merged, true));
    try {
      const { address } = session.registrant;
      const state = await maybeQuiet(jsonOutput, () =>
        step("Reading the devicehood registration", () =>
          readLitePersonState(session.api, address, session.key.memberKey),
        ),
      );

      let paidRegistration: PaidRegistration | null = null;
      switch (state.registration.kind) {
        case "other-key":
          throw new Error(
            `${address} already has devicehood with ring-VRF key ` +
              `${state.registration.registeredKey}, and its recovery phrase derives ` +
              `${session.memberKeyHex} for ${session.productId}. An account registers ` +
              `once. ${NOT_SUBMITTED_NOTE}`,
          );
        case "key-used-by-other-account":
          throw new Error(
            `Another account registered the ring-VRF key that the recovery phrase of ${address} ` +
              `derives for ${session.productId}, so ${address} cannot register with it. ` +
              NOT_SUBMITTED_NOTE,
          );
        case "this-key":
          if (!jsonOutput) {
            console.log(
              chalk.gray(
                `\n  The account already has devicehood with this key. ${NOT_SUBMITTED_NOTE}`,
              ),
            );
          }
          break;
        case "none":
          paidRegistration = await maybeQuiet(jsonOutput, () =>
            registerAfterConfirmation(session, merged),
          );
          if (!jsonOutput) {
            console.log(chalk.gray("\n  Tx:         ") + chalk.blue(paidRegistration.txHash));
            console.log(chalk.gray("  Block:      ") + chalk.white(paidRegistration.blockHash));
          }
          break;
      }

      // After a paid registration the earlier read is out of date: report the membership as
      // unknown (null) until a read after the registration succeeds.
      let membership: LiteMembership | null = paidRegistration === null ? state.membership : null;
      let waitError: string | null = null;
      const waitMs = merged.wait * 60_000;
      if (
        membership?.kind !== "included" &&
        membership?.kind !== "suspended" &&
        (paidRegistration !== null || waitMs > 0)
      ) {
        let lastUpdate = "";
        try {
          if (waitMs > 0) {
            membership = await maybeQuiet(jsonOutput, () =>
              waitForLiteRingInclusion(session.api, session.key.memberKey, {
                timeoutMs: waitMs,
                onUpdate: (update) => {
                  membership = update;
                  const description = describeMembership(update);
                  if (description !== lastUpdate) console.log(chalk.gray(`  ${description}`));
                  lastUpdate = description;
                },
              }),
            );
          } else {
            membership = await readMembership(session.api, session.key.memberKey);
          }
        } catch (error) {
          if (paidRegistration === null) throw error;
          waitError = formatErrorMessage(error);
        }
      }
      if (membership?.kind === "suspended") {
        throw new Error(
          `The ring-VRF key ${session.memberKeyHex} is suspended from the people-lite ` +
            "collection, so it cannot prove membership.",
        );
      }

      const result = {
        ...sessionFields(session, merged.showEntropy),
        submitted: paidRegistration !== null,
        registrationFee: paidRegistration?.registrationFee ?? null,
        txHash: paidRegistration?.txHash ?? null,
        blockHash: paidRegistration?.blockHash ?? null,
        membership,
        ...(waitError === null ? {} : { waitError }),
      };
      if (!emitJsonResult(jsonOutput, result)) {
        console.log(
          chalk.gray("\n  Ring:       ") +
            chalk.white(membership === null ? "unknown" : describeMembership(membership)),
        );
        if (waitError !== null) {
          console.log(chalk.yellow(`  The ring wait stopped early: ${waitError}`));
        }
        if (merged.showEntropy) printEntropy(session.key);
        if (membership?.kind === "included") {
          console.log(chalk.green("\n✓ Devicehood key in a built ring\n"));
        } else {
          console.log(
            chalk.yellow(
              "\n  The key is not in a built devicehood ring yet. Run this command again, which does " +
                "not submit anything for a registered account, or follow it with " +
                "`dotns pop devicehood status`.\n",
            ),
          );
        }
      }
    } finally {
      session.client.destroy();
    }
    process.exit(0);
  } catch (error) {
    handleCommandError(jsonOutput, error, command);
  }
}

function describeRegistration(registration: LiteRegistration): string {
  switch (registration.kind) {
    case "none":
      return "no";
    case "this-key":
      return "yes, with this key";
    case "other-key":
      return `yes, with ring-VRF key ${registration.registeredKey}, which this recovery phrase does not derive`;
    case "key-used-by-other-account":
      return "no, and another account registered this key";
  }
}

async function runStatus(options: LiteStatusOptions, command: Command): Promise<void> {
  const jsonOutput = getJsonFlag(command);
  try {
    const merged = getMergedOptions(command, options) as LiteStatusOptions;
    if (!jsonOutput) printCommandHeader("Devicehood status");
    const session = await maybeQuiet(jsonOutput, () => openLiteSession(merged, false));
    try {
      const state = await maybeQuiet(jsonOutput, () =>
        step("Reading the devicehood registration", () =>
          readLitePersonState(session.api, session.registrant.address, session.key.memberKey),
        ),
      );
      if (
        !emitJsonResult(jsonOutput, {
          ...sessionFields(session, merged.showEntropy),
          registration: state.registration,
          membership: state.membership,
        })
      ) {
        console.log(
          chalk.gray("\n  Registered: ") + chalk.white(describeRegistration(state.registration)),
        );
        console.log(
          chalk.gray("  Ring:       ") + chalk.white(describeMembership(state.membership)),
        );
        if (merged.showEntropy) printEntropy(session.key);
        console.log();
      }
    } finally {
      session.client.destroy();
    }
    process.exit(0);
  } catch (error) {
    handleCommandError(jsonOutput, error, command);
  }
}

export function attachDevicehoodCommands(popCommand: Command): void {
  const liteCommand = popCommand
    .command("devicehood")
    .description("Devicehood on the People chain, which lets an account claim Bulletin storage");

  const registerCommand = liteCommand
    .command("register")
    .description(
      "Register the signing account for devicehood by paying the non-refundable registration fee",
    )
    .option(
      "--wait <minutes>",
      "Minutes to wait for the key to enter a built devicehood ring; 0 returns without waiting",
      parseWaitMinutes,
      30,
    )
    .option("-y, --yes", "Pay the registration fee without the confirmation prompt", false)
    .option("--show-entropy", "Also print the ring-VRF entropy, which is a secret", false)
    .option(
      "--allow-dev-account",
      `Sign with the shared public dev account when no auth is configured (env: ${ENV.ALLOW_DEV_ACCOUNT})`,
    )
    .option("--json", "Output result as JSON (suppresses all other output); requires --yes", false);
  addKeystoreOptions(addNetworkOptions(registerCommand)).action(runRegister);

  const statusCommand = liteCommand
    .command("status")
    .description(
      "Show the account's devicehood registration and its key's place in the devicehood rings",
    )
    .option("--show-entropy", "Also print the ring-VRF entropy, which is a secret", false)
    .option("--json", "Output result as JSON (suppresses all other output)", false);
  addKeystoreOptions(addNetworkOptions(statusCommand)).action(runStatus);
}
