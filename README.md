# MuScriptor models for Auto MIDI Player

Choose a size in **Transcription → Models** to download the signed worker and [GGUF weights](https://huggingface.co/DamRsn/muscriptor-gguf/tree/d7045f94e8b19427f4ff9542975035e66596e51c/v1). All three sizes use the same worker. The manifest uses `"instruments": "all"` so AMP asks the worker for its supported instrument groups.

| Model | Size in bytes | File |
| --- | ---: | --- |
| MuScriptor Small | 209,425,152 | `muscriptor-small-f16.gguf` |
| MuScriptor Medium | 618,442,496 | `muscriptor-medium-f16.gguf` |
| MuScriptor Large | 2,739,142,176 | `muscriptor-large-f16.gguf` |

MuScriptor uses 16 kHz mono audio. The [notice](NOTICE.md) and [CC BY-NC 4.0 terms](WEIGHTS-LICENSE.txt) apply to the MuScriptor weights by Mirelo and Kyutai. Damien Ronssin converted the weights to GGUF with float16 precision.

AMP checks the [latest stable manifest](https://github.com/Jed556/amp-model-muscriptor/releases/latest/download/manifest.json), verifies the package signature and file hashes, and installs files under `Models/MuScriptor/`. Once installed, transcription works offline.

## Open in Auto MIDI Player

Open AMP once, then paste one of these links into your browser’s address bar. A link without a size opens MuScriptor Medium. AMP starts with dettato when you open Transcribe without a link. Selecting a model does not download weights or send audio.

MuScriptor Small

```text
automidiplayer://add-model?url=https%3A%2F%2Fgithub.com%2FJed556%2Famp-model-muscriptor&model=small
```

MuScriptor Medium

```text
automidiplayer://add-model?url=https%3A%2F%2Fgithub.com%2FJed556%2Famp-model-muscriptor&model=medium
```

MuScriptor Large

```text
automidiplayer://add-model?url=https%3A%2F%2Fgithub.com%2FJed556%2Famp-model-muscriptor&model=large
```

## Catalog icon

Use a square PNG, JPEG or WebP up to 64 KiB. Place it in `assets/` and set `"icon": "icon.png"` beside the catalog’s `name` in `catalog.json`. Omit `icon` to use AMP’s fallback. The build embeds one base64 data URL in `manifest.json` for all models, so the icon works offline before the first download. It does not change worker signatures, model revisions or file hashes.

In **Settings → Transcription Models**, drag models to reorder the menu or use the arrow keys on a drag handle. The eye hides a model without deleting it. A link to a hidden model offers **Manage models**. If a refresh fails, the row shows the error and a retry button.

The [catalog image](assets/icon.png) is the [MuScriptor GitHub logo](https://github.com/muscriptor).

## Check the live catalog

By default, [Auto MIDI Player](https://github.com/Jed556/AutoMidiPlayer) checks the release manifest every time you open **Transcription**. Change the interval under **Settings → MIDI Transcription → Model catalog refresh interval**. Choose **Transcription → Models → Refresh now** to check immediately. These checks download only the manifest.

AMP includes an offline copy of the catalog. To confirm a live fetch, open the Models folder from Settings and inspect `MuScriptor/last-check.json`. After a successful check, `lastSuccess` matches the latest `lastAttempt` and `error` is empty. If the menu says **Using saved catalog**, the refresh failed and the previous catalog is still available.

## Check a packaged copy

Start with **Transcription → Models** in a fresh test profile. Choose **MuScriptor Medium** in the list. Download the model and open your own recording. With the network disconnected, choose **Transcribe**, review the result and export a MIDI file. Compare the credit in **About → Licenses → AI Models** with this catalog. If the worker is missing, refresh the catalog and use the model download control to restore it.

## Build the worker

Use Node.js 22+, Python 3.10+, Git, CMake 3.24+, Ninja and a C++23 toolchain. On Windows use the Visual Studio C++ desktop workload. The [MuScriptor source](native/transcriber) comes from [Auto MIDI Player](https://github.com/Jed556/AutoMidiPlayer) and includes the [license](native/transcriber/LICENSE) and [third-party notices](native/transcriber/NOTICE.txt). The build verifies source revisions and probes the binary without downloading weights.

```sh
npm run build:workers
```

This prepares a host ZIP under `dist/workers/`. Add `-- --offline` to reuse verified sources under `target/`. For the Windows and Linux release settings use `-- --gpu --variants` with the Vulkan SDK and Clang toolchain from [the release workflow](.github/workflows/release.yml). The macOS build uses Metal on Apple silicon.

Each ZIP holds a standalone `worker.exe` on Windows or `worker` elsewhere and a `NOTICE.txt` file. The release workflow builds one ZIP for each of Windows x64, Linux x64 and macOS x64 and arm64. The manifest lists the URL, byte count and SHA-256 of each ZIP and the size, SHA-256 and Ed25519 signature of its worker.

To create a signing key explicitly, run `node scripts/create-signing-key.mjs` in a private directory using the absolute script path. Keep `.amp-model-signing.pem` offline and configure its full PEM as the protected `AMP_MODEL_SIGNING_KEY` release secret. Supply the single-line value in `.amp-model-signing.pub` to the AMP build in `AMP_MODEL_PUBLIC_KEYS` alongside any other trusted public keys, separated by commas. Never check in or distribute the private key. Release builds expose the secret only to the final packaging step. For a local check with a separate test key, set `AMP_MODEL_SIGNING_KEY` for `npm run build -- --workers` to include the host packages, or use `--release` for all four targets.

## Prepare a catalog

Use Node.js 22 or newer and Python 3.10 or newer. From this repository run

```sh
npm ci --ignore-scripts
npm test
npm run build
npm run validate
```

Edit `catalog.json`. The build writes `dist/manifest.json` with the version from `package.json` and prints a link for each model. Release notes include the same links using the publishing repository. Generated files stay out of Git. Validate a different catalog with `npm run validate -- /path/to/manifest.json`. Validation checks `manifest.schema.json` and rules such as unique file names, valid default selection and HTTPS links. Local builds and tests do not fetch model weights.

A catalog version is independent of the template version, schema, protocol and each model's revision. Keep a model's ID, revision, byte count and SHA-256 stable when editing display text. Changing the release tag alone must not force another weights download. Keep model IDs unique and use a plain file name without directory components.

For an external model, supply a complete HTTPS `downloadUrl` pinned to a specific revision, `bytes` and the lowercase SHA-256. For an attachment, put the file in `assets/`, set `releaseAsset` to true, and omit those three fields. The build calculates them and uses the tagged release download URL. Set `GITHUB_REPOSITORY=owner/repository` for a local build under a different GitHub name. Each [GitHub release attachment](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) must be under 2 GiB. Use an external URL for larger models.

The offline build writes a catalog without worker packages for validation and bundling. Publication requires every native engine package. The companion [amp-model-template](https://github.com/Jed556/amp-model-template) repository documents the native, local and hosted provider interfaces. Include the license, attribution and notice link for each model and declare only capabilities the engine supports.

## Version and release

1. Push to `main` to run validation and the Discovery-style version bumper. Breaking changes, features and fixes advance the major, minor and patch numbers respectively. The bumper updates the package and lockfile per commit, skips bot and skip-CI commits, and pushes amended history using an explicit lease. Preview with `npm run bump -- <before-sha> <after-sha>`.
2. Configure the repository-scoped GitHub App using the `VERSION_BUMP_APP_ID` and `VERSION_BUMP_APP_SLUG` variables and the `VERSION_BUMP_APP_PRIVATE_KEY` secret. The App needs permission to update contents and workflows, and to amend the branch. The bumper does not publish releases.
3. Wait for the final versioned commit. Run the release workflow on `main` with **publish** enabled, or push its matching `vX.Y.Z` tag. A default manual run only validates. Branch pushes and bot updates never publish. Existing tags must point to the checked-out commit.
4. The publish job checks all four worker ZIPs, signs their metadata and verifies the external model bytes. It creates a GitHub draft with `manifest.json` and the ZIPs, then downloads and checks every draft asset before publishing. A failed draft check leaves the draft unpublished. Previous releases are never replaced.
