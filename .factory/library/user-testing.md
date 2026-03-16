## Security Fixes User Testing Notes

- Milestone: `security-fixes`
- Surface used for validation: `repo-cli-validation`
- This workspace is a desktop app repository; for this milestone the user-visible risk is validated through real repo-level workflows (`cargo test`, `cargo check`, `pnpm build`) plus targeted source inspection tied to the validation contract.
- No long-running services are required for this milestone.
- Allowed port usage remains `1420` only; no extra services should be started.

## Core Fixes User Testing Notes

- Milestone: `core-fixes`
- Surface used for validation: `repo-cli-validation`
- This milestone still validates through the real repo-level user surface: running the project's actual build/check commands and inspecting the shipped source files that drive the desktop UI and Tauri backend.
- At the time of the core-fixes validation there was no repo-local `.factory/services.yaml`, and `package.json` did not yet expose `test`/`lint`, so that round relied on `pnpm build`, `cargo check`, and targeted source inspection tied to the validation contract.

## Current Workspace State (post code-quality)

- Repo-local `.factory/services.yaml` now exists and defines `build`, `test`, `lint`, and `rust-check` commands.
- `package.json` now exposes `build`, `test`, and `lint` scripts.
- Repo-local `.factory/init.sh` is still absent in this workspace.
- No long-running services are required for validation; allowed port usage remains `1420` only.

## Code Quality User Testing Notes

- Milestone: `code-quality`
- Surface used for validation: `repo-cli-validation`
- This round validates the shipped repo workflow through the real command surface: `pnpm build`, `pnpm test -- --run`, `pnpm lint`, `cargo check`, and `cargo test`, plus targeted inspection of the TypeScript pages/lib files and repo config files named in the validation contract.
- The documented pre-existing Rust warning in `src-tauri/src/commands/mod.rs:16` is non-blocking when `cargo check` / `cargo test` exit `0`; rely on exit codes plus captured output.

## Misc Cleanup 1 User Testing Notes

- Milestone: `misc-cleanup-1`
- The only completed implementation feature in this milestone, `misc-scrutiny-fixes-1`, has an empty `fulfills` array, so this round has no validation-contract assertions to test through a user-facing flow.
- No extra services, seed data, or browser/TUI surfaces are required beyond the existing repo-cli-validation guidance.

## Setup

- Working tree should stay on `D:\TauriCode\clawKeeper`.
- Rust commands run from `D:\TauriCode\clawKeeper\src-tauri`.
- Frontend build runs from `D:\TauriCode\clawKeeper` with `pnpm build`.
- Evidence can be captured from command output and exact file/line references.
- On this Windows PowerShell setup, Rust warnings written to stderr may appear in logs as `System.Management.Automation.RemoteException`; rely on the command exit code plus the underlying cargo output, not the wrapper line itself.

## Validation Concurrency

### Surface: repo-cli-validation

- Max concurrent validators: `1`
- Reason: validators share one git working tree and one Rust target directory; concurrent `cargo` or `pnpm` runs can contend on build artifacts and make evidence harder to attribute.

## Flow Validator Guidance: repo-cli-validation

- Stay inside `D:\TauriCode\clawKeeper`.
- Do not start extra services or use ports other than `1420`.
- Prefer command execution and direct file inspection over synthetic mocks.
- Treat existing source, build outputs, and validator logs as the test surface for this milestone.
- If you run `cargo test`, `cargo check`, or `pnpm build`, record the exact command and outcome in the flow report.
- When targeting a single Rust test from PowerShell, prefer Cargo's substring filter (for example `cargo test concurrent_config_writes_preserve_both_changes -- --nocapture`) over `--exact`, because nested module paths can make exact-name filters miss the intended test.
- When checking assertions, cite concrete file paths and code locations.
- Do not modify application source code during validation.
