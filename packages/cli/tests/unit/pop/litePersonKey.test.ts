import { describe, expect, test } from "bun:test";
import { toHex } from "polkadot-api/utils";
import { verify_signature } from "verifiablejs/nodejs";
import {
  deriveLitePersonEntropy,
  deriveLitePersonKey,
  parseMnemonicEntropy,
  registrationMessage,
  signRegistrationProof,
} from "../../../src/commands/litePersonKey";

const DEV_PHRASE = "bottom drive obey lake curtain smoke basket hold race lonely fit walk";
const encode = (text: string) => new TextEncoder().encode(text);

describe("Devicehood ring-VRF entropy", () => {
  // host-rust-core, product_account.rs: person_ring_vrf_entropy_matches_ios_vectors and
  // person_ring_vrf_entropy_follows_the_network_suffix (root entropy 1..=32).
  const rootEntropy = Uint8Array.from({ length: 32 }, (_, index) => index + 1);

  test.each([
    ["dot", "0x8d7f5e1510a7e8d813887e100f5a260ec9de60e68695477b93360ee7e3d16a9f"],
    ["paseo", "0xa0e869e303f9828ccfd006682798ab0e91c29ce3f1ce3d93c640449be4a157dc"],
    ["testnet", "0x574bdaa99061a6a88442c3d90207de487a753fc7da34f960e305e9d9152bb060"],
  ])("matches the host-rust-core vector under peopl.%s", (suffix, expected) => {
    expect(toHex(deriveLitePersonEntropy(rootEntropy, encode(suffix)))).toBe(expected);
  });

  test("derives the member key deploy_script registers for the dev phrase on Polkadot", async () => {
    // deploy_script, test/derive.test.ts: "golden: dev phrase lite member key is stable".
    const key = await deriveLitePersonKey(parseMnemonicEntropy(DEV_PHRASE), encode("dot"));
    expect(toHex(key.memberKey)).toBe(
      "0x9dc979d9e8d3861c55fc7a0a15b439b5f22b619dd3b2e76a62a78156b79273ea",
    );
  });

  test.each([`${DEV_PHRASE}//ci-deployer`, `${DEV_PHRASE}//account.2`, `${DEV_PHRASE}//0///pw`])(
    "derives the person from the phrase of %s",
    (credential) => {
      expect(toHex(parseMnemonicEntropy(credential))).toBe(toHex(parseMnemonicEntropy(DEV_PHRASE)));
    },
  );

  test("rejects a key URI that does not contain a recovery phrase", () => {
    expect(() => parseMnemonicEntropy("//Alice")).toThrow(
      "The credential does not contain a BIP-39 recovery phrase, so the devicehood key cannot be derived from it.",
    );
  });
});

describe("Devicehood registration proof", () => {
  const accountId = Uint8Array.from({ length: 32 }, () => 0xaa);
  const memberKey = Uint8Array.from({ length: 32 }, () => 0xbb);

  test("lays out the message as the pallet's registration_message", () => {
    // MSG_PREFIX "pop:people-lite:register using", then the SCALE-encoded AccountId32 and
    // member key, each its 32 raw bytes.
    expect(toHex(registrationMessage(accountId, memberKey))).toBe(
      "0x706f703a70656f706c652d6c6974653a7265676973746572207573696e67" +
        "aa".repeat(32) +
        "bb".repeat(32),
    );
  });

  test("signs a proof that verifies against the registering account's message", async () => {
    const key = await deriveLitePersonKey(parseMnemonicEntropy(DEV_PHRASE), encode("paseo"));
    const proof = await signRegistrationProof(key, accountId);
    const message = registrationMessage(accountId, key.memberKey);
    const otherAccount = Uint8Array.from({ length: 32 }, () => 0xcc);

    expect(verify_signature(proof, message, key.memberKey)).toBe(true);
    expect(
      verify_signature(proof, registrationMessage(otherAccount, key.memberKey), key.memberKey),
    ).toBe(false);
  });
});
