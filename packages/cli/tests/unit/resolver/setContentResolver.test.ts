import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { concatHex, keccak256, toBytes, zeroAddress } from "viem";
import * as realContext from "../../../src/core/context";

// The parent's owner repoints a subname another account owns with setSubnodeResolver; its
// setResolver on that subname reverts, since only the subname's owner is authorised for it.

const PASEO_NODE = "0x1111111111111111111111111111111111111111111111111111111111111111";
const PARITYTECH_NODE = keccak256(concatHex([PASEO_NODE, keccak256(toBytes("paritytech"))]));
const APP_NODE = keccak256(concatHex([PARITYTECH_NODE, keccak256(toBytes("app"))]));
const CALLER = "0x00000000000000000000000000000000000000ca";
const OWNER = "0x00000000000000000000000000000000000000ab";
const CONTENT_RESOLVER = "0x00000000000000000000000000000000000000dd";
const REVERSE_RESOLVER = "0x00000000000000000000000000000000000000ee";

const writes: { functionName: string; args: unknown[] }[] = [];
const authorisedNodes = new Set<string>();
let currentResolver: string = REVERSE_RESOLVER;
let isRegistered = true;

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
  if (functionName === "recordExists") return isRegistered;
  if (functionName === "owner") return isRegistered ? OWNER : zeroAddress;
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

// Test files share one module registry, so afterAll restores the context for later files.
const contextBefore = { ...realContext };
afterAll(() => {
  mock.module("../../../src/core/context", () => contextBefore);
});

mock.module("../../../src/core/context", () => ({
  ...contextBefore,
  read: fakeRead,
  write: fakeWrite,
  ownEvmAddress: async () => CALLER,
}));

// Imported after mock.module, so the modules bind to the fake context.
const { clearTldInfoCache } = await import("../../../src/core/naming");
const { getResolver, setContentResolver } = await import("../../../src/commands/resolver");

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
  isRegistered = true;
  clearTldInfoCache();
});

describe("getResolver", () => {
  test("reports a name that points at the content resolver", async () => {
    currentResolver = CONTENT_RESOLVER;

    expect(await getResolver(ctx, "app.paritytech")).toEqual({
      domain: "app.paritytech.paseo",
      resolver: CONTENT_RESOLVER,
      isContentResolver: true,
    });
  });

  test("reports a name that points at another resolver", async () => {
    expect(await getResolver(ctx, "app.paritytech")).toEqual({
      domain: "app.paritytech.paseo",
      resolver: REVERSE_RESOLVER,
      isContentResolver: false,
    });
  });

  test("reports a name without a resolver", async () => {
    currentResolver = zeroAddress;

    expect(await getResolver(ctx, "app.paritytech")).toEqual({
      domain: "app.paritytech.paseo",
      resolver: null,
      isContentResolver: false,
    });
  });

  test("rejects a name that is not registered", async () => {
    isRegistered = false;

    await expect(getResolver(ctx, "app.paritytech")).rejects.toThrow(
      "Domain app.paritytech.paseo is not registered",
    );
  });
});

describe("setContentResolver", () => {
  test("sets the resolver of a name the signer may manage", async () => {
    authorisedNodes.add(PARITYTECH_NODE);

    const result = await setContentResolver(ctx, "paritytech.paseo");

    expect(writes).toEqual([
      { functionName: "setResolver", args: [PARITYTECH_NODE, CONTENT_RESOLVER] },
    ]);
    expect(result).toEqual({
      domain: "paritytech.paseo",
      resolver: CONTENT_RESOLVER,
      txHash: "0xf00d",
    });
  });

  test("sets the resolver of a subname another account owns through its parent", async () => {
    authorisedNodes.add(PARITYTECH_NODE);

    await setContentResolver(ctx, "app.paritytech");

    expect(writes).toEqual([
      {
        functionName: "setSubnodeResolver",
        args: [
          {
            parentNode: PARITYTECH_NODE,
            subLabel: "app",
            parentLabel: "paritytech",
            resolver: CONTENT_RESOLVER,
          },
        ],
      },
    ]);
  });

  test("uses setResolver when the signer may manage the subname itself", async () => {
    authorisedNodes.add(APP_NODE);
    authorisedNodes.add(PARITYTECH_NODE);

    await setContentResolver(ctx, "app.paritytech");

    expect(writes).toEqual([{ functionName: "setResolver", args: [APP_NODE, CONTENT_RESOLVER] }]);
  });

  test("does not send a transaction when the name already points at the content resolver", async () => {
    currentResolver = CONTENT_RESOLVER;

    const result = await setContentResolver(ctx, "app.paritytech");

    expect(writes).toHaveLength(0);
    expect(result.txHash).toBeNull();
  });

  test("rejects a name that is not registered", async () => {
    isRegistered = false;
    authorisedNodes.add(PARITYTECH_NODE);

    await expect(setContentResolver(ctx, "app.paritytech")).rejects.toThrow(
      "Domain app.paritytech.paseo is not registered",
    );
    expect(writes).toHaveLength(0);
  });

  test("rejects a signer authorised for neither the name nor its parent", async () => {
    await expect(setContentResolver(ctx, "app.paritytech")).rejects.toThrow(/may not change/);
    expect(writes).toHaveLength(0);
  });
});
