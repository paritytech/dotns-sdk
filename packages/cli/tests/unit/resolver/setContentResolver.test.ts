import { beforeEach, describe, expect, mock, test } from "bun:test";
import * as realContext from "../../../src/core/context";

// A subname owned by a multisig can only be repointed through its parent, so the parent's owner
// must reach it with setSubnodeResolver; setResolver on the subname itself would revert.

const PASEO_NODE = "0x1111111111111111111111111111111111111111111111111111111111111111";
const CALLER = "0x00000000000000000000000000000000000000ca";
const CONTENT_RESOLVER = "0x00000000000000000000000000000000000000dd";
const REVERSE_RESOLVER = "0x00000000000000000000000000000000000000ee";

const writes: { functionName: string; args: unknown[] }[] = [];
const authorisedNodes = new Set<string>();
let currentResolver = REVERSE_RESOLVER;

function fakeRead(
  _ctx: unknown,
  _address: string,
  _abi: unknown,
  functionName: string,
  args: unknown[] = [],
): unknown {
  if (functionName === "protocolRegistry") return "0x00000000000000000000000000000000000000ff";
  if (functionName === "tldNode") return PASEO_NODE;
  if (functionName === "tld") return ".paseo";
  if (functionName === "resolver") return currentResolver;
  if (functionName === "isAuthorised") return authorisedNodes.has(args[0] as string);
  throw new Error(`unexpected read: ${functionName}`);
}

async function fakeWrite(
  _ctx: unknown,
  _address: string,
  _value: bigint,
  _abi: unknown,
  functionName: string,
  args: unknown[],
): Promise<string> {
  writes.push({ functionName, args });
  return "0xf00d";
}

mock.module("../../../src/core/context", () => ({
  ...realContext,
  read: fakeRead,
  write: fakeWrite,
  ownEvmAddress: async () => CALLER,
}));

// Imported after mock.module, so the modules bind to the fake context.
const { clearTldInfoCache, domainNode } = await import("../../../src/core/naming");
const { setContentResolver } = await import("../../../src/commands/resolver");

const ctx = {
  clientWrapper: {},
  contracts: {
    DOTNS_REGISTRAR_CONTROLLER: "0x00000000000000000000000000000000000000aa",
    DOTNS_REGISTRY: "0x00000000000000000000000000000000000000cc",
    DOTNS_CONTENT_RESOLVER: CONTENT_RESOLVER,
  },
} as unknown as realContext.DotnsContext;

beforeEach(() => {
  writes.length = 0;
  authorisedNodes.clear();
  currentResolver = REVERSE_RESOLVER;
  clearTldInfoCache();
});

describe("setContentResolver", () => {
  test("sets the resolver of a name the signer may manage", async () => {
    const node = await domainNode(ctx, "paritytech");
    authorisedNodes.add(node);

    const result = await setContentResolver(ctx, "paritytech.paseo");

    expect(writes).toEqual([{ functionName: "setResolver", args: [node, CONTENT_RESOLVER] }]);
    expect(result.txHash).toBe("0xf00d");
  });

  test("sets the resolver of a subname another account owns through its parent", async () => {
    const parentNode = await domainNode(ctx, "paritytech");
    authorisedNodes.add(parentNode);

    await setContentResolver(ctx, "app.paritytech");

    expect(writes).toEqual([
      {
        functionName: "setSubnodeResolver",
        args: [
          { parentNode, subLabel: "app", parentLabel: "paritytech", resolver: CONTENT_RESOLVER },
        ],
      },
    ]);
  });

  test("sends nothing when the name already points at the content resolver", async () => {
    currentResolver = CONTENT_RESOLVER;

    const result = await setContentResolver(ctx, "app.paritytech");

    expect(writes).toHaveLength(0);
    expect(result.txHash).toBeNull();
  });

  test("rejects a signer authorised for neither the name nor its parent", async () => {
    await expect(setContentResolver(ctx, "app.paritytech")).rejects.toThrow(/may not change/);
    expect(writes).toHaveLength(0);
  });
});
