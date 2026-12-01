# DotNS Deploy Example

A minimal static site deployed to Polkadot via DotNS.

This example demonstrates using the reusable `deploy.yml` workflow from `dotns-sdk` to upload a static site to the Bulletin chain and bind it to a `.dot` domain.

For repeatable size-based deployment timing, see the sibling example in
`examples/deploy/sized-sites/`.

## How it works

The reusable workflow handles everything: Bulletin storage, subname registration, and contenthash binding. The only thing you provide is a build artifact and a mnemonic.

- **Production** (push to `main`): uploads to Bulletin → sets contenthash on `my-app.dot`
- **Preview** (pull request): uploads to Bulletin → registers subname → sets contenthash on `pr42.my-app.dot`

See `workflows/` for example workflow files covering different patterns.

## Setup

1. **Add your mnemonic** as a repository secret named `DOTNS_MNEMONIC`
2. **Copy a workflow** from `workflows/` into your repo's `.github/workflows/`
3. **Push to main** or open a PR

The workflows call `deploy.yml` at a release tag. The reusable workflow then runs its actions and the CLI release from that same tag, so a deploy only changes when you move the tag. Avoid `@main`: it hands your mnemonic to whatever the branch holds at the time.

Set `register-base: true` if you want the workflow to register the base domain automatically. Otherwise, register it beforehand via the CLI or at https://dotns.paseo.li.

## Secrets

| Secret | Required | Description |
|--------|----------|-------------|
| `dotns-mnemonic` | Unless `key-uri` is set | BIP39 mnemonic for DotNS on-chain operations (register, contenthash) |
| `bulletin-mnemonic` | No | BIP39 mnemonic for Bulletin uploads (defaults to `//Alice` dev seed) |

## Workflow inputs

All inputs accepted by the reusable `deploy.yml` workflow:

| Input | Default | Description |
|-------|---------|-------------|
| `basename` | *(required)* | Base domain without `.dot` |
| `artifact-name` | *(required)* | Name of the uploaded build artifact |
| `mode` | `preview` | `preview` (subname deploy) or `production` (basename deploy) |
| `subname-format` | `pr-number` | `pr-number`, `branch`, or `sha-short` (ignored in production mode) |
| `register-base` | `false` | Register base domain if not already owned |
| `key-uri` | | Substrate key URI for dev/test (e.g. `//Alice`), used for DotNS operations when `dotns-mnemonic` is not passed |
| `bulletin-rpc` | CLI default | Bulletin chain WebSocket RPC endpoint override |
| `rpc` | CLI default | DotNS chain WebSocket RPC endpoint override |
| `use-car` | `false` | Merkleize with IPFS CLI and upload as a CAR file instead of individual blocks |
| `upload-concurrency` | `4` | Adaptive scheduler max window (max: 4) |
| `cache` | `false` | Write uploaded CID to on-chain Store on Asset Hub (requires PAS balance) |
| `skip-cache` | `false` | Skip deployment cache and force re-upload |
| `max-retries` | `3` | Max retry attempts per step for transient RPC failures |
| `retry-delay` | `15` | Seconds to wait between retries |

## Cache to Store

The `cache-to-store.yml` workflow shows how to persist the uploaded CID to your on-chain Store contract by passing `cache: true` to the reusable workflow. The Store lives on Asset Hub (Paseo), not on Bulletin, so the wallet behind `DOTNS_MNEMONIC` must hold sufficient PAS balance on Asset Hub to cover the transaction. If the Store has not been deployed yet, the CLI will attempt to deploy one automatically, which requires additional balance.

When the balance is insufficient the upload still completes successfully; only the Store write is skipped with a warning in the workflow logs.

## Project structure

```
examples/deploy/site/
├── index.html                    # Static site (single file)
├── preview.yml                   # Minimal PR-only preview
├── workflows/
│   ├── deploy.yml                # Production deploy (push to main)
│   ├── preview.yml               # PR previews + production on merge
│   ├── branch-names.yml          # Branch-name subnames + manual dispatch
│   ├── cache-to-store.yml          # Write CID to on-chain Store after upload
│   ├── car-upload.yml             # CAR-based upload (IPFS merkleization)
│   ├── custom-rpc.yml            # Custom RPC endpoints (local chain)
│   └── mono-repo.yml             # Multiple apps from a monorepo
└── README.md
```
