# MuScriptor models for Auto MIDI Player

This catalog provides MuScriptor Small, Medium and Large for Auto MIDI Player. The release manifest links to the original [MuScriptor GGUF repository](https://huggingface.co/DamRsn/muscriptor-gguf/tree/d7045f94e8b19427f4ff9542975035e66596e51c/v1) at the revision used by [NeuralNote](https://github.com/DamRsn/NeuralNote/blob/v2.2.1/Lib/Model/ModelManifest.h).

| Model | Size in bytes | File |
| --- | ---: | --- |
| MuScriptor Small | 209,425,152 | `muscriptor-small-f16.gguf` |
| MuScriptor Medium (default) | 618,442,496 | `muscriptor-medium-f16.gguf` |
| MuScriptor Large | 2,739,142,176 | `muscriptor-large-f16.gguf` |

The [notice](NOTICE.md) and [CC BY-NC 4.0 terms](WEIGHTS-LICENSE.txt) apply to the weights. MuScriptor is by Mirelo and Kyutai. Damien Ronssin converted the weights to GGUF with float16 precision.

The [latest stable manifest](https://github.com/Jed556/amp-model-muscriptor/releases/latest/download/manifest.json) lists the three MuScriptor models. For an offline test, place the verified weight file beside the locally generated `manifest.json`. Select an alternate location with `amp-convert --catalog <path-to-manifest.json>`.

## Check the live catalog

Open **Transcription → Models → Refresh now** in [Auto MIDI Player](https://github.com/Jed556/AutoMidiPlayer). This fetches the release manifest without downloading any model weights. AMP checks for updates according to your model catalog refresh setting.

AMP includes an offline copy of the catalog. To confirm a live fetch, open the Models folder from Settings and inspect `last-check.json` beside the MuScriptor manifest. After a successful check, `lastSuccess` matches the latest `lastAttempt` and `error` is empty. If the menu says **Using saved catalog**, the refresh failed and the previous catalog is still available.

## Check a packaged copy

Start with **Transcription → Models** in a fresh test profile. Check that MuScriptor Medium is selected and no weights are installed. Download just one model and open your own recording. With the network disconnected, choose **Transcribe**, review the result and export a MIDI file. Compare the model credit in **About → Licenses → AI Models** with this catalog. A missing or stale manifest is different from a missing worker. Reinstall the desktop package if the worker is missing. Do not place executables in the Models folder.

## Prepare a catalog

Use Node.js 22 or newer. From this repository run

```sh
npm ci --ignore-scripts
npm test
npm run build
npm run validate
```

Edit `catalog.json`. The build writes `dist/manifest.json` with the catalog version from `package.json`. Generated files stay out of Git. Validate a different catalog with `npm run validate -- /path/to/manifest.json`. Validation checks `manifest.schema.json` and rules such as unique file names, valid default selection and HTTPS links. Local builds and tests do not fetch model weights.

A catalog version is independent of the template version, schema, protocol and each model's revision. Keep a model's ID, revision, byte count and SHA-256 stable when editing display text. Changing the release tag alone must not force another weights download. Keep model IDs unique and use a plain file name without directory components.

For an external model, supply a complete HTTPS `downloadUrl` pinned to a specific revision, `bytes` and the lowercase SHA-256. For an attachment, put the file in `assets/`, set `releaseAsset` to true, and omit those three fields. The build calculates them and uses the tagged release download URL. Set `GITHUB_REPOSITORY=owner/repository` for a local build under a different GitHub name. Each [GitHub release attachment](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) must be under 2 GiB. Use an external URL for larger models.

Include the license, attribution and notice link for each entry. Declare the capabilities of the corresponding engine integration. Only enable features it can support. A catalog cannot install executable code or specify a shell command. AMP's first offline worker accepts MuScriptor GGUF files. The companion [amp-model-template](https://github.com/Jed556/amp-model-template) repository documents local files and API providers. AMP treats a linked copy of this catalog as a separate local add-on.

## Version and release

1. Push to `main` to run validation and the Discovery-style version bumper. Breaking changes, features and fixes advance the major, minor and patch numbers respectively. The bumper updates the package and lockfile per commit, skips bot and skip-CI commits, and pushes amended history using an explicit lease. Preview with `npm run bump -- <before-sha> <after-sha>`.
2. Configure the repository-scoped GitHub App using the `VERSION_BUMP_APP_ID` and `VERSION_BUMP_APP_SLUG` variables and the `VERSION_BUMP_APP_PRIVATE_KEY` secret. The App needs permission to update contents and workflows, and to amend the branch. The bumper does not publish releases.
3. Wait for the final versioned commit. Run the release workflow on `main` with **publish** enabled, or push its matching `vX.Y.Z` tag. A default manual run only validates. Branch pushes and bot updates never publish. Existing tags must point to the checked-out commit.
4. The publish job builds from that commit, streams the exact model bytes to verify the expected hash and size, creates a GitHub draft with `manifest.json` and any attachments, then downloads and checks every draft asset before publishing. A failed draft check leaves the draft unpublished. Previous releases are never replaced.
