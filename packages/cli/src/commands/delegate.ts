import { zeroAddress, type Address } from "viem";
import { type DotnsContext, read, write, ownEvmAddress, buildUnsignedCall } from "../core/context";
import type { UnsignedContractCall } from "../client/polkadotClient";
import { DOTNS_REGISTRAR_ABI, DOTNS_CONTENT_RESOLVER_ABI } from "../utils/constants";
import { computeDomainTokenId, formatDomainName, normaliseName } from "../core/naming";
import { isSs58Address, validateExistingNameLabel } from "../utils/validation";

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

export type RecordDelegateCall = UnsignedContractCall & {
  /** The account that submits the call: the owner whose records the operator may edit. */
  owner: string;
  operator: Address;
  approved: boolean;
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
 * for a multisig or proxy to sign. Fails when `owner` is not an SS58 address, or when the call,
 * dry-run from `owner`, would fail, for example when `owner` cannot pay its deposits.
 */
export async function buildRecordDelegateCall(
  ctx: DotnsContext,
  owner: string,
  operator: Address,
  approved: boolean,
): Promise<RecordDelegateCall> {
  if (!isSs58Address(owner)) {
    throw new Error(
      `The owner must be the SS58 address of the account that submits the call, not ${owner}`,
    );
  }
  const call = await buildUnsignedCall(
    ctx,
    {
      address: ctx.contracts.DOTNS_CONTENT_RESOLVER,
      abi: DOTNS_CONTENT_RESOLVER_ABI,
      functionName: "setApprovalForAll",
      args: [operator, approved],
    },
    owner,
    "Records approval call",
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
