import { encodeFunctionData, type Abi, type Address, type Hex } from "viem";
import type { PolkadotSigner } from "polkadot-api";
import type {
  ContractBatchCall,
  ReviveClientWrapper,
  UnsignedContractCall,
} from "../client/polkadotClient";
import type { TransactionStatus } from "../types/types";
import { OPERATION_TIMEOUT_MILLISECONDS, READ_TIMEOUT_MILLISECONDS } from "../utils/constants";
import {
  resolveDotnsEnvironment,
  type DotnsContractAddresses,
  type DotnsEnvironmentConfig,
} from "../utils/environments";
import { isValidSubstrateAddress } from "../utils/validation";
import { performContractCall, runContractOperation } from "../utils/contractInteractions";
import { withTimeout } from "../utils/formatting";

export type OperationStatus = TransactionStatus | "reading" | "waiting" | "mapping";

export type DotnsContext = Readonly<{
  clientWrapper: ReviveClientWrapper;
  contracts: Readonly<DotnsContractAddresses>;
  origin: string;
  signer?: PolkadotSigner;
  nativeTokenDecimals: number;
  nativeTokenSymbol: string;
  readTimeoutMs: number;
  opTimeoutMs: number;
  signal?: AbortSignal;
  onStatus: (status: OperationStatus) => void;
}>;

export type CreateDotnsContextOptions = {
  clientWrapper: ReviveClientWrapper;
  origin: string;
  signer?: PolkadotSigner;
  /** A bundled environment id or alias, or an environment from `loadDotnsStack`; polkadot by default. */
  environment?: string | DotnsEnvironmentConfig;
  readTimeoutMs?: number;
  opTimeoutMs?: number;
  signal?: AbortSignal;
  onStatus?: (status: OperationStatus) => void;
};

export class MissingSignerError extends Error {
  constructor() {
    super("This operation writes on-chain and requires a signer; create the context with one.");
    this.name = "MissingSignerError";
  }
}

export class UnmappedOriginError extends Error {
  constructor(origin: string, detail?: string) {
    super(detail ?? `Origin ${origin} is not address-mapped on this chain.`);
    this.name = "UnmappedOriginError";
  }
}

export class DomainUnavailableError extends Error {
  constructor(name: string, detail?: string) {
    super(detail ?? `${name} is already registered.`);
    this.name = "DomainUnavailableError";
  }
}

export function createDotnsContext(options: CreateDotnsContextOptions): DotnsContext {
  if (!isValidSubstrateAddress(options.origin)) {
    throw new Error("createDotnsContext requires an SS58 origin address, not an EVM H160 address");
  }
  const { contracts } = resolveDotnsEnvironment(options.environment);
  return Object.freeze({
    clientWrapper: options.clientWrapper,
    contracts: Object.freeze({ ...contracts }),
    origin: options.origin,
    signer: options.signer,
    nativeTokenDecimals: options.clientWrapper.nativeTokenDecimals,
    nativeTokenSymbol: options.clientWrapper.nativeTokenSymbol,
    readTimeoutMs: options.readTimeoutMs ?? READ_TIMEOUT_MILLISECONDS,
    opTimeoutMs: options.opTimeoutMs ?? OPERATION_TIMEOUT_MILLISECONDS,
    signal: options.signal,
    onStatus: options.onStatus ?? (() => {}),
  });
}

export function requireSigner(ctx: DotnsContext): PolkadotSigner {
  if (!ctx.signer) throw new MissingSignerError();
  return ctx.signer;
}

export async function read<T>(
  ctx: DotnsContext,
  address: Address,
  abi: Abi,
  functionName: string,
  args: unknown[],
): Promise<T> {
  ctx.onStatus("reading");
  return withTimeout(
    performContractCall<T>(
      ctx.clientWrapper,
      ctx.origin,
      address,
      abi,
      functionName,
      args as any[],
    ),
    ctx.readTimeoutMs,
    functionName,
  );
}

export async function write(
  ctx: DotnsContext,
  address: Address,
  value: bigint,
  abi: Abi,
  functionName: string,
  args: unknown[],
  label: string,
): Promise<Hex> {
  const signer = requireSigner(ctx);
  const encodedData = encodeFunctionData({ abi, functionName, args });
  return runContractOperation(
    (signal) =>
      ctx.clientWrapper.submitTransaction(
        address,
        value,
        encodedData,
        ctx.origin,
        signer,
        (status) => ctx.onStatus(status),
        signal,
      ),
    abi,
    label,
    ctx.opTimeoutMs,
    ctx.signal,
  );
}

/** One call of `writeBatch`; see `ContractBatchCall` for the limits. */
export type BatchWrite = Omit<ContractBatchCall, "contractAddress" | "encodedData"> & {
  address: Address;
  abi: Abi;
  functionName: string;
  args: unknown[];
};

function encodeBatchWrite(call: BatchWrite): ContractBatchCall {
  return {
    contractAddress: call.address,
    encodedData: encodeFunctionData({
      abi: call.abi,
      functionName: call.functionName,
      args: call.args,
    }),
    weightLimit: call.weightLimit,
    storageDepositLimit: call.storageDepositLimit,
  };
}

/** Sends `calls` as one atomic batch: all of them land, or none does. */
export async function writeBatch(
  ctx: DotnsContext,
  calls: BatchWrite[],
  label: string,
): Promise<Hex> {
  const signer = requireSigner(ctx);
  return runContractOperation(
    (signal) =>
      ctx.clientWrapper.submitContractBatch(
        calls.map(encodeBatchWrite),
        ctx.origin,
        signer,
        (status) => ctx.onStatus(status),
        signal,
      ),
    calls.flatMap((call) => call.abi) as Abi,
    label,
    ctx.opTimeoutMs,
    ctx.signal,
  );
}

/**
 * Returns `call` unsigned, for `origin` (an SS58 address, such as a multisig) to submit itself.
 * Fails when the dry run of the call from `origin` fails.
 */
export async function buildUnsignedCall(
  ctx: DotnsContext,
  call: BatchWrite,
  origin: string,
  label: string,
): Promise<UnsignedContractCall> {
  return runContractOperation(
    () => ctx.clientWrapper.buildContractCall(encodeBatchWrite(call), origin),
    call.abi,
    label,
    ctx.opTimeoutMs,
    ctx.signal,
  );
}

export async function ownEvmAddress(ctx: DotnsContext): Promise<Address> {
  try {
    return await ctx.clientWrapper.resolveOwnEvmAddress(ctx.origin);
  } catch (error) {
    throw new UnmappedOriginError(ctx.origin, error instanceof Error ? error.message : undefined);
  }
}
