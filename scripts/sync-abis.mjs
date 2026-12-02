#!/usr/bin/env node
// Syncs dotNS contract ABIs from one paritytech/dotns release into
// packages/cli/abis/, and checks the committed ABIs against their pin.
//
//   node scripts/sync-abis.mjs <tag>     download the release's ABIs and rewrite the pin
//   node scripts/sync-abis.mjs --check   verify the committed ABIs match the pin (offline)
//
// The pin (packages/cli/abis/abis-version.json) is committed with the ABIs: it names
// the dotNS release they come from and the SHA-256 of each file. Installs and builds
// never touch the ABIs, so a CLI release is fully defined by its tagged commit, and
// moving to a new contracts release is an explicit sync merged through a PR.
//
// - Downloads only the ABIs the SDK consumes (see ABI_NAMES below).
// - Leaves local-only ABIs (Multicall3, Store) alone: releases do not publish them.
// - Every request has a deadline and every asset a size cap.
// - Writes nothing until the whole set has downloaded and parsed.
//
// Auth is optional: set GITHUB_TOKEN or GH_TOKEN to raise the API rate limit.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "paritytech/dotns";
const ABI_NAMES = [
	"DotnsContentResolver",
	"DotnsNameEscrow",
	"DotnsNameWhitelist",
	"DotnsPopController",
	"DotnsRegistrar",
	"DotnsRegistrarController",
	"DotnsRegistry",
	"DotnsResolver",
	"DotnsReverseResolver",
	"DotnsPopResolver",
	"LabelStore",
	"PopRules",
	"StoreFactory",
	"UserStore",
];

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RELEASE_BYTES = 1024 * 1024;
const MAX_ASSET_BYTES = 4 * 1024 * 1024;

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const ABI_DIR = join(ROOT, "packages/cli/abis");
const PIN_FILE = join(ABI_DIR, "abis-version.json");

const info = (msg) => console.log(`[sync-abis] ${msg}`);

function authHeaders() {
	const headers = { "User-Agent": "dotns-sdk-sync-abis" };
	const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
	if (token) headers.Authorization = `Bearer ${token}`;
	return headers;
}

function sha256(text) {
	return createHash("sha256").update(text).digest("hex");
}

// Reads a response body, failing once it grows past `maxBytes` so a hostile or broken
// endpoint cannot exhaust memory.
async function readCapped(res, label, maxBytes) {
	const declared = Number(res.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > maxBytes) {
		throw new Error(`${label}: ${declared} bytes exceeds the ${maxBytes}-byte cap`);
	}
	const reader = res.body.getReader();
	const chunks = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel();
			throw new Error(`${label}: body exceeds the ${maxBytes}-byte cap`);
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}

async function fetchRelease(tag) {
	const url = `https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`;
	const res = await fetch(url, {
		headers: { ...authHeaders(), Accept: "application/vnd.github+json" },
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	if (!res.ok) throw new Error(`release ${tag}: GitHub API ${res.status}`);
	const release = JSON.parse(await readCapped(res, `release ${tag}`, MAX_RELEASE_BYTES));
	if (release.tag_name !== tag) throw new Error(`release ${tag}: unexpected tag ${release.tag_name}`);
	if (release.draft) throw new Error(`release ${tag} is a draft`);
	return release;
}

async function downloadAsset(asset) {
	// GitHub answers with a redirect to a signed storage URL that must not receive
	// the Authorization header, so the redirect is followed by hand.
	const first = await fetch(asset.url, {
		headers: { ...authHeaders(), Accept: "application/octet-stream" },
		redirect: "manual",
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	let res = first;
	if (first.status >= 300 && first.status < 400) {
		const location = first.headers.get("location");
		if (!location) throw new Error(`${asset.name}: ${first.status} without Location`);
		res = await fetch(location, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
	}
	if (!res.ok) throw new Error(`${asset.name}: ${res.status} ${res.statusText}`);
	return readCapped(res, asset.name, MAX_ASSET_BYTES);
}

// Upstream may publish either a bare ABI array or a full forge artifact
// ({ abi, bytecode, ... }). The SDK consumes the bare array.
function normaliseAbi(name, body) {
	let parsed;
	try {
		parsed = JSON.parse(body);
	} catch {
		throw new Error(`${name}: asset is not valid JSON`);
	}
	const abi = Array.isArray(parsed) ? parsed : parsed?.abi;
	if (!Array.isArray(abi)) throw new Error(`${name}: asset has no ABI array`);
	return `${JSON.stringify(abi, null, 2)}\n`;
}

async function sync(tag) {
	const release = await fetchRelease(tag);
	info(`syncing ABIs from ${REPO} ${tag}`);

	const assetByName = new Map(release.assets.map((asset) => [asset.name, asset]));
	const missing = ABI_NAMES.filter((name) => !assetByName.has(`${name}.json`));
	if (missing.length > 0) throw new Error(`release ${tag} is missing assets: ${missing.join(", ")}`);

	const abis = await Promise.all(
		ABI_NAMES.map(async (name) => {
			const body = await downloadAsset(assetByName.get(`${name}.json`));
			return [`${name}.json`, normaliseAbi(name, body)];
		}),
	);

	await mkdir(ABI_DIR, { recursive: true });
	await Promise.all(abis.map(([file, abi]) => writeFile(join(ABI_DIR, file), abi)));
	const pin = { tag, files: Object.fromEntries(abis.map(([file, abi]) => [file, sha256(abi)])) };
	await writeFile(PIN_FILE, `${JSON.stringify(pin, null, 2)}\n`);
	info(`synced ${abis.length} ABIs; pinned ${tag} in ${PIN_FILE.slice(ROOT.length + 1)}`);
}

async function check() {
	const pin = JSON.parse(await readFile(PIN_FILE, "utf8"));
	const expected = new Set(ABI_NAMES.map((name) => `${name}.json`));
	const pinned = new Set(Object.keys(pin.files ?? {}));
	const problems = [];
	for (const file of expected) if (!pinned.has(file)) problems.push(`${file} is not pinned`);
	for (const file of pinned) if (!expected.has(file)) problems.push(`${file} is pinned but not synced`);
	for (const [file, hash] of Object.entries(pin.files ?? {})) {
		let body;
		try {
			body = await readFile(join(ABI_DIR, file), "utf8");
		} catch {
			problems.push(`${file} is missing`);
			continue;
		}
		if (sha256(body) !== hash) problems.push(`${file} does not match the ${pin.tag} pin`);
	}
	if (problems.length > 0) {
		for (const problem of problems) console.error(`::error::[sync-abis] ${problem}`);
		throw new Error(`ABIs differ from the pin; run \`bun run sync:abis ${pin.tag}\` or sync a new tag`);
	}
	info(`ABIs match the ${pin.tag} pin`);
}

async function main() {
	const arg = process.argv[2];
	if (arg === "--check") return check();
	if (!arg || arg.startsWith("-")) {
		throw new Error("usage: sync-abis.mjs <dotns release tag> | --check");
	}
	return sync(arg);
}

main().catch((err) => {
	console.error(`[sync-abis] ${err?.message ?? err}`);
	process.exit(1);
});
