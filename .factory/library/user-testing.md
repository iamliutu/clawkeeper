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
- No `.factory/services.yaml` is present and no long-running services are required for this milestone.
- `package.json` currently exposes `build` but not `test`/`lint`, so user testing for this round should rely on `pnpm build`, `cargo check`, and targeted source inspection tied to the validation contract.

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
