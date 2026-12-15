import { isAddressEqual, zeroAddress, type Address, type Hex } from "viem";
import { type DotnsContext, read, write } from "../core/context";
import { DOTNS_REGISTRY_ABI } from "../utils/constants";
import { domainNode, formatDomainName, normaliseName } from "../core/naming";
import { getResolverNodeInfo } from "./resolverAuth";

export type ResolverViewResult = {
  domain: string;
  /** The resolver the registry points the name at, or null when it points nowhere. */
  resolver: Address | null;
  isContentResolver: boolean;
};

export type ResolverSetResult = {
  domain: string;
  resolver: Address;
  /** Null when the name already pointed at the content resolver and nothing was sent. */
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

export async function getResolver(ctx: DotnsContext, name: string): Promise<ResolverViewResult> {
  const label = await normaliseName(ctx, name);
  const resolver = await readResolver(ctx, await domainNode(ctx, label));
  return {
    domain: await formatDomainName(ctx, label),
    resolver,
    isContentResolver:
      resolver !== null && isAddressEqual(resolver, ctx.contracts.DOTNS_CONTENT_RESOLVER),
  };
}

/**
 * Points `name` at the content resolver, which stores the records `content set` and `text set`
 * write. Works for a name the signer may manage, and for a subname under such a name even when
 * another account owns the subname. Sends nothing when the name already points there; fails when
 * the name is not registered or the signer may manage neither it nor its parent.
 */
export async function setContentResolver(
  ctx: DotnsContext,
  name: string,
): Promise<ResolverSetResult> {
  const label = await normaliseName(ctx, name);
  const domain = await formatDomainName(ctx, label);
  const node = await domainNode(ctx, label);
  const { exists, caller } = await getResolverNodeInfo(ctx, node);
  if (!exists) {
    throw new Error(`Domain ${domain} is not registered`);
  }
  const target = ctx.contracts.DOTNS_CONTENT_RESOLVER;
  const current = await readResolver(ctx, node);
  if (current !== null && isAddressEqual(current, target)) {
    return { domain, resolver: target, txHash: null };
  }

  const isAuthorised = (forNode: Hex) =>
    read<boolean>(ctx, ctx.contracts.DOTNS_REGISTRY, DOTNS_REGISTRY_ABI, "isAuthorised", [
      forNode,
      caller,
    ]);
  if (await isAuthorised(node)) {
    const txHash = await write(
      ctx,
      ctx.contracts.DOTNS_REGISTRY,
      0n,
      DOTNS_REGISTRY_ABI,
      "setResolver",
      [node, target],
      "Setting resolver",
    );
    return { domain, resolver: target, txHash };
  }

  const separator = label.indexOf(".");
  if (separator > 0) {
    const subLabel = label.slice(0, separator);
    const parentLabel = label.slice(separator + 1);
    const parentNode = await domainNode(ctx, parentLabel);
    if (await isAuthorised(parentNode)) {
      const txHash = await write(
        ctx,
        ctx.contracts.DOTNS_REGISTRY,
        0n,
        DOTNS_REGISTRY_ABI,
        "setSubnodeResolver",
        [{ parentNode, subLabel, parentLabel, resolver: target }],
        "Setting resolver",
      );
      return { domain, resolver: target, txHash };
    }
  }

  throw new Error(
    `${caller} may not change the resolver of ${domain}: only its owner, a delegate set with ` +
      "`dotns delegate set`, or for a subname the owner of its parent can.",
  );
}
