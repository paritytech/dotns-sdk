import { isAddressEqual, zeroAddress, type Address, type Hex } from "viem";
import { type DotnsContext, read, write, ownEvmAddress } from "../core/context";
import { DOTNS_REGISTRY_ABI } from "../utils/constants";
import { domainNode, formatDomainName, normaliseName } from "../core/naming";

export type ResolverViewResult = {
  domain: string;
  /** The resolver the registry points the name at, or null when the registry has no resolver for it. */
  resolver: Address | null;
  isContentResolver: boolean;
};

export type ResolverSetResult = {
  domain: string;
  resolver: Address;
  /** Null when the name already pointed at the content resolver and the command did not send a transaction. */
  txHash: Hex | null;
};

async function readResolver(ctx: DotnsContext, node: Hex): Promise<Address | null> {
  const resolver = await read<Address>(
    ctx,
    ctx.contracts.DOTNS_REGISTRY,
    DOTNS_REGISTRY_ABI,
    "resolver",
    [node],
  );
  return resolver && !isAddressEqual(resolver, zeroAddress) ? resolver : null;
}

async function requireRegistered(ctx: DotnsContext, node: Hex, domain: string): Promise<void> {
  const [exists, owner] = await Promise.all([
    read<boolean>(ctx, ctx.contracts.DOTNS_REGISTRY, DOTNS_REGISTRY_ABI, "recordExists", [node]),
    read<Address>(ctx, ctx.contracts.DOTNS_REGISTRY, DOTNS_REGISTRY_ABI, "owner", [node]),
  ]);
  if (!exists || isAddressEqual(owner, zeroAddress)) {
    throw new Error(`Domain ${domain} is not registered`);
  }
}

/** Returns the resolver `name` points at. Fails when the name is not registered. */
export async function getResolver(ctx: DotnsContext, name: string): Promise<ResolverViewResult> {
  const label = await normaliseName(ctx, name);
  const domain = await formatDomainName(ctx, label);
  const node = await domainNode(ctx, label);
  await requireRegistered(ctx, node, domain);
  const resolver = await readResolver(ctx, node);
  return {
    domain,
    resolver,
    isContentResolver:
      resolver !== null && isAddressEqual(resolver, ctx.contracts.DOTNS_CONTENT_RESOLVER),
  };
}

/**
 * Points `name` at the content resolver, which stores the records `content set` and `text set`
 * write. Works for a name the signer may manage, and for a subname under such a name even when
 * another account owns the subname. Does not send a transaction when the name already points
 * there. Fails when the name is not registered or the signer may manage neither it nor its parent.
 */
export async function setContentResolver(
  ctx: DotnsContext,
  name: string,
): Promise<ResolverSetResult> {
  const label = await normaliseName(ctx, name);
  const domain = await formatDomainName(ctx, label);
  const node = await domainNode(ctx, label);
  await requireRegistered(ctx, node, domain);
  const target = ctx.contracts.DOTNS_CONTENT_RESOLVER;
  const currentResolver = await readResolver(ctx, node);
  if (currentResolver !== null && isAddressEqual(currentResolver, target)) {
    return { domain, resolver: target, txHash: null };
  }

  const caller = await ownEvmAddress(ctx);
  const isAuthorised = (forNode: Hex) =>
    read<boolean>(ctx, ctx.contracts.DOTNS_REGISTRY, DOTNS_REGISTRY_ABI, "isAuthorised", [
      forNode,
      caller,
    ]);
  let functionName = "setResolver";
  let args: unknown[] = [node, target];
  if (!(await isAuthorised(node))) {
    const separatorIndex = label.indexOf(".");
    const parentLabel = label.slice(separatorIndex + 1);
    const parentNode = separatorIndex > 0 ? await domainNode(ctx, parentLabel) : null;
    if (parentNode === null || !(await isAuthorised(parentNode))) {
      throw new Error(
        `${caller} may not change the resolver of ${domain}: only its owner, a delegate set with ` +
          "`dotns delegate set`, or for a subname the owner of its parent can.",
      );
    }
    functionName = "setSubnodeResolver";
    args = [
      { parentNode, subLabel: label.slice(0, separatorIndex), parentLabel, resolver: target },
    ];
  }

  const txHash = await write(
    ctx,
    ctx.contracts.DOTNS_REGISTRY,
    0n,
    DOTNS_REGISTRY_ABI,
    functionName,
    args,
    "Setting resolver",
  );
  return { domain, resolver: target, txHash };
}
