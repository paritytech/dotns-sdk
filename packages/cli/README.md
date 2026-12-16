# dotns developer CLI

A command-line tool for registering and managing `.dot` domains on Polkadot.

> **Network:** commands target Polkadot MainNet (`--env polkadot`) unless you select another
> environment, so registrations, transfers and Bulletin uploads spend real DOT. Pass
> `--env paseo-v2` or set `DOTNS_ENV=paseo-v2` to work on the Paseo TestNet; see
> [Environment Variables](#environment-variables).

## Installation

```bash
npm install -g @parity/dotns-cli
```

<details>
<summary>Other package managers</summary>

| Package Manager | Command                             |
| :-------------- | :---------------------------------- |
| npm             | `npm install -g @parity/dotns-cli`  |
| yarn            | `yarn global add @parity/dotns-cli` |
| pnpm            | `pnpm add -g @parity/dotns-cli`     |
| bun             | `bun add -g @parity/dotns-cli`      |

</details>

Requires Node 22.3 or later, or Bun. Verify:

```bash
dotns --version
```

## Build from source

```bash
bun install
bun run build
```

> **Note**: Throughout this README, `dotns` refers to the built CLI. During development, replace `dotns` with `bun run dev`.

## Authentication

All write operations require an explicit signing account. The CLI refuses to sign transactions with
the shared public dev account; configure one of these methods before registering, transferring,
delegating, publishing, or changing records:

```bash
# Keystore (prompts for its password, or reads DOTNS_KEYSTORE_PASSWORD)
dotns --keystore-path ./keystore --account default <command>

# Mnemonic
dotns --mnemonic "bottom drive obey lake curtain smoke basket hold race lonely fit walk" <command>

# Development key URI
dotns --key-uri //Alice <command>
```

Set environment variables to simplify usage:

```bash
export DOTNS_KEYSTORE_PATH=./keystore
# Reads the password without echoing it or saving it in shell history
read -rs DOTNS_KEYSTORE_PASSWORD && export DOTNS_KEYSTORE_PASSWORD

# Then simply use --account
dotns register domain --account karim --name coolname42
dotns content set dotns bafybei... --account karim
dotns pop status --account karim
```

Read-only commands can run without configured credentials. In that case the CLI uses a shared dev
account as the origin for read calls. Without an auth flag, reads take the account from
`DOTNS_MNEMONIC` or `DOTNS_KEY_URI` and do not open the default keystore. Commands that report on
the calling account itself, such as `pop status`, `store info` or `register list`, then report on
the dev account, and say so on stderr, including under `--json`, where stdout stays clean
machine-readable output.

Write commands refuse to start when nothing but that default resolves. To sign with the dev account
on purpose (local chains, throwaway testnet runs) opt in explicitly:

```bash
dotns <command> --allow-dev-account
export DOTNS_ALLOW_DEV_ACCOUNT=1
```

Auth precedence is explicit: command-line `--mnemonic` / `--key-uri` wins first. If you pass
`--account`, `--keystore-path`, or `--password`, the CLI uses the encrypted keystore and will not
let ambient `DOTNS_MNEMONIC` / `DOTNS_KEY_URI` shadow the selected account. Without keystore hints,
env auth is used before the default keystore.

New keystore passwords supplied interactively, with `--password`, or with
`DOTNS_KEYSTORE_PASSWORD` must be at least 12 characters. Decryption remains compatible with
existing keystores. `--password` puts the password in shell history and the process list, so the
CLI warns when it is used; prefer the prompt or `DOTNS_KEYSTORE_PASSWORD`.

### Mobile wallet signer (QR)

> **Experimental:** the QR mobile-wallet signer is still in development and the CLI prints a warning
> when it is used. The wallet must be on the same People-chain network as the pairing relay (see
> `--qr-people-rpc`), which defaults to the People chain of the selected network.

Instead of a local key, pair a Polkadot mobile wallet over a QR code with `--signer qr` (or
`DOTNS_SIGNER=qr`). The CLI prints a QR code, you scan it with the app, and every transaction is
approved on your phone, so no private key sits on the machine.

```bash
dotns register domain --name coolname42 --signer qr
```

The account is the paired wallet, so `--signer qr` cannot be combined with the local-keystore
flags or their environment variables (`--account`, `--password`, `--keystore-path`,
`--mnemonic`, `--key-uri`, `DOTNS_MNEMONIC`, `DOTNS_KEY_URI`, `DOTNS_KEYSTORE_PASSWORD`); doing
so is rejected.

The first pairing is cached under `~/.polkadot-apps/`, so later commands reuse it without
re-scanning (the wallet's granted allowance also makes signing non-interactive). The pairing is
cryptographically bound to the host keys in the QR, so a malicious relay cannot forge it. Anyone
with read access to `~/.polkadot-apps/` can sign as the wallet until you re-pair; pass `--qr-fresh`
to force a fresh pairing (and re-approval) on a given run.

The pairing QR and prompts are written to stderr, so `--json` output on stdout stays machine-clean.
Requires Node ≥ 21 (for a global `WebSocket`); running under Bun works as-is. A freshly paired
account is usually not address-mapped, so run `dotns account map --signer qr` once before
registering or transferring. The wallet pairs under a single product id (default `dotns`) that
also seeds the signing account; override it with `--qr-app-id` / `DOTNS_QR_APP_ID`.

Pairing rendezvous happens on a People-chain relay, and the CLI and the wallet must be on the same
one or the wallet's response never arrives and pairing hangs. By default the CLI uses the People
chain endpoints of the selected network's stack. Select another to match the wallet's network with
`--qr-people-rpc` / `DOTNS_QR_PEOPLE_RPC`: any `--env` value, such as `polkadot`, `paseo` or `preview`
(the People chain of that stack), or a comma-separated list of `wss` URLs.
Set `DOTNS_QR_DEBUG=1` to print the verbose pairing handshake trace when diagnosing a stuck pairing.

## Environment Variables

| Variable                    | Description                                                           |
| --------------------------- | --------------------------------------------------------------------- |
| `DOTNS_ENV`                 | dotNS environment: `polkadot` (default), `paseo-v2`, `previewnet`     |
| `DOTNS_STACK`               | Stack link, descriptor URL or file to use instead of `DOTNS_ENV`      |
| `DOTNS_KEYSTORE_PATH`       | Path to keystore directory                                            |
| `DOTNS_KEYSTORE_PASSWORD`   | Keystore password                                                     |
| `DOTNS_RPC`                 | Asset Hub RPC endpoint                                                |
| `DOTNS_BULLETIN_RPC`        | Bulletin chain RPC endpoint                                           |
| `DOTNS_SKIP_CHAIN_CHECK`    | Set to `1` to skip the genesis check after connecting                 |
| `DOTNS_SKIP_VERSION_CHECK`  | Set to `1` to skip the dotNS protocol version check                   |
| `DOTNS_COMMITMENT_BUFFER`   | Extra seconds to wait after the minimum commitment age (default 6)    |
| `DOTNS_REGISTRATION_DIR`    | Directory for saved registration commitments                          |
| `DOTNS_UPLOAD_MANIFEST_DIR` | Directory for bulletin upload manifests                               |
| `DOTNS_MNEMONIC`            | BIP39 mnemonic phrase                                                 |
| `DOTNS_KEY_URI`             | Substrate key URI                                                     |
| `DOTNS_SIGNER`              | Signer backend: `keystore` (default) or `qr`                          |
| `DOTNS_QR_APP_ID`           | Product id for QR pairing (default `dotns`)                           |
| `DOTNS_QR_PEOPLE_RPC`       | QR relay: an `--env` value (`polkadot`/`paseo`/`preview`) or wss URLs |
| `DOTNS_QR_DEBUG`            | Set to print the verbose QR pairing trace                             |

Select an environment with either an environment variable or a per-command option:

```bash
# Default: Polkadot
dotns lookup name alice

# Use Paseo V2 for this shell
export DOTNS_ENV=paseo-v2
dotns account is-mapped 5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY

# Or override for a single command
dotns --env paseo-v2 account grant somelabel 0x1234567890AbcdEF1234567890aBcdef12345678
```

`--network` is an alias of `--env`, and each environment also accepts aliases (for example `preview` for `previewnet`, `mainnet` for `polkadot`, `paseo-next-v2` for `paseo-v2`). `--rpc` still overrides the endpoint URL, but it does not change the selected dotNS contract addresses. Use `--env`/`DOTNS_ENV` to select the dotNS deployment.

### Network stacks

Each environment runs from a signed [Trinity stack descriptor](https://github.com/paritytech/trinity-user-agents/blob/main/docs/rfcs/trinity-stack-descriptor.md)
bundled with the CLI: `polkadot`, `paseo-v2` (the `paseo-next-v2` stack) and `previewnet`. The
stack provides the Asset Hub, Bulletin and People chain endpoints and genesis hashes, the IPFS and
web gateways, the block explorer and the dotNS contract addresses. Commands never fetch a bundled
stack; a new CLI release carries the newer copies.

`bulletin upload` verifies an upload over P2P by dialing the `/ws` and `/wss` boot nodes of the
stack's Bulletin light spec, fetched once per run and checked against its `sha256` and the Bulletin
chain's genesis hash. When the stack does not have a light spec, the fetch fails, a check fails or
none of the boot nodes is `/ws` or `/wss`, P2P verification fails, the CLI prints the reason, and
the upload is checked through the IPFS gateways instead.
On `paseo-v2`, `bulletin upload` and `bulletin history` print each CID's preview link in the dotNS
app, `https://dotns.paseo.li/#/preview/…`. Other networks, and a stack passed with `--stack`, have
no known deployment of the app, so they print no link.

`--stack` (or `DOTNS_STACK`) replaces the whole stack for one run. It takes a `polkadotapp://stack`
link, which is fetched and checked against the link's key, a descriptor URL, or a descriptor file:

```bash
dotns lookup name alice --stack 'polkadotapp://stack?key=0x…&url=https%3A%2F%2F…'
dotns lookup name alice --stack ./local-stack.json
```

A descriptor URL or file is used as is, without a signature check; pass the link to have it
verified. A document signed with a bundled stack's key runs as that environment, and is rejected
when it is older than the bundled copy. Any other stack runs under its descriptor id with a suffix
derived from the stack, so it never shares saved registrations with a bundled environment.

Nothing is cached, so each run with a link fetches it again. A stack that lacks the Asset Hub chain
or a dotNS contract address (`STACK_REQUIREMENTS`) is rejected before the command runs, listing the
missing fields. A stack without a Bulletin or People chain runs the other commands, and a command
that uses one fails naming the missing chain. Without an `ipfs-gateway`, uploads are verified over
P2P only. `--stack` cannot be combined with `--env`; a flag takes precedence over `DOTNS_STACK` and
`DOTNS_ENV`.

A stack past its `expiresAt` stops the command, and one past its `validUntil` prints a warning on
stderr, also under `--json`. For a bundled copy, both messages carry the stack's published link. When a
chain reports a genesis that no bundled stack lists, as after a chain restart, the error also
prints that link, so the run can be repeated with `--stack '<link>'` until a CLI release carries
the new copy.

## Programmatic SDK

The operations the CLI runs are exported from `@parity/dotns-cli/core` as typed functions you can
call from your own TypeScript. You build a context with a chain client, an SS58 origin, and a
`PolkadotSigner` you supply; every operation takes that context. There is no raw-contract surface:
addresses come from `DOTNS_ENVIRONMENTS[id].contracts`, read from the bundled stacks, and the ABI is
applied internally, so callers never pass an ABI, address, or calldata.

```ts
import { createClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws-provider/node";
import { paseo } from "@polkadot-api/descriptors";
import {
  createDotnsContext,
  DOTNS_ENVIRONMENTS,
  getChainTokenInfo,
  ReviveClientWrapper,
  registerName,
  registerSubnode,
  setContentHash,
  getContentHash,
  resolveTransferRecipient,
  transferName,
} from "@parity/dotns-cli/core";

const client = createClient(getWsProvider(DOTNS_ENVIRONMENTS["paseo-v2"].rpc));
// Token decimals and symbol come from the chain, so deposit caps and amounts match it.
const clientWrapper = new ReviveClientWrapper(
  client.getTypedApi(paseo),
  await getChainTokenInfo(client),
);
const ctx = createDotnsContext({
  clientWrapper,
  origin, // your SS58 address
  signer, // your PolkadotSigner
  environment: "paseo-v2",
});

await registerName(ctx, "aliceweb3"); // owner defaults to your mapped EVM address
await registerSubnode(ctx, "blog", "aliceweb3", ownerAddress); // blog.aliceweb3.dot
await setContentHash(ctx, "aliceweb3.dot", "bafy...cid");
const { cid } = await getContentHash(ctx, "aliceweb3.dot");
const recipient = await resolveTransferRecipient(ctx, "bobweb3.dot"); // EVM, SS58, or .dot label
await transferName(ctx, "aliceweb3", recipient);
```

`paseo` comes from descriptors generated for the target chain; outside this repository, generate
your own with `papi add`.

To run on another stack, load it with `loadDotnsStack`, which takes the same link, URL or file as
`--stack`, connect to its Asset Hub and pass it as `environment`. The SDK does not check which
chain the client is connected to: compare the chain's genesis hash with `environment.genesisHash`
before using the context, or the stack's contract addresses are read on another chain.
`createDotnsContext` throws `StackExpiredError` for a stack past its `expiresAt`, and
`checkStackCurrent` reports a stack past its `validUntil` as `stale`, with the published link of a
bundled copy:

```ts
const environment = await loadDotnsStack("polkadotapp://stack?key=0x…&url=https%3A%2F%2F…");
const client = createClient(getWsProvider(environment.rpc));
const { genesisHash } = await client.getChainSpecData();
if (genesisHash.toLowerCase() !== environment.genesisHash.toLowerCase()) {
  throw new Error(`${environment.rpc} is not the Asset Hub of ${environment.label}`);
}
const clientWrapper = new ReviveClientWrapper(
  client.getTypedApi(paseo),
  await getChainTokenInfo(client),
);
const ctx = createDotnsContext({ clientWrapper, origin, signer, environment });
```

The SDK does not check the network's dotNS protocol version on its own: call
`checkProtocolVersion(ctx)` once after creating the context. It returns the declared release, or
throws `UnsupportedProtocolVersionError` when the network declares one this SDK does not support.

`createDotnsContext` rejects an EVM (H160) origin, and a write without a signer throws
`MissingSignerError`. The origin must be Revive address-mapped before `registerName`/`transferName`.
To sign with a QR-paired mobile wallet programmatically, build the signer with
`@parity/product-sdk-terminal` and pass it as `signer` (see the
[SDK docs page](https://dotns.paseo.li/#/docs/tools/sdk)).

## Commands

### Register Domains

All registration commands require authentication.

```bash
# Register a NoStatus name (base ≥ 9, open to all)
dotns register domain --account default --name coolwebsite

# A device name is `stem.NN`, issued by the dotNS gateway pallet and not registrable here.

# Register a name in the personhood band (base 6-8; needs personhood and the short-name switch on)
dotns register domain --account default --name premium

# Reserved registration: needs a whitelist grant binding the name to the owner (check it
# with `account grant`), or a Root origin. Without a grant only a base ≤ 5 is accepted; a
# grant covers any name it names. `governance propose` asks OpenGov for one.
dotns register domain --account default --name short --governance

# Register for another owner
dotns register domain --account default --name coolwebsite --owner 0x000000000000000000000000000000000000dEaD

# Register and transfer
dotns register domain --account default --name coolwebsite --transfer --to 0x000000000000000000000000000000000000dEaD

# With reverse record (set only when the account has no primary name yet; not combinable with --owner)
dotns register domain --account default --name coolwebsite --reverse

# Auto-retry on failure, resuming from the cached commitment (here, up to 3 times)
dotns register domain --account default --name coolwebsite --retry 3
```

### Governance grants

A name under nine characters can't be bought while short names are closed, and one of five
characters or fewer never can. Either way the route is a whitelist grant, which only a Root
origin can make, so on Polkadot it takes an OpenGov referendum. `governance propose` checks the
name can be granted, dry-runs the grant as Root, shows every deposit and fee, checks the balance,
and asks twice before placing a decision deposit. It refuses to sign without an interactive
terminal.

```bash
# Propose a grant of web3 to the signer and follow it
dotns governance propose web3 --reason "Web3 Foundation"
dotns governance status web3
dotns governance status --referendum 1234

# Propose for another account, which is the one that registers the name afterwards
dotns governance propose web3 --for 0x000000000000000000000000000000000000dEaD

# Also place the decision deposit (100,000 DOT on Root, 10,000 DOT on Whitelisted Caller)
dotns governance propose web3 --decision-deposit

# Whitelisted Caller track: needs the Technical Fellowship to whitelist the call first
dotns governance propose web3 --track whitelisted-caller

# Print the call, preimage and costs without signing, for a multisig or proxy
dotns governance propose web3 --dry-run --json

# Once the grant enacts, the beneficiary registers the name
dotns register domain --name web3 --governance

# While the request window is open, request a name for governance to accept
dotns whitelist request web3 --reason "Web3 Foundation"
```

### Resume and manage commitments

Registration is a two-step commit-reveal: the commit lands on-chain, then after the
minimum commitment age the reveal completes the mint. If the reveal is interrupted
(crash, network drop, closed terminal), the commitment is cached locally so it can be
resumed. The reveal secret is encrypted at rest with your
credential (keystore password, CLI/env mnemonic, or CLI/env key URI); the rest of the record is
plaintext so it can be listed and cleared without unlocking. A copy of the fields a resume acts
on (owner, price ceiling, transfer destination and the rest) is sealed with the secret, and
`register retry` refuses a record whose plaintext fields no longer match it.

Records live under `~/.dotns/registrations/` (override with `DOTNS_REGISTRATION_DIR`).

```bash
# Resume the most recent interrupted registration
dotns register retry --account default

# Resume a specific cached commitment by name
dotns register retry coolname42 --account default

# List cached commitments and their on-chain status
dotns register list

# Review cached commitments: purges completed ones, then prompts for any pending
dotns register clear --account default

# Review one cached commitment by name
dotns register clear coolname42 --account default

# Non-interactively discard pending commitments
dotns register clear --discard

# Non-interactively discard one pending commitment
dotns register clear coolname42 --discard

# Non-interactively complete pending commitments
dotns register clear --register --account default

# Non-interactively complete one pending commitment
dotns register clear coolname42 --register --account default
```

Unnamed `register clear --discard` and `register clear --register` intentionally apply to every
pending cached commitment for the selected account and environment. Passing a name scopes the action
to that one commitment.

### Register Subnames

```bash
# Register a subname under an existing domain
dotns register subname --name blog --parent coolname42 --account default

# Register subname for a different owner
dotns register subname --name blog --parent coolname42 --owner 0x000000000000000000000000000000000000dEaD --account default

# Skip indexing the subname into the owner's Label Store
dotns register subname --name blog --parent coolname42 --no-persist --account default
```

A new subname points at the content resolver, so `content set` and `text set` work on it right away, also when `--owner` makes another account its owner.

### Lookup (no auth required)

```bash
# Domain information
dotns lookup name dotns

# Check ownership
dotns lookup owner-of dotns

# Subnames resolve too, at any depth (owner-of reports the registry owner)
dotns lookup name blog.dotns
dotns lookup owner-of blog.dotns

# Using alias
dotns lookup oo dotns

# Using --name flag
dotns lookup --name dotns

# JSON output
dotns lookup name dotns --json
```

### Transfer Domains

```bash
# Transfer to EVM address
dotns lookup transfer coolname42 --destination 0x000000000000000000000000000000000000dEaD

# Transfer to Substrate address
dotns lookup transfer coolname42 --destination 5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY

# Transfer to domain label
dotns lookup transfer coolname42 --destination alice

# JSON output
dotns lookup transfer coolname42 --destination alice --json
```

A transfer charges the name's own price when the recipient does not meet the name's required
tier or holds a lower personhood status than the sender; otherwise it is free. Names issued
through the gateway pallet are soulbound and cannot be transferred.

### Content Hash

View does not require authentication:

```bash
dotns content view dotns
```

Set requires authentication:

```bash
dotns content set dotns bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi --account default
```

### Text Records

View does not require authentication:

```bash
dotns text view dotns email
dotns text view dotns url
```

Set requires authentication (reads from stdin if value is omitted):

```bash
# Set a text record
dotns text set alice email "alice@example.com" --account default

# Set from stdin
echo "https://alice.dev" | dotns text set alice url --account default
```

### Resolver

A name's content hash and text records resolve only when the name points at the content resolver. Subnames created with `register subname` already do; names created before that, and second-level names, may not.

```bash
# Show which resolver a name points at (no auth)
dotns resolver view coolname42

# Point a name, or a subname under a name you manage, at the content resolver
dotns resolver set coolname42 --account default
dotns resolver set blog.coolname42 --account default
```

### Personhood status

The CLI reads the personhood status directly from the personhood precompile at
`0x000000000000000000000000000000000a010000` using the `bytes32("dotns")`
context. Status values are `none`, `devicehood`, `personhood`, or `reserved`;
dotNS does not set this status. `pop info` also reports any names pending settlement into
the Label Store (run `store sync` to settle them). Reserved registration is gated on a
per-name grant or a Root origin; check a grant with `account grant`.

```bash
# Status and pending names (`pop status` is an alias of `pop info`)
dotns pop --account default status
dotns pop status --account default
dotns pop --mnemonic "bottom drive obey lake curtain smoke basket hold race lonely fit walk" status
dotns pop --key-uri //Alice status
dotns pop --account default info
dotns pop --mnemonic "bottom drive obey lake curtain smoke basket hold race lonely fit walk" info
dotns pop --key-uri //Alice info
```

### Personhood-name reservation queues

Users reserve a personhood name through the gateway pallet, joining the name's reservation
queue; only the user at its front can claim the name. A reservation that expires, or that its
user leaves, stays in the queue until a call clears it from the front. Clearing stops at the
first active reservation and PopRules then reserves the name for that user, so a clear opens
the name to public registration only when it empties the queue. The name also opens when
PopRules' reservation lapses on its own, even with expired entries still in the queue; clearing
such a queue ahead of an active user closes the name again.

`pop queue` shows a name's queue: its front, the next user with an active reservation, and
what clearing would do. `pop expire` clears every expired or emptied reservation from the
front, up to the first active one. Anyone can clear a queue; when its front is active or the
queue is empty, `pop expire` sends no transaction. A device name's queue is its stem's, so
`alice.42` reads the queue of `alice`.

```bash
# Show a name's reservation queue
dotns pop queue alice

# Clear expired reservations from the front of its queue
dotns pop expire alice --account default
```

### Devicehood

An account with devicehood on the People chain of the selected network can claim Bulletin long-term storage, for example with bulletin-deploy's `--claim-long-term-storage lite`. `pop devicehood register` registers the signing account for devicehood by paying the registration fee with `PeopleLite.register_with_fee`. The fee is not refundable: 75 DOT on Polkadot and 75 PAS on Paseo Next v2, unless governance changes it.

The devicehood key is a ring-VRF (Bandersnatch) key derived from the account's BIP-39 recovery phrase, the same key every RFC-0022 host derives for that phrase: the product `peopl.<network suffix>` at index 1, where the People chain declares the suffix (`peopl.dot` on Polkadot, `peopl.paseo` on Paseo Next v2, `peopl.testnet` on Previewnet). Both commands therefore take a credential that contains a recovery phrase: `--mnemonic`, `DOTNS_MNEMONIC`, a key URI that starts with a phrase such as `"<12 words>//0"`, or a keystore account stored with either. Derivation junctions after the phrase change the signing account and leave the devicehood key unchanged. A key URI without a phrase, such as `//Alice`, and the QR signer are rejected.

Before it prompts for confirmation, `pop devicehood register` dry-runs the exact registration on the People chain from the signing account. When the chain would reject it, the command reports why and does not submit anything: the account already has devicehood or is set as the account of a devicehood alias, the key is registered by another account, the chain is at its cap on devicehood registrations, paid registrations are closed for now, or the balance does not cover the fee. It also stops when the free balance does not cover the fee the dry run reports, the estimated transaction fee and the amount that must remain for the account to stay alive. It then shows the fee and prompts for confirmation; `--yes` confirms in advance for non-interactive use, and `--json` requires `--yes`. When the account already has devicehood with this key, the command does not submit anything and reports the key's place in the devicehood rings. When another account registered the key, it fails without submitting anything.

A new key waits in the onboarding queue until the chain places it in a devicehood ring, and the ring's root has to cover it before the key can prove membership. `pop devicehood register` waits for that up to `--wait` minutes (30 by default; 0 does not wait), and exits with status 0 when the wait runs out. Run the command again, which does not submit anything once the account is registered, or `pop devicehood status` to follow it. A suspended key is an error. When the ring read after a paid registration fails, the registration still counts: `--json` reports `membership` as `null` and the reason in `waitError`.

`--show-entropy` prints the ring-VRF entropy, the value `PERSON_RING_VRF_ENTROPY` takes, with both commands; without it, the text output and `--json` do not include it. The entropy is a secret that controls the account's devicehood: store it like a mnemonic, for example as a CI secret, and do not write it to logs. It derives from the recovery phrase, so either command prints it again later.

```bash
# Register the signing account for devicehood, confirming the fee at the prompt
dotns pop devicehood register --account ci --show-entropy

# Non-interactive: confirm the fee in advance and return without waiting for a ring
dotns pop devicehood register --env paseo-v2 --yes --wait 0

# Registration and ring state; add --show-entropy to print PERSON_RING_VRF_ENTROPY
dotns pop devicehood status --account ci
dotns pop devicehood status --account ci --show-entropy --json
```

### Bulletin Storage

All bulletin commands require authentication.

```bash
# Upload file
dotns bulletin upload ./image.png --account default

# Upload directory
dotns bulletin upload ./dist --account default

# Upload directory with concurrency control (default 16, max 64)
dotns bulletin upload ./dist --concurrency 4 --account default

# Force chunked upload for large files (streams from disk, low memory)
dotns bulletin upload ./large-file.zip --force-chunked --chunk-size 1048576 --account default

# Resume an interrupted upload
dotns bulletin upload ./large-file.zip --force-chunked --resume --account default

# Retry transient failures (default: 5, capped at 20)
dotns bulletin upload ./dist --max-retries 10 --account default

# Print contenthash
dotns bulletin upload ./site.html --print-contenthash --account default

# JSON output
dotns bulletin upload ./image.png --json --account default

# Upload profiling
dotns bulletin upload ./dist --profile-upload --account default
dotns bulletin upload ./dist --profile-upload --profile-output ./report.json --account default

# Custom RPC
dotns bulletin upload ./image.png --bulletin-rpc wss://paseo-bulletin-next-rpc.polkadot.io --account default

# Skip history
dotns bulletin upload ./image.png --no-history --account default
```

`bulletin upload --cache` writes the uploaded CID to your on-chain Store on the selected dotNS
Asset Hub environment, through `--rpc`, else `DOTNS_RPC`, else the stack's Asset Hub. When
overriding Bulletin with `--bulletin-rpc` or `DOTNS_BULLETIN_RPC`, select the matching network with
`--env` or `--stack`: the upload stops when the Bulletin endpoint, or the Asset Hub endpoint of the
Store write, is not the selected network's chain.

### Bulletin History

```bash
# List upload history
dotns bulletin history

# List as JSON
dotns bulletin history --json

# Remove entry by CID
dotns bulletin history:remove bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi

# Clear all history
dotns bulletin history:clear
```

### Bulletin Authorization

Authorise accounts to upload to Bulletin chain. Requires sudo.

```bash
# Authorise account
dotns --key-uri //Alice bulletin authorize 5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty

# With custom limits
dotns --key-uri //Alice bulletin authorize 5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty --transactions 500000 --bytes 549755813888

# Force re-authorisation
dotns --key-uri //Alice bulletin authorize 5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty --force

# JSON output
dotns --key-uri //Alice bulletin authorize 5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty --json

# Custom RPC
dotns --key-uri //Alice bulletin authorize 5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty --bulletin-rpc wss://paseo-bulletin-next-rpc.polkadot.io
```

### Bulletin Refresh

Extend the expiration of an existing Bulletin authorisation.

```bash
dotns --key-uri //Alice bulletin refresh 5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty
```

### Bulletin Verify

Check a CID over Bulletin P2P and the IPFS gateways together. The command reports the first that resolves it, or every error when none does.

```bash
dotns bulletin verify bafy...cid
```

Bulletin commands accept `--reporter auto|interactive|stream|quiet` to choose how progress is shown.

### Bulletin Status

Check authorisation status for an account.

```bash
# Check status
dotns bulletin status 5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty

# JSON output
dotns bulletin status 5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty --json

# Resolve account from keystore
dotns bulletin status --account default
```

### Account Management

```bash
# Store mnemonic
dotns auth --keystore-path ./keystore set --account default --mnemonic "bottom drive obey lake curtain smoke basket hold race lonely fit walk"

# Store key-uri
dotns auth --keystore-path ./keystore set --account alice --key-uri //Alice

# List stored accounts
dotns auth --keystore-path ./keystore list

# Switch default account
dotns auth --keystore-path ./keystore use default

# Remove account
dotns auth --keystore-path ./keystore remove default

# Clear all credentials
dotns auth --keystore-path ./keystore clear
```

### Account

```bash
# Print substrate address (no RPC needed)
dotns account address --key-uri //Alice

# Account info (balances, mapping status)
dotns account info --key-uri //Alice

# Map Substrate account to EVM address
dotns account map --account default

# Check if address is mapped on-chain
dotns account is-mapped 5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY

# Show a name's grant on the name whitelist (status, grantee, claim window)
dotns account grant somelabel

# Check whether registerReserved would accept the name for an owner
dotns account grant somelabel 0x1234567890AbcdEF1234567890aBcdef12345678
```

### Store

Your User Store is a per-account, owner-bound key/value store. Claim it once,
then read and write values. Names you register are tracked separately in your
Label Store (see `store names`).

```bash
# Claim your User Store (required once before setting values)
dotns store claim --account default

# Show Store address and deployment status
dotns store info --account default

# List all values
dotns store list --account default

# Get / set / delete values
dotns store get mykey --account default
dotns store set mykey "my value" --account default
dotns store delete mykey --account default

# List the .dot names in your Label Store (second-level names only by default;
# add --all to include subdomains), and cached CIDs
dotns store names --account default
dotns store names --all --account default
dotns store cids --account default

# Settle any pending names from the PoP controller into your Label Store
dotns store sync --account default

# JSON output (all subcommands)
dotns store info --json --account default
```

### Delegate

Grant another account control of your names. Per-name delegation surrenders full
control of a single name; record delegation lets an operator edit records across
all your names. Operators may be an EVM address, SS58 address, or `.dot` label.

```bash
# Delegate full control of one name
dotns delegate set coolname42 alice --account default

# Revoke the delegate on a name
dotns delegate revoke coolname42 --account default

# Show the current delegate for a name (no auth)
dotns delegate status coolname42

# Let an operator edit records on all your names
dotns delegate records alice --account default

# Revoke record-editing access
dotns delegate records alice --revoke --account default

# Show whether an operator may edit your records (no auth)
dotns delegate records-status alice
```

An operator approval belongs to the owner, so it ends for any name the owner transfers away.

#### Names owned by a multisig

A multisig can own a name and its subnames while a deployer account, for example a CI key, publishes content and records on them. A leaked deployer key then only allows record writes, and one revoke by the multisig ends that. Do not use `delegate set` for the deployer: that delegate may transfer the name.

```bash
# 1. As the current owner: point the name at the content resolver, create the subnames for the multisig, and transfer the name to it
dotns resolver set coolname42 --account deployer
dotns register subname --name app --parent coolname42 --owner 5Multisig... --account deployer
dotns lookup transfer coolname42 --destination 5Multisig... --account deployer

# 2. Print the multisig's approval of the deployer, then submit the printed call data as the call of a multisig proposal (no auth, the command does not sign)
dotns delegate records 5Deployer... --dry-run --owner 5Multisig...

# 3. Check the approval (no auth)
dotns delegate records-status 5Deployer... --owner 5Multisig...

# Revoke the deployer, again as a multisig proposal
dotns delegate records 5Deployer... --revoke --dry-run --owner 5Multisig...
```

`register subname --owner` also moves a subname that already exists to the new owner and keeps its records. A subname keeps its owner when its parent is transferred, so before the transfer, run it once for each subname the deployer already owns under the name. Otherwise the deployer key can still write that subname, and the multisig's revoke does not cover it.

The dry run of the approval runs from the multisig account, so it fails when the multisig cannot pay the approval's storage deposit. Fund the multisig first.

### Set Primary Name

Set the primary (reverse) name resolvers return for your account. It must be a
second-level name or a device name you currently own; an ordinary subname cannot be
primary. There is no on-chain "clear" beyond pointing it at a different name or
transferring the current one away.

```bash
# Set one of your names as the primary
dotns primary set coolname42 --account default

# Show the primary name for an account (defaults to your own, no auth)
dotns primary status
dotns primary status 5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY
```

### Escrow

A name you register on the public path under your own key holds a refundable deposit
in escrow, whatever its band. A name someone else paid for holds the same deposit from
dotNS 2.0.1, and a zero-amount position before. Names from a whitelist grant or the gateway
path hold none. Release a name to start
its cooldown, withdraw the deposit onto the pull-payment ledger, then claim your balance.

From dotNS 2.0.1, releasing also clears the name's records and subnames (address,
contenthash, text records and every subname under it), and redeeming does not restore them.

A released name stays yours to redeem until its redeem window closes (one day at launch).
Withdrawing the deposit gives up that right, and once the window closes anyone may
register the name again.

`release`, `transfer` and `delegate` read the name's on-chain facts before
submitting and refuse with the reason when the contracts would reject the call:
a name granted from the whitelist has no escrow position to release, `release`
and `transfer` refuse a soulbound name (one issued through the gateway pallet),
and all three refuse a subname (including a device name), which has no registrar
token. `delegate` only warns on a soulbound name, since the registrar still
accepts the approval.

A released name passes through three phases, which `escrow status` reports along
with the time the phase changes: **redeemable** by the previous holder until the
redeem window closes; **awaiting** if that holder withdrew the deposit first,
which forfeits redemption; then **reclaimable** by anyone through registration.

```bash
# Show the escrow position for a name (no auth)
dotns escrow status coolwebsite

# List all your positions and the total locked
dotns escrow positions --account default

# Show your claimable pull-payment balance
dotns escrow balance --account default

# Release a name to start its refund cooldown and redeem window
dotns escrow release coolwebsite --account default

# Take a released name back while its redeem window is open
dotns escrow redeem coolwebsite --account default

# After cooldown, move the released deposit onto the pull-payment ledger
dotns escrow withdraw coolwebsite --account default

# Drain the pull-payment balance
dotns escrow claim-withdrawal --account default

# List entries in the time-locked refund ledger
dotns escrow refunds list --account default

# Claim a refund entry (or several) once its cooldown elapses
dotns escrow refunds claim <entryId> --account default
dotns escrow refunds claim-batch <id1> <id2> --account default
```

## Domain Classification

A name's tier is decided by its **base length**: the label as written, so digits carry
no special meaning and no digit count is privileged or rejected. `web3` measures 4 and
`alice123` measures 8. The one exception is a device name, which the dotNS gateway
pallet issues as `joseph.42` and the contracts register as `joseph` beneath `42`; the
separator and the two digits it allocated are not part of the name the person chose, so
they come off first and `joseph.42` measures 6.

Only the gateway pallet issues a device name, and only a letters-only stem can
carry one, so `web3.42` is not a device name and no ordinary label reaches the
devicehood tier. A device name whose stem has nine letters or more classifies as
NoStatus, and one with five or fewer is Reserved and is not issued. On the public path,
the personhood band opens only while governance's short-name switch is on.

| Type       | Base length | Shape                               | Requirement             |
| ---------- | ----------- | ----------------------------------- | ----------------------- |
| Reserved   | ≤ 5         | any label                           | Whitelist grant or Root |
| Personhood | 6–8         | any ordinary label                  | Personhood              |
| Devicehood | 6–8         | `stem.NN`, issued by gateway pallet | Devicehood              |
| NoStatus   | ≥ 9         | any label                           | Open to all             |

## Transfer Recipients

Recipient arguments (`--to`, `--destination`, `--owner`, and the delegate or operator of
`delegate set` and `delegate records`) accept:

- EVM address: `0x000000000000000000000000000000000000dEaD`
- Substrate address: `5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY`
- Domain label: `alice` (resolves to owner of `alice.dot`)

## Development

```bash
bun run dev <command>
bun run typecheck
bun run lint
bun run lint:fix
bun run format
bun run format:fix
bun test
```

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for guidelines.

## License

Licensed under the MIT License. See [LICENSE](./LICENSE) and [NOTICE](../../NOTICE).
