import chalk from "chalk";
import { createClient, type PolkadotClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws-provider/node";
import { bulletin } from "@polkadot-api/descriptors";
import { chain } from "@parity/trinity-stack/reader";
import { type Address } from "viem";
import {
  getAssetHubTypedApi,
  getChainTokenInfo,
  ReviveClientWrapper,
  type PolkadotApiClient,
} from "../client/polkadotClient";
import { formatNativeBalance } from "../utils/formatting";
import {
  redactRpcUrl,
  resolveRpc,
  resolveBulletinRpc,
  resolveKeystorePath,
  resolveSignerKind,
  resolveQrAppId,
  resolveQrPeopleEndpoints,
  assertSignerOptions,
  ENV,
  formatPublishedStackHint,
} from "./env";
import { writeSecurityWarning } from "./commands/jsonHelpers";
import { createQrSigner } from "./qrSigner";
import { step, versionLabel } from "./ui";
import {
  resolveAuthSource,
  createAccountFromSource,
  createSubstrateSigner,
} from "../commands/auth";
import type {
  AssetHubContext,
  BulletinContext,
  ChainContext,
  ReadOnlyContext,
} from "../types/types";
import { DEFAULT_NATIVE_TOKEN_DECIMALS, DEFAULT_NATIVE_TOKEN_SYMBOL } from "../utils/constants";
import {
  DOTNS_ENVIRONMENTS,
  getActiveDotnsEnvironment,
  type DotnsEnvironmentConfig,
} from "../utils/environments";
import { createDotnsContext, type DotnsContext, type OperationStatus } from "../core/context";
import { checkProtocolVersion, UnsupportedProtocolVersionError } from "../core/protocolVersion";

type BuildContextOptions = {
  onStatus?: (status: OperationStatus) => void;
  signal?: AbortSignal;
};

// Bridges a connected CLI AssetHubContext onto the core DotnsContext that every
// operation takes. Origin and signer travel together, so the signing account can
// never be mismatched against the charged origin.
export function buildDotnsContext(
  context: AssetHubContext,
  opts?: BuildContextOptions,
): DotnsContext {
  return createDotnsContext({
    clientWrapper: context.clientWrapper,
    origin: context.substrateAddress,
    signer: context.signer,
    environment: context.environment,
    onStatus: opts?.onStatus,
    signal: opts?.signal,
  });
}

// Read-only variant for CLI commands that resolve a ReadOnlyContext: no signer, so
// only reads are callable (writes throw MissingSignerError, which is correct here).
export function buildReadOnlyDotnsContext(
  context: ReadOnlyContext,
  opts?: BuildContextOptions,
): DotnsContext {
  return createDotnsContext({
    clientWrapper: context.clientWrapper,
    origin: context.account.address,
    environment: context.environment,
    onStatus: opts?.onStatus,
    signal: opts?.signal,
  });
}

// Nothing but the built-in default resolved, so the run would sign with the
// mnemonic published in every Substrate tutorial. Refuse unless the caller says
// that is what they want.
export function assertSigningAccountConfigured(
  resolvedFrom: string,
  allowDevAccount: boolean,
): void {
  if (resolvedFrom !== "default") return;

  if (allowDevAccount) {
    writeSecurityWarning("⚠  Signing with the shared public dev account that anyone can control.");
    return;
  }

  throw new Error(
    [
      "No signing account configured — refusing to sign with the shared public dev account.",
      `Set ${ENV.MNEMONIC} or ${ENV.KEY_URI}, run 'dotns auth set', or pass --allow-dev-account`,
      `(env: ${ENV.ALLOW_DEV_ACCOUNT}=1) to sign with the dev account on purpose.`,
    ].join("\n  "),
  );
}

async function logFreeBalance(
  client: any,
  substrateAddress: string,
  nativeTokenDecimals: number,
  nativeTokenSymbol: string,
): Promise<void> {
  try {
    const accountInfo = await client.query.System.Account.getValue(substrateAddress);
    const free = accountInfo?.data?.free as bigint | undefined;
    console.log(
      chalk.gray("  Balance:   ") +
        (free !== undefined
          ? chalk.white(`${formatNativeBalance(free, nativeTokenDecimals)} ${nativeTokenSymbol}`)
          : chalk.yellow("(unavailable)")),
    );
  } catch {
    console.log(chalk.gray("  Balance:   ") + chalk.yellow("(unavailable)"));
  }
}

export type ExpectedChainKind = "asset-hub" | "bulletin" | "people";

const CHAIN_NAMES: Record<ExpectedChainKind, string> = {
  "asset-hub": "Asset Hub",
  bulletin: "bulletin chain",
  people: "People chain",
};

const ENDPOINT_HINTS: Record<ExpectedChainKind, string> = {
  "asset-hub": "Check --env, --stack, --rpc and DOTNS_RPC.",
  bulletin: "Check --env, --stack, --bulletin-rpc and DOTNS_BULLETIN_RPC.",
  people: "Check --env and --stack.",
};

function expectedGenesis(chainKind: ExpectedChainKind, environment: DotnsEnvironmentConfig) {
  if (chainKind === "asset-hub") return environment.genesisHash;
  return chain(environment.descriptor, chainKind === "bulletin" ? "Bulletin" : "People")
    .genesisHash;
}

// Names the chain a genesis hash belongs to when it is one we pin, so a
// mismatch error can say "that endpoint is previewnet's bulletin chain"
// instead of only printing hashes.
function describeKnownChain(genesisHash: string): string | undefined {
  const needle = genesisHash.toLowerCase();
  for (const environment of Object.values(DOTNS_ENVIRONMENTS)) {
    if (environment.genesisHash.toLowerCase() === needle) {
      return `${environment.id}'s Asset Hub`;
    }
    if (chain(environment.descriptor, "Bulletin").genesisHash.toLowerCase() === needle) {
      return `${environment.id}'s bulletin chain`;
    }
    if (chain(environment.descriptor, "People").genesisHash.toLowerCase() === needle) {
      return `${environment.id}'s People chain`;
    }
  }
  return undefined;
}

// Fails when the connected chain is not the one the selected environment's addresses
// belong to. When the environment runs from a bundled copy and no bundled stack lists the
// genesis, the error carries its published `--stack` link. `DOTNS_SKIP_CHAIN_CHECK=1` skips it.
export async function assertExpectedChain(
  rawClient: PolkadotClient,
  chainKind: ExpectedChainKind = "asset-hub",
  environment: DotnsEnvironmentConfig = getActiveDotnsEnvironment(),
): Promise<void> {
  if (process.env[ENV.SKIP_CHAIN_CHECK] === "1") return;
  const expected = expectedGenesis(chainKind, environment);
  const actual = (await rawClient.getChainSpecData()).genesisHash;
  if (typeof actual === "string" && actual.toLowerCase() === expected.toLowerCase()) return;
  const chainName = CHAIN_NAMES[chainKind];
  const known = typeof actual === "string" ? describeKnownChain(actual) : undefined;
  const actualLine = known
    ? `the endpoint is ${known} (genesis ${actual})`
    : `the endpoint reports genesis ${actual}`;
  throw new Error(
    [
      `WRONG CHAIN: refusing to continue.`,
      `Selected environment: ${environment.id} (expects ${chainName} genesis ${expected})`,
      `Connected endpoint:   ${actualLine}`,
      ENDPOINT_HINTS[chainKind],
      ...(environment.publishedLink && !known
        ? [
            `If ${environment.label} restarted, the copy of its stack in this CLI is outdated.`,
            formatPublishedStackHint(environment.publishedLink),
          ]
        : []),
      `Set ${ENV.SKIP_CHAIN_CHECK}=1 to skip this check.`,
    ].join("\n  "),
  );
}

// Refuses a network unless it declares one of the dotNS protocol releases this CLI
// supports. Runs before every read and before anything is signed, so a refused
// network never receives a transaction, account mapping included.
// `DOTNS_SKIP_VERSION_CHECK=1` bypasses it, for a network the CLI cannot vouch for
// but the user chooses to use anyway. Prints nothing, for callers that report their
// own phases.
export async function assertSupportedProtocolVersion(
  clientWrapper: ReviveClientWrapper,
  origin: string,
  environment: DotnsEnvironmentConfig,
): Promise<void> {
  if (process.env[ENV.SKIP_VERSION_CHECK] === "1") return;
  try {
    await checkProtocolVersion(createDotnsContext({ clientWrapper, origin, environment }));
  } catch (error) {
    // The escape hatch is a CLI setting, so the CLI names it.
    if (error instanceof UnsupportedProtocolVersionError) {
      error.message += ` Set ${ENV.SKIP_VERSION_CHECK}=1 to use it anyway.`;
    }
    throw error;
  }
}

// assertSupportedProtocolVersion behind a progress step.
export async function enforceProtocolVersion(
  clientWrapper: ReviveClientWrapper,
  origin: string,
  environment: DotnsEnvironmentConfig,
): Promise<void> {
  if (process.env[ENV.SKIP_VERSION_CHECK] === "1") return;
  await step("Checking dotNS protocol version", async () =>
    assertSupportedProtocolVersion(clientWrapper, origin, environment),
  );
}

export async function displayAccountInformation(
  client: PolkadotApiClient,
  evmAddress: Address,
  substrateAddress: string,
  nativeTokenDecimals: number = DEFAULT_NATIVE_TOKEN_DECIMALS,
  nativeTokenSymbol: string = DEFAULT_NATIVE_TOKEN_SYMBOL,
): Promise<void> {
  const accountInfo = await (client as any).query.System.Account.getValue(substrateAddress);

  console.log(chalk.bold("\n📋 Account Information\n"));
  console.log(chalk.gray("  substrate: ") + chalk.white(substrateAddress));
  console.log(chalk.gray("  evm:       ") + chalk.white(evmAddress));
  console.log(chalk.gray("  nonce:     ") + chalk.white(accountInfo.nonce.toString()));
  console.log(chalk.gray("  consumers: ") + chalk.white(accountInfo.consumers.toString()));
  console.log(chalk.gray("  providers: ") + chalk.white(accountInfo.providers.toString()));
  console.log(
    chalk.gray("  free:      ") +
      chalk.green(
        `${formatNativeBalance(accountInfo.data.free, nativeTokenDecimals)} ${nativeTokenSymbol}`,
      ),
  );
  console.log(
    chalk.gray("  reserved:  ") +
      chalk.white(
        `${formatNativeBalance(accountInfo.data.reserved, nativeTokenDecimals)} ${nativeTokenSymbol}`,
      ),
  );
  console.log(
    chalk.gray("  frozen:    ") +
      chalk.white(
        `${formatNativeBalance(accountInfo.data.frozen, nativeTokenDecimals)} ${nativeTokenSymbol}`,
      ),
  );
}

type ConnectionAndAuth = {
  keystorePath: string;
  rawClient: PolkadotClient;
  tokenInfo: { nativeTokenDecimals: number; nativeTokenSymbol: string };
  auth: Awaited<ReturnType<typeof resolveAuthSource>>;
  account: Awaited<ReturnType<typeof createAccountFromSource>>;
  substrateAddress: string;
  signer: ReturnType<typeof createSubstrateSigner>;
};

// Resolves the signing account and applies the dev-account refusal. It needs no chain,
// so a missing account fails before any network work.
export async function resolveSigningAuth(
  options: any,
  keystorePath: string,
): Promise<ConnectionAndAuth["auth"]> {
  const auth = await step("Resolving account", async () =>
    resolveAuthSource({
      mnemonic: options.mnemonic,
      keyUri: options.keyUri,
      keystorePath,
      account: options.account,
      password: options.password,
    }),
  );

  assertSigningAccountConfigured(
    auth.resolvedFrom,
    options.allowDevAccount === true || process.env[ENV.ALLOW_DEV_ACCOUNT] === "1",
  );
  return auth;
}

// Resolve the account, connect to `rpc`, read token metadata and build the signer:
// the work shared by every chain context regardless of descriptor.
async function connectAndAuthenticate(
  options: any,
  rpc: string,
  chainKind: ExpectedChainKind = "asset-hub",
): Promise<ConnectionAndAuth> {
  assertSignerOptions(options);
  const keystorePath = resolveKeystorePath(options.keystorePath);
  // A paired wallet resolves no local account, so only the keystore signer is checked here.
  const auth =
    resolveSignerKind(options.signer) === "qr"
      ? null
      : await resolveSigningAuth(options, keystorePath);

  const rawClient = await step(`Connecting RPC ${redactRpcUrl(rpc)}`, async () =>
    createClient(getWsProvider(rpc)),
  );
  await step("Checking chain identity", async () => assertExpectedChain(rawClient, chainKind));
  const tokenInfo = await step("Reading chain token metadata", async () =>
    getChainTokenInfo(rawClient),
  );

  if (auth === null) {
    const { origin, signer } = await step("Pairing mobile wallet", async () =>
      createQrSigner({
        appId: resolveQrAppId(options.qrAppId),
        endpoints: resolveQrPeopleEndpoints(options.qrPeopleRpc),
        fresh: options.qrFresh,
      }),
    );
    // Only `.account.address` is read downstream, so the placeholder cast is safe. credential
    // keys the retry cache; the wallet has no local secret, so the deterministic origin is used.
    return {
      keystorePath,
      rawClient,
      tokenInfo,
      auth: {
        source: origin,
        isKeyUri: false,
        resolvedFrom: "cli",
        account: "qr-wallet",
        credential: origin,
      },
      account: { address: origin } as Awaited<ReturnType<typeof createAccountFromSource>>,
      substrateAddress: origin,
      signer,
    };
  }

  const account = await step("Loading keypair", async () =>
    createAccountFromSource(auth.source, auth.isKeyUri),
  );

  return {
    keystorePath,
    rawClient,
    tokenInfo,
    auth,
    account,
    substrateAddress: account.address,
    signer: createSubstrateSigner(account),
  };
}

function logConfiguration(params: {
  environmentLabel: string;
  rpc: string;
  chainLabel: string;
  tokenInfo: { nativeTokenDecimals: number; nativeTokenSymbol: string };
  substrateAddress: string;
  evmAddress?: string;
  authResolvedFrom: string;
  authAccount: string;
}): void {
  console.log(chalk.bold("\n📋 Configuration\n"));
  console.log(chalk.gray("  CLI:       ") + chalk.white(versionLabel()));
  console.log(chalk.gray("  Env:       ") + chalk.white(params.environmentLabel));
  console.log(chalk.gray("  RPC:       ") + chalk.white(redactRpcUrl(params.rpc)));
  console.log(chalk.gray("  Chain:     ") + chalk.white(params.chainLabel));
  console.log(
    chalk.gray("  Token:     ") +
      chalk.white(
        `${params.tokenInfo.nativeTokenSymbol} (${params.tokenInfo.nativeTokenDecimals} decimals)`,
      ),
  );
  console.log(chalk.gray("  Substrate: ") + chalk.white(params.substrateAddress));
  if (params.evmAddress) {
    console.log(chalk.gray("  EVM:       ") + chalk.white(params.evmAddress));
  }
  console.log(chalk.gray("  Auth:      ") + chalk.white(params.authResolvedFrom));
  console.log(chalk.gray("  Account:   ") + chalk.white(params.authAccount));
}

export type AssetHubContextOptions = {
  // False for commands that only report on the account: they read its mapping
  // and never submit map_account.
  mapAccount?: boolean;
};

export async function prepareAssetHubContext(
  options: any,
  { mapAccount = true }: AssetHubContextOptions = {},
): Promise<AssetHubContext> {
  const environment = getActiveDotnsEnvironment();
  const rpc = resolveRpc(options.rpc);
  const { keystorePath, rawClient, tokenInfo, auth, account, substrateAddress, signer } =
    await connectAndAuthenticate(options, rpc);

  const client = getAssetHubTypedApi(rawClient, environment.descriptor.network);
  const clientWrapper = new ReviveClientWrapper(client, tokenInfo);
  const evmAddress = await step("Resolving EVM address", async () =>
    clientWrapper.getEvmAddress(substrateAddress),
  );

  await enforceProtocolVersion(clientWrapper, substrateAddress, environment);

  // Idempotent: submits map_account only when unmapped, so a mapped account incurs no signature.
  const accountAlreadyMapped = mapAccount
    ? (await step("Ensuring account mapped", async () =>
        clientWrapper.ensureAccountMapped(substrateAddress, signer),
      )) === true
    : await clientWrapper.checkIfAccountMapped(substrateAddress);

  logConfiguration({
    environmentLabel: environment.label,
    rpc,
    chainLabel:
      environment.descriptor.network === "polkadot" ? "Polkadot Hub" : "Polkadot Hub TestNet",
    tokenInfo,
    substrateAddress,
    evmAddress,
    authResolvedFrom: auth.resolvedFrom,
    authAccount: auth.account,
  });
  await logFreeBalance(
    client,
    substrateAddress,
    tokenInfo.nativeTokenDecimals,
    tokenInfo.nativeTokenSymbol,
  );

  return {
    useBulletin: false,
    environment,
    rpc,
    keystorePath,
    auth,
    account,
    substrateAddress,
    signer,
    evmAddress,
    accountAlreadyMapped,
    nativeTokenDecimals: tokenInfo.nativeTokenDecimals,
    nativeTokenSymbol: tokenInfo.nativeTokenSymbol,
    client: client as PolkadotApiClient,
    clientWrapper,
  };
}

async function prepareBulletinContext(options: any): Promise<BulletinContext> {
  const environment = getActiveDotnsEnvironment();
  const rpc = resolveBulletinRpc(options.bulletinRpc ?? options.rpc);
  const { keystorePath, rawClient, tokenInfo, auth, account, substrateAddress, signer } =
    await connectAndAuthenticate(options, rpc, "bulletin");

  const client = rawClient.getTypedApi(bulletin);

  logConfiguration({
    environmentLabel: environment.label,
    rpc,
    chainLabel: "Bulletin",
    tokenInfo,
    substrateAddress,
    authResolvedFrom: auth.resolvedFrom,
    authAccount: auth.account,
  });
  await logFreeBalance(
    client,
    substrateAddress,
    tokenInfo.nativeTokenDecimals,
    tokenInfo.nativeTokenSymbol,
  );

  return {
    useBulletin: true,
    environment,
    rpc,
    keystorePath,
    auth,
    account,
    substrateAddress,
    signer,
    nativeTokenDecimals: tokenInfo.nativeTokenDecimals,
    nativeTokenSymbol: tokenInfo.nativeTokenSymbol,
    evmAddress: null,
    client: client,
    clientWrapper: null,
  };
}

export async function prepareContext(options: any): Promise<ChainContext> {
  const useBulletin = options.useBulletin ?? false;

  if (useBulletin) {
    return prepareBulletinContext(options);
  }

  return prepareAssetHubContext(options);
}
