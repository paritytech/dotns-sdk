import { blake2b } from "@noble/hashes/blake2.js";
import { mnemonicToEntropy, validateMnemonic } from "@polkadot-labs/hdkd-helpers";
import { mergeUint8 } from "polkadot-api/utils";

// The Lite person key of an account follows RFC-0022 as host-rust-core implements it
// (`derive_lite_person_ring_vrf_entropy` in host_logic/product_account.rs), so every host
// derives the same person from one recovery phrase on one network.

const textEncoder = new TextEncoder();

const RING_VRF_ROOT_KEY = textEncoder.encode("ring-vrf");
const LITE_PERSON_INDEX = 1;
const REGISTRATION_MESSAGE_PREFIX = textEncoder.encode("pop:people-lite:register using");
const CHAIN_CODE_LENGTH = 32;

/** The member collection of Lite people in the People chain's Members pallet. */
export const LITE_PEOPLE_COLLECTION = textEncoder.encode("pop:polkadot.network/people-lite");

/** The Lite person key derived from a recovery phrase for one network. */
export type LitePersonKey = {
  /** The 32-byte ring-VRF entropy, the secret `PERSON_RING_VRF_ENTROPY` takes. */
  ringVrfEntropy: Uint8Array;
  /** The Bandersnatch member key the People chain registers. */
  memberKey: Uint8Array;
};

/** The personhood product the Lite person key belongs to: `peopl.<suffix>`, `peopl.dot` on Polkadot. */
export function liteProductId(networkSuffix: Uint8Array): string {
  return `peopl.${new TextDecoder().decode(networkSuffix)}`;
}

function hashBlake2b256Keyed(message: Uint8Array, key: Uint8Array): Uint8Array {
  return blake2b(message, { dkLen: 32, key });
}

/** `u32le(index) ‖ blake2_256("product-account-index")[..28]`, the RFC-0022 derivation index. */
function encodeDerivationIndex(index: number): Uint8Array {
  const bytes = new Uint8Array(CHAIN_CODE_LENGTH);
  new DataView(bytes.buffer).setUint32(0, index, true);
  bytes.set(blake2b(textEncoder.encode("product-account-index"), { dkLen: 32 }).slice(0, 28), 4);
  return bytes;
}

/**
 * The Substrate chain code of the junction `peopl.<suffix>`: its SCALE string encoding,
 * right-padded with zeros. The chain bounds the suffix to 16 bytes, so the compact length is
 * one byte and the encoding always fits 32 bytes.
 */
function encodePersonhoodChainCode(networkSuffix: Uint8Array): Uint8Array {
  const productId = textEncoder.encode(liteProductId(networkSuffix));
  const chainCode = new Uint8Array(CHAIN_CODE_LENGTH);
  chainCode[0] = productId.length << 2;
  chainCode.set(productId, 1);
  return chainCode;
}

/**
 * The Lite person ring-VRF entropy of a BIP-39 root entropy on the network whose People chain
 * declares `networkSuffix`: `hash(root_entropy, "ring-vrf")//peopl.<suffix>//index_bytes(1)`.
 */
export function deriveLitePersonEntropy(
  rootEntropy: Uint8Array,
  networkSuffix: Uint8Array,
): Uint8Array {
  const ringVrfRoot = hashBlake2b256Keyed(rootEntropy, RING_VRF_ROOT_KEY);
  const productDomain = hashBlake2b256Keyed(ringVrfRoot, encodePersonhoodChainCode(networkSuffix));
  return hashBlake2b256Keyed(productDomain, encodeDerivationIndex(LITE_PERSON_INDEX));
}

/**
 * The BIP-39 entropy of the recovery phrase a credential starts with, which is the text before
 * its first `/`. Derivation junctions after the phrase select the signing account and leave the
 * person unchanged. Throws when the credential does not contain a BIP-39 recovery phrase.
 */
export function parseMnemonicEntropy(credential: string): Uint8Array {
  const phrase = credential.split("/")[0]!.trim().split(/\s+/).join(" ");
  if (!validateMnemonic(phrase)) {
    throw new Error(
      "The credential does not contain a BIP-39 recovery phrase, so the Lite person key " +
        "cannot be derived from it.",
    );
  }
  return mnemonicToEntropy(phrase);
}

/**
 * Derives the Lite person key of a recovery phrase's BIP-39 entropy, from
 * `parseMnemonicEntropy`, on the network with `networkSuffix`.
 */
export async function deriveLitePersonKey(
  rootEntropy: Uint8Array,
  networkSuffix: Uint8Array,
): Promise<LitePersonKey> {
  const ringVrfEntropy = deriveLitePersonEntropy(rootEntropy, networkSuffix);
  // verifiablejs instantiates its 7 MB WebAssembly module on import, so it loads only when a
  // command derives a Bandersnatch key.
  const verifiable = await import("verifiablejs/nodejs");
  return { ringVrfEntropy, memberKey: verifiable.member_from_entropy(ringVrfEntropy) };
}

/**
 * The message the ring-VRF key signs to prove it belongs to the registering account:
 * `"pop:people-lite:register using" ‖ account_id ‖ member_key`.
 */
export function registrationMessage(accountId: Uint8Array, memberKey: Uint8Array): Uint8Array {
  return mergeUint8([REGISTRATION_MESSAGE_PREFIX, accountId, memberKey]);
}

/** The `proof_of_ownership` of `PeopleLite.register_with_fee` for `accountId`. */
export async function signRegistrationProof(
  key: LitePersonKey,
  accountId: Uint8Array,
): Promise<Uint8Array> {
  const verifiable = await import("verifiablejs/nodejs");
  return verifiable.sign(key.ringVrfEntropy, registrationMessage(accountId, key.memberKey));
}
