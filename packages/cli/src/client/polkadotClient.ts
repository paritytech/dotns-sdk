import { paseo, polkadotAssetHub, type Paseo } from "@polkadot-api/descriptors";
import {
  Binary,
  Enum,
  type PolkadotClient,
  type PolkadotSigner,
  type TypedApi,
} from "polkadot-api";
import { decodeAddress } from "@polkadot/util-crypto";
import { isAddress, type Address, type Hash, type Hex } from "viem";
import type { ReviveCallResult, SubstrateWeight, TransactionStatus } from "../types/types";
import { ensureError, formatDispatchError } from "../utils/formatting";
import {
  DEFAULT_NATIVE_TOKEN_DECIMALS,
  DEFAULT_NATIVE_TOKEN_SYMBOL,
  DRY_RUN_XCM_VERSION,
} from "../utils/constants";

export type PolkadotApiClient = TypedApi<Paseo>;

/**
 * One contract call in a batch. A call with `weightLimit` is sent with that weight and
 * `storageDepositLimit` (default: the deposit floor), for a call that cannot be dry-run on its
 * own because it depends on an earlier call in the batch; any other call takes the limits of its
 * own dry run.
 */
export type ContractBatchCall = {
  contractAddress: Address;
  encodedData: `0x${string}`;
  weightLimit?: { ref_time: bigint; proof_size: bigint };
  storageDepositLimit?: bigint;
};

/** A contract call built for an account to submit itself, unsigned, such as through a multisig. */
export type UnsignedContractCall = {
  /** SCALE-encoded runtime call. */
  callData: Hex;
  /** Transaction fee of the call on its own, in plancks. */
  estimatedFee: bigint;
};

type RuntimeCall = Parameters<PolkadotApiClient["apis"]["DryRunApi"]["dry_run_call"]>[1];

// Each network's own metadata backs PAPI's runtime checks; Polkadot shares Paseo's call
// shapes for everything the SDK uses, so one compile-time type serves both. `network` is
// the stack descriptor's `network`.
export function getAssetHubTypedApi(rawClient: PolkadotClient, network: string): PolkadotApiClient {
  if (network === "polkadot") {
    return rawClient.getTypedApi(polkadotAssetHub) as unknown as PolkadotApiClient;
  }
  return rawClient.getTypedApi(paseo);
}

export type FinalizedExtrinsic = {
  txHash: Hash;
  events: { type: string; value: { type: string; value: any } }[];
};

/** Native token decimals and symbol of a chain, as reported by its chain spec properties. */
export type NativeTokenInfo = {
  nativeTokenDecimals: number;
  nativeTokenSymbol: string;
};

