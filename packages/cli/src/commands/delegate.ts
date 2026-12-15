import { encodeFunctionData, zeroAddress, type Address, type Hex } from "viem";
import { type DotnsContext, read, write, ownEvmAddress } from "../core/context";
import { DOTNS_REGISTRAR_ABI, DOTNS_CONTENT_RESOLVER_ABI } from "../utils/constants";
import { computeDomainTokenId, formatDomainName, normaliseName } from "../core/naming";
import { validateExistingNameLabel } from "../utils/validation";

export type DelegateResult = {
  name: string;
  delegate: Address;
  txHash: string;
};

export type RecordDelegateResult = {
  operator: Address;
  approved: boolean;
  txHash: string;
};

export type RecordDelegateCall = {
  /** The account that submits the call: the owner whose records the operator may edit. */
  owner: string;
  operator: Address;
  approved: boolean;
  /** The SCALE-encoded call to submit from `owner`, for example as a multisig proposal. */
  callData: Hex;
  estimatedFee: bigint;
};

async function approveDelegate(
  ctx: DotnsContext,
  name: string,
  delegate: Address,
  action: string,
): Promise<DelegateResult> {
  const label = await normaliseName(ctx, name);
  validateExistingNameLabel(label);
  const tokenId = await computeDomainTokenId(ctx, label);
  const txHash = await write(
    ctx,
    ctx.contracts.DOTNS_REGISTRAR,
    0n,
    DOTNS_REGISTRAR_ABI,
    "approve",
    [delegate, tokenId],
    action,
  );
  return { name: await formatDomainName(ctx, label), delegate, txHash };
}

export async function setNameDelegate(
  ctx: DotnsContext,
  name: string,
  delegate: Address,
): Promise<DelegateResult> {
  return approveDelegate(ctx, name, delegate, "Delegating");
}

export async function revokeNameDelegate(ctx: DotnsContext, name: string): Promise<DelegateResult> {
  return approveDelegate(ctx, name, zeroAddress as Address, "Revoking delegate on");
}

export async function getNameDelegate(ctx: DotnsContext, name: string): Promise<Address | null> {
  const label = await normaliseName(ctx, name);
  validateExistingNameLabel(label);
  const tokenId = await computeDomainTokenId(ctx, label);
  const delegate = await read<Address>(
    ctx,
    ctx.contracts.DOTNS_REGISTRAR,
    DOTNS_REGISTRAR_ABI,
    "getApproved",
    [tokenId],
  );
  return !delegate || delegate === zeroAddress ? null : delegate;
}

export async function setRecordDelegate(
  ctx: DotnsContext,
  operator: Address,
  approved: boolean,
): Promise<RecordDelegateResult> {
  const action = approved ? "Delegating record control to" : "Revoking record control from";
  const txHash = await write(
    ctx,
    ctx.contracts.DOTNS_CONTENT_RESOLVER,
    0n,
    DOTNS_CONTENT_RESOLVER_ABI,
    "setApprovalForAll",
    [operator, approved],
    action,
  );
  return { operator, approved, txHash };
}

/**
 * Returns, unsigned, the call that `owner` submits to approve or revoke `operator` on its records,
 * for a multisig or proxy to sign. `owner` is an SS58 address. Fails when that call, dry-run from
 * `owner`, would fail, for example when `owner` cannot pay its deposits.
 */
export async function buildRecordDelegateCall(
  ctx: DotnsContext,
  owner: string,
  operator: Address,
  approved: boolean,
): Promise<RecordDelegateCall> {
  const call = await ctx.clientWrapper.buildContractCall(
    {
      contractAddress: ctx.contracts.DOTNS_CONTENT_RESOLVER,
      encodedData: encodeFunctionData({
        abi: DOTNS_CONTENT_RESOLVER_ABI,
        functionName: "setApprovalForAll",
        args: [operator, approved],
      }),
    },
    owner,
  );
  return { owner, operator, approved, ...call };
}

/** Whether `operator` may edit the records of `owner`'s names; `owner` defaults to the caller. */
export async function getRecordDelegate(
  ctx: DotnsContext,
  operator: Address,
  owner?: Address,
): Promise<boolean> {
  const recordsOwner = owner ?? (await ownEvmAddress(ctx));
  return read<boolean>(
    ctx,
    ctx.contracts.DOTNS_CONTENT_RESOLVER,
    DOTNS_CONTENT_RESOLVER_ABI,
    "isApprovedForAll",
    [recordsOwner, operator],
  );
}
