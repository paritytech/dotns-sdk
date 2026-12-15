import { beforeEach, describe, expect, mock, test } from "bun:test";
import * as realContext from "../../../src/core/context";

// The registry's SubnodeRecord carries a `persist` flag, and a new subname must point at the
// content resolver for its records to resolve. These tests pin the calls the batch receives, so
// ABI drift of these shapes fails here.

const PASEO_NODE = "0x1111111111111111111111111111111111111111111111111111111111111111";

type BatchCall = { address: string; functionName: string; args: unknown[] };

const batches: BatchCall[][] = [];

function fakeRead(_ctx: unknown, _address: string, _abi: unknown, functionName: string): unknown {
  if (functionName === "protocolRegistry") return "0x00000000000000000000000000000000000000ff";
  if (functionName === "tldNode") return PASEO_NODE;
  if (functionName === "tld") return ".paseo";
  throw new Error(`unexpected read: ${functionName}`);
}

async function fakeWriteBatch(_ctx: unknown, calls: BatchCall[]): Promise<string> {
  batches.push(calls);
  return "0xf00d";
}

mock.module("../../../src/core/context", () => ({
  ...realContext,
  read: fakeRead,
  writeBatch: fakeWriteBatch,
}));

const { clearTldInfoCache } = await import("../../../src/core/naming");
const { registerSubnode } = await import("../../../src/commands/register");

const ctx = {
  clientWrapper: {},
  contracts: {
    DOTNS_REGISTRAR_CONTROLLER: "0x00000000000000000000000000000000000000aa",
    DOTNS_REGISTRY: "0x00000000000000000000000000000000000000cc",
    DOTNS_CONTENT_RESOLVER: "0x00000000000000000000000000000000000000dd",
  },
} as unknown as realContext.DotnsContext;

const OWNER = "0x00000000000000000000000000000000000000ee" as `0x${string}`;

type EncodedSubnodeRecord = { persist: boolean; subLabel: string; parentNode: string };
type EncodedSubnodeResolverRecord = { resolver: string; subLabel: string; parentNode: string };

beforeEach(() => {
  batches.length = 0;
  clearTldInfoCache();
});

describe("registerSubnode creates the subname and points it at the content resolver", () => {
  test("persists into the owner's store by default", async () => {
    await registerSubnode(ctx, "blog", "alice", OWNER);

    expect(batches).toHaveLength(1);
    const [create, point] = batches[0]!;
    expect(create!.functionName).toBe("setSubnodeOwner");
    const record = create!.args[0] as EncodedSubnodeRecord;
    expect(record.persist).toBe(true);
    expect(record.subLabel).toBe("blog");

    expect(point!.address).toBe(ctx.contracts.DOTNS_REGISTRY);
    expect(point!.functionName).toBe("setSubnodeResolver");
    const resolverRecord = point!.args[0] as EncodedSubnodeResolverRecord;
    expect(resolverRecord.resolver).toBe(ctx.contracts.DOTNS_CONTENT_RESOLVER);
    expect(resolverRecord.subLabel).toBe("blog");
    expect(resolverRecord.parentNode).toBe(record.parentNode);
  });

  test("skips store indexing when persist is disabled", async () => {
    await registerSubnode(ctx, "blog", "alice", OWNER, { persist: false });

    const record = batches[0]![0]!.args[0] as EncodedSubnodeRecord;
    expect(record.persist).toBe(false);
  });
});

describe("registerSubnode bounds the parent path", () => {
  test("rejects a parent path over the bound, before writing", async () => {
    const parent = Array.from({ length: 5 }, () => "a".repeat(63)).join(".");
    await expect(registerSubnode(ctx, "blog", parent, OWNER)).rejects.toThrow(/bytes long/);
    expect(batches).toHaveLength(0);
  });
});