function firstPropertyValue(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function parseTokenDecimals(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 ? value : undefined;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return undefined;
}

function parseTokenSymbol(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Reads the chain's native token decimals and symbol from its chain spec properties. A
 * missing or unusable property falls back to the default with a warning, since the
 * decimals set the storage deposit floor on every write.
 */
export async function getChainTokenInfo(rawClient: PolkadotClient): Promise<NativeTokenInfo> {
  const properties = (await rawClient.getChainSpecData()).properties ?? {};
  const decimals = parseTokenDecimals(firstPropertyValue(properties.tokenDecimals));
  const symbol = parseTokenSymbol(firstPropertyValue(properties.tokenSymbol));

  if (decimals === undefined) {
    console.warn(
      `Warning: chain reports no usable tokenDecimals, assuming ${DEFAULT_NATIVE_TOKEN_DECIMALS}.`,
    );
  }
  if (symbol === undefined) {
    console.warn(
      `Warning: chain reports no usable tokenSymbol, assuming ${DEFAULT_NATIVE_TOKEN_SYMBOL}.`,
    );
  }

  return {
    nativeTokenDecimals: decimals ?? DEFAULT_NATIVE_TOKEN_DECIMALS,
    nativeTokenSymbol: symbol ?? DEFAULT_NATIVE_TOKEN_SYMBOL,
  };
}

function normalizeFlags(flags: any): bigint {
  return convertToBigInt(flags, 0n);
}

function convertToBigInt(value: unknown, fallback: bigint = 0n): bigint {
  try {
    if (typeof value === "bigint") return value;
    if (typeof value === "number") return BigInt(value);
    if (typeof value === "string") return BigInt(value);
    if (value && typeof (value as any).toString === "function") {
      return BigInt((value as any).toString());
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function normalizeWeight(weight: any): SubstrateWeight {
  const referenceTime = weight?.ref_time ?? weight?.refTime ?? 0;
  const proofSize = weight?.proof_size ?? weight?.proofSize ?? 0;

  return {
    referenceTime: convertToBigInt(referenceTime, 0n),
    proofSize: convertToBigInt(proofSize, 0n),
  } as SubstrateWeight;
}

import { bytesToHex, isHex, toHex } from "viem";

export function convertToHexString(value: unknown): `0x${string}` {
  if (!value) return "0x";

  if (typeof (value as any)?.asHex === "function") return (value as any).asHex();

  if (typeof (value as any)?.toHex === "function") return (value as any).toHex();

  if (typeof value === "string" && isHex(value)) return value;

  if (value instanceof Uint8Array) return bytesToHex(value);

  try {
    return toHex(value as any);
  } catch {
    return "0x";
  }
}

function didExecutionRevert(flags: bigint): boolean {
  return (flags & 1n) === 1n;
}

function extractStorageDepositCharge(rawStorageDeposit: any): bigint {
  if (!rawStorageDeposit) return 0n;

  if (typeof rawStorageDeposit?.isCharge === "boolean") {
    if (rawStorageDeposit.isCharge && rawStorageDeposit.asCharge != null) {
      return convertToBigInt(rawStorageDeposit.asCharge, 0n);
    }
    return 0n;
  }

  if (rawStorageDeposit.charge != null) return convertToBigInt(rawStorageDeposit.charge, 0n);
  if (rawStorageDeposit.Charge != null) return convertToBigInt(rawStorageDeposit.Charge, 0n);
  if (rawStorageDeposit.value != null) return convertToBigInt(rawStorageDeposit.value, 0n);

  return 0n;
}

function unwrapExecutionResult(rawResult: any): {
  ok: any | null;
  err: any | null;
  successFlag: boolean | null;
} {
  if (!rawResult) return { ok: null, err: null, successFlag: null };

  if (typeof rawResult.success === "boolean") {
    return rawResult.success
      ? { ok: rawResult.value ?? null, err: null, successFlag: true }
      : { ok: null, err: rawResult.error ?? rawResult.value ?? null, successFlag: false };
  }

  if (typeof rawResult.isOk === "boolean") {
    return rawResult.isOk
      ? { ok: rawResult.value ?? null, err: null, successFlag: true }
      : { ok: null, err: rawResult.value ?? null, successFlag: false };
  }

  if (rawResult.ok != null) return { ok: rawResult.ok, err: null, successFlag: true };
  if (rawResult.err != null) return { ok: null, err: rawResult.err, successFlag: false };

  return { ok: null, err: rawResult, successFlag: null };
}

// Compares two SS58 addresses by their decoded public key, so a differing network
// prefix does not register as a different account.
export function isSameSubstrateAccount(a: string, b: string): boolean {
  try {
    const decodedA = decodeAddress(a);
    const decodedB = decodeAddress(b);
    return decodedA.length === decodedB.length && decodedA.every((byte, i) => byte === decodedB[i]);
  } catch {
    return a === b;
  }
}

const STORAGE_DEPOSIT_FLOOR_TOKENS = 2n;

// The storage deposit limit caps what a write may charge: the dry-run estimate plus 20%,
// floored at two whole native tokens of the connected chain.
export function computeStorageDepositLimit(
  estimatedStorageDeposit: bigint,
  nativeTokenDecimals: number,
): bigint {
  const floor = STORAGE_DEPOSIT_FLOOR_TOKENS * 10n ** BigInt(nativeTokenDecimals);
  const buffered = (estimatedStorageDeposit * 120n) / 100n;
  return buffered > floor ? buffered : floor;
}

export class ReviveClientWrapper {
  public client: PolkadotApiClient;
  public readonly nativeTokenDecimals: number;
  public readonly nativeTokenSymbol: string;
  private mappedAccounts: Set<string> = new Set();

  private static readonly DRY_RUN_STORAGE_LIMIT: bigint = 18446744073709551615n;

  private static readonly DRY_RUN_WEIGHT_LIMIT = {
    ref_time: 18446744073709551615n,
    proof_size: 18446744073709551615n,
  };

  constructor(client: PolkadotApiClient, tokenInfo: Partial<NativeTokenInfo> = {}) {
    const {
      nativeTokenDecimals = DEFAULT_NATIVE_TOKEN_DECIMALS,
      nativeTokenSymbol = DEFAULT_NATIVE_TOKEN_SYMBOL,
    } = tokenInfo;
    if (!Number.isInteger(nativeTokenDecimals) || nativeTokenDecimals < 0) {
      throw new Error(`Invalid native token decimals: ${nativeTokenDecimals}`);
    }
    if (nativeTokenSymbol.length === 0) {
      throw new Error("Native token symbol must not be empty");
    }
    this.client = client;
    this.nativeTokenDecimals = nativeTokenDecimals;
    this.nativeTokenSymbol = nativeTokenSymbol;
  }

  async getEvmAddress(substrateAddress: string): Promise<Address> {
    if (isAddress(substrateAddress)) return substrateAddress as Address;
    const address = await this.client.apis.ReviveApi.address(substrateAddress);
    return address.asHex() as Address;
  }

  async getSubstrateAddress(evmAddress: Address): Promise<string> {
    return await this.client.apis.ReviveApi.account_id(Binary.fromHex(evmAddress));
  }

  // Resolves the caller's own EVM address and confirms it round-trips back to the
  // same account. An account that is not address-mapped resolves to a colliding or
  // fallback H160 owned by someone else; querying it would silently return another
  // account's data, so fail loudly instead.
  async resolveOwnEvmAddress(substrateAddress: string): Promise<Address> {
    const evmAddress = await this.getEvmAddress(substrateAddress);
    if (isAddress(substrateAddress)) return evmAddress;

    const roundTrip = await this.getSubstrateAddress(evmAddress);
    if (!isSameSubstrateAccount(roundTrip, substrateAddress)) {
      throw new Error(
        `Account ${substrateAddress} is not address-mapped on this chain: its EVM address ` +
          `${evmAddress} belongs to ${roundTrip}. Run \`dotns account map\` for this account ` +
          `before reading its on-chain data.`,
      );
    }
    return evmAddress;
  }

  async performDryRunCall(
    originSubstrateAddress: string,
    contractAddress: Address,
    valueInNativeUnits: bigint,
    encodedData: `0x${string}`,
  ): Promise<ReviveCallResult> {
    if (isAddress(originSubstrateAddress)) {
      throw new Error(
        "performDryRunCall requires SS58 Substrate address for origin, not EVM H160 address",
      );
    }

    const executionResults = await this.client.apis.ReviveApi.call(
      originSubstrateAddress,
      Binary.fromHex(contractAddress),
      valueInNativeUnits,
      ReviveClientWrapper.DRY_RUN_WEIGHT_LIMIT,
      ReviveClientWrapper.DRY_RUN_STORAGE_LIMIT,
      Binary.fromHex(encodedData),
    );

    const { ok, err, successFlag } = unwrapExecutionResult((executionResults as any).result);

    const flags = normalizeFlags(ok?.flags);
    const returnData = convertToHexString(ok?.data);
    const didRevert = ok ? didExecutionRevert(flags) : true;

    const gasConsumed = normalizeWeight((executionResults as any).weight_consumed);
    const gasRequired = normalizeWeight(
      (executionResults as any).weight_required ?? (executionResults as any).weight_consumed,
    );

    const storageDepositValue = extractStorageDepositCharge(
      (executionResults as any).storage_deposit,
    );

    const isOk = !!ok && !didRevert;
    const isErr =
      !ok || didRevert || !!err || (typeof successFlag === "boolean" ? !successFlag : false);

    return {
      gasConsumed,
      gasRequired,
      storageDeposit: { value: storageDepositValue },
      result: {
        isOk,
        isErr,
        value: {
          data: ok ? returnData : "0x",
          flags: ok ? flags : 1n,
        },
      },
    };
  }

  async estimateGasForCall(
    originSubstrateAddress: string,
    contractAddress: Address,
    valueInNativeUnits: bigint,
    encodedData: `0x${string}`,
  ) {
    const result = await this.performDryRunCall(
      originSubstrateAddress,
      contractAddress,
      valueInNativeUnits,
      encodedData,
    );

    if (!result.result.isOk) {
      return {
        success: false,
        gasConsumed: result.gasConsumed,
        storageDeposit: result.storageDeposit.value,
        gasRequired: result.gasRequired,
        revertData: result.result.value.data,
        revertFlags: result.result.value.flags,
      };
    }

    return {
      success: true,
      gasConsumed: result.gasConsumed,
      storageDeposit: result.storageDeposit.value,
      gasRequired: result.gasRequired,
    };
  }

  async checkIfAccountMapped(address: string): Promise<boolean> {
    try {
      return await this.readAccountMapping(address);
    } catch {
      return false;
    }
  }

  // A failed read is not an answer: treating it as "unmapped" would sign a map_account
  // the chain then rejects. Retried once, since a slow node can drop a single read.
  async readAccountMapping(address: string): Promise<boolean> {
    const read = async () => {
      const evmAddress = isAddress(address) ? address : await this.getEvmAddress(address);
      const mapped = await this.client.query.Revive.OriginalAccount.getValue(
        Binary.fromHex(evmAddress),
      );
      return mapped !== null && mapped !== undefined;
    };
    try {
      return await read();
    } catch {
      return await read();
    }
  }

  async ensureAccountMapped(
    substrateAddress: string,
    signer: PolkadotSigner,
    signal?: AbortSignal,
  ): Promise<boolean | undefined> {
    if (isAddress(substrateAddress)) {
      throw new Error("ensureAccountMapped requires SS58 Substrate address, not EVM H160 address");
    }

    if (this.mappedAccounts.has(substrateAddress)) return true;

    const isMapped = await this.readAccountMapping(substrateAddress);
    if (isMapped) {
      this.mappedAccounts.add(substrateAddress);
      return isMapped;
    }

    const mappingExtrinsic = this.client.tx.Revive.map_account();

    try {
      await this.signAndSubmitExtrinsic(
        mappingExtrinsic,
        signer,
        () => {},
        substrateAddress,
        signal,
      );
      this.mappedAccounts.add(substrateAddress);
    } catch (error: any) {
      const errorMessage = error instanceof Error ? error.message : JSON.stringify(error);
      if (errorMessage.includes("AccountAlreadyMapped")) {
        this.mappedAccounts.add(substrateAddress);
        return true;
      }
      // A rejected submission (e.g. a stale nonce from a racing map) may still have left
      // the account mapped, so confirm against chain before surfacing the error.
      if (await this.readAccountMapping(substrateAddress)) {
        this.mappedAccounts.add(substrateAddress);
        return true;
      }
      throw error;
    }
  }

  private async fetchNextNonce(substrateAddress: string): Promise<number> {
    const accountInfo: any = await this.client.query.System.Account.getValue(substrateAddress);
    return Number(accountInfo.nonce);
  }

  private async signAndSubmitExtrinsic(
    extrinsic: any,
    signer: PolkadotSigner,
    statusCallback: (status: TransactionStatus) => void,
    signerSubstrateAddress: string,
    signal?: AbortSignal,
  ): Promise<Hash> {
    const finalized = await this.submitExtrinsic(
      extrinsic,
      signer,
      statusCallback,
      signerSubstrateAddress,
      signal,
    );
    return finalized.txHash;
  }

  async submitExtrinsic(
    extrinsic: any,
    signer: PolkadotSigner,
    statusCallback: (status: TransactionStatus) => void,
    signerSubstrateAddress: string,
    signal?: AbortSignal,
  ): Promise<FinalizedExtrinsic> {
    const nonce = await this.fetchNextNonce(signerSubstrateAddress);

    return new Promise<FinalizedExtrinsic>((resolve, reject) => {
      let subscription: { unsubscribe: () => void } | undefined;
      let settled = false;

      const settle = (action: () => void): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        subscription?.unsubscribe();
        action();
      };

      const onAbort = (): void => {
        statusCallback("failed");
        settle(() => reject(new Error("Transaction aborted")));
      };

      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort);

      try {
        subscription = extrinsic.signSubmitAndWatch(signer, { nonce }).subscribe({
          next: (event: any) => {
            const transactionHash = event.txHash?.toString();

            switch (event.type) {
              case "signed":
                statusCallback("signing");
                break;
              case "broadcasted":
                statusCallback("broadcasting");
                break;
              case "txBestBlocksState":
                statusCallback("included");
                break;
              case "finalized":
                if (event.dispatchError) {
                  statusCallback("failed");
                  settle(() =>
                    reject(
                      new Error(`Transaction failed: ${formatDispatchError(event.dispatchError)}`),
                    ),
                  );
                  return;
                }
                statusCallback("finalized");
                settle(() =>
                  resolve({ txHash: transactionHash as Hash, events: event.events ?? [] }),
                );
                return;
              case "invalid":
              case "dropped":
                statusCallback("failed");
                settle(() => reject(new Error(`Transaction ${event.type}`)));
                return;
              default:
                break;
            }
          },
          error: (error: any) => {
            statusCallback("failed");
            settle(() => reject(ensureError(error)));
          },
        });
      } catch (error) {
        statusCallback("failed");
        settle(() => reject(error));
      }
    });
  }

  /**
   * Signs and submits `calls` as one `Utility.batch_all`, so they land or fail together. The
   * whole batch is dry-run as the signer first, and the batch is not signed when that dry run fails.
   */
  async submitContractBatch(
    calls: ContractBatchCall[],
    signerSubstrateAddress: string,
    signer: PolkadotSigner,
    statusCallback: (status: TransactionStatus) => void,
    signal?: AbortSignal,
  ): Promise<Hash> {
    if (signal?.aborted) throw new Error("Transaction aborted");
    await this.ensureAccountMapped(signerSubstrateAddress, signer, signal);

    const reviveCalls = await this.buildReviveCalls(calls, signerSubstrateAddress, signal);
    const batch = this.client.tx.Utility.batch_all({
      calls: reviveCalls.map((call) => call.decodedCall),
    });
    await this.requireDryRunSuccess(batch.decodedCall, signerSubstrateAddress, "Batch");

    if (signal?.aborted) throw new Error("Transaction aborted");
    return await this.signAndSubmitExtrinsic(
      batch,
      signer,
      statusCallback,
      signerSubstrateAddress,
      signal,
    );
  }

  /**
   * Returns `call` as the unsigned `Revive.call` that `originSubstrateAddress` submits itself,
   * for a multisig or proxy to sign. Fails when the origin is not mapped for contract calls, or
   * when the dry run of the call from that origin fails.
   */
  async buildContractCall(
    call: ContractBatchCall,
    originSubstrateAddress: string,
  ): Promise<UnsignedContractCall> {
    if (!(await this.readAccountMapping(originSubstrateAddress))) {
      throw new Error(
        `${originSubstrateAddress} is not mapped for contract calls on this chain. Fund it and ` +
          "submit Revive.map_account from it, then build the call again.",
      );
    }
    const [reviveCall] = await this.buildReviveCalls([call], originSubstrateAddress);
    await this.requireDryRunSuccess(reviveCall!.decodedCall, originSubstrateAddress, "Call");
    const [callData, estimatedFee] = await Promise.all([
      reviveCall!.getEncodedData(),
      reviveCall!.getEstimatedFees(originSubstrateAddress),
    ]);
    return { callData: callData.asHex() as Hex, estimatedFee };
  }

  // A call with no `weightLimit` is dry-run on its own from `origin` to size its limits.
  private async buildReviveCalls(
    calls: ContractBatchCall[],
    originSubstrateAddress: string,
    signal?: AbortSignal,
  ) {
    const reviveCalls = [];
    for (const call of calls) {
      if (signal?.aborted) throw new Error("Transaction aborted");
      let weightLimit = call.weightLimit;
      let storageDepositLimit =
        call.storageDepositLimit ?? computeStorageDepositLimit(0n, this.nativeTokenDecimals);
      if (!weightLimit) {
        const estimate = await this.estimateGasForCall(
          originSubstrateAddress,
          call.contractAddress,
          0n,
          call.encodedData,
        );
        if (!estimate.success) {
          throw new Error(`Contract execution would revert: ${estimate.revertData ?? "0x"}`);
        }
        weightLimit = {
          ref_time: estimate.gasRequired.referenceTime,
          proof_size: estimate.gasRequired.proofSize,
        };
        storageDepositLimit = computeStorageDepositLimit(
          estimate.storageDeposit,
          this.nativeTokenDecimals,
        );
      }
      reviveCalls.push(
        this.client.tx.Revive.call({
          dest: Binary.fromHex(call.contractAddress),
          value: 0n,
          weight_limit: weightLimit,
          storage_deposit_limit: storageDepositLimit,
          data: Binary.fromHex(call.encodedData),
        }),
      );
    }
    return reviveCalls;
  }

  private async requireDryRunSuccess(
    call: RuntimeCall,
    originSubstrateAddress: string,
    callKind: "Batch" | "Call",
  ): Promise<void> {
    const dryRun = await this.client.apis.DryRunApi.dry_run_call(
      Enum("system", Enum("Signed", originSubstrateAddress)),
      call,
      DRY_RUN_XCM_VERSION,
    );
    if (!dryRun.success) {
      throw new Error(`${callKind} dry run failed: ${formatDispatchError(dryRun.value)}`);
    }
    const execution = dryRun.value.execution_result;
    if (!execution.success) {
      throw new Error(
        `${callKind} would fail: ${formatDispatchError(execution.value?.error ?? execution.value)}`,
      );
    }
  }

  async submitTransaction(
    contractAddress: Address,
    valueInNativeUnits: bigint,
    encodedData: `0x${string}`,
    signerSubstrateAddress: string,
    signer: PolkadotSigner,
    statusCallback: (status: TransactionStatus) => void,
    signal?: AbortSignal,
  ): Promise<Hash> {
    if (signal?.aborted) throw new Error("Transaction aborted");
    await this.ensureAccountMapped(signerSubstrateAddress, signer, signal);

    if (signal?.aborted) throw new Error("Transaction aborted");
    const gasEstimate = await this.estimateGasForCall(
      signerSubstrateAddress,
      contractAddress,
      valueInNativeUnits,
      encodedData,
    );

    if (!gasEstimate.success) {
      throw new Error(`Contract execution would revert: ${gasEstimate.revertData ?? "0x"}`);
    }

    const weightLimit = {
      proof_size: gasEstimate.gasRequired.proofSize,
      ref_time: gasEstimate.gasRequired.referenceTime,
    };

    const storageDepositLimit = computeStorageDepositLimit(
      gasEstimate.storageDeposit,
      this.nativeTokenDecimals,
    );

    const callExtrinsic = this.client.tx.Revive.call({
      dest: Binary.fromHex(contractAddress),
      value: valueInNativeUnits,
      weight_limit: weightLimit,
      storage_deposit_limit: storageDepositLimit,
      data: Binary.fromHex(encodedData),
    });

    return await this.signAndSubmitExtrinsic(
      callExtrinsic,
      signer,
      statusCallback,
      signerSubstrateAddress,
      signal,
    );
  }
}
