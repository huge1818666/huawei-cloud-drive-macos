# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog, and this project follows Semantic Versioning.

## [Unreleased]

## [1.2.8] - 2026-06-30

### Added

- Added proactive Huawei Drive token refresh and single reauthorization flow for expired sessions.
- Added default ignore rules for generated dependency, build, cache, virtualenv, and Python bytecode paths.
- Added clearer upload error details including HTTP status and Huawei API code/message.

### Changed

- Improved watch-mode recovery so authorization expiry stops syncing cleanly and resumes after successful login.
- Improved failed-upload UI handling so later success or cloud-current skips clear stale errors for the same path.

### Fixed

- Fixed repeated login-failure noise after a successful reauthorization.
- Fixed duplicate authorization windows when reauthorizing from settings.
- Fixed reauth errors being logged as ordinary upload failures instead of surfacing as an auth-expired state.

## [1.2.5] - 2026-06-20

### Changed

- Increased large-upload confirmation retries to reduce false upload failures while Huawei Drive finishes committing a file.

## [1.2.4] - 2026-06-20

### Added

- Added a macOS login-item setting so Huawei Drive can open automatically after user login.

## [1.2.3] - 2026-06-20

### Fixed

- Fixed watch retry cancellation so "停止监听" also cancels delayed restarts after a crash.
- Fixed multi-root sync so one failed local root no longer blocks the remaining roots.
- Fixed rename-with-content-change handling to avoid deleting the old cloud copy before the new file uploads.
- Fixed directory tracking so mirror deletion only removes cloud directories recorded by this app.
- Added protection against bulk cloud deletion when a mirror root is unexpectedly empty.
- Hardened streaming process output and runtime readiness checks.
- Made release packaging use SwiftPM's actual release binary path instead of an arm64-only build directory.

## [1.2.2] - 2026-06-20

### Added

- Added multiple local sync roots through the macOS settings UI and `syncRoots` configuration.
- Added CLI support for adding/removing sync roots with `node hw-drive.js config --add-root` and `--remove-root`.
- Added safe mode, enabled by default, to skip remote deletions unless mirror deletion is explicitly enabled.
- Added retry and timeout handling for Huawei Drive HTTP requests.
- Added in-app Huawei account authorization with WKWebView.

### Changed

- Reduced upload concurrency to improve Huawei Drive resumable upload stability.
- Replaced native `better-sqlite3` state storage with a pure JavaScript JSON state file.
- Moved sync engine runtime preparation off the main UI path.
- Expanded Node.js/npm lookup to include common nvm, fnm, asdf, and Volta locations.
- Replaced the app's Terminal-based authorization entry with an embedded web authorization sheet.

### Fixed

- Fixed unhandled `write EPIPE` upload socket errors that could crash the sync process.
- Fixed delayed Huawei Drive upload commits being reported as failures after the file had already reached the cloud.
- Fixed failed remote delete/rename operations being reported as successful.
- Fixed watch rename detection so delete-plus-create is not mistaken for a rename with different contents.
- Fixed one-shot script command failures being treated as successful output.

## [1.2.0] - 2026-04-25

### Added

- Added `VERSION` as the single repository release version source.
- Added `CHANGELOG.md` for release history tracking.
- Added [`docs/RELEASE.md`](docs/RELEASE.md) to document release, tagging, GitHub publishing, and rollback workflow.
- Added [`scripts/bump_version.sh`](scripts/bump_version.sh) to update repository and app versions in one place.
- Added Swift and Node tests for runtime/config/version-sensitive behaviors.

### Changed

- Standardized repository layout for future GitHub publishing and version rollback.
- Unified app-side and repository-side version management.
- Updated packaging script to validate version consistency before building.
- Expanded project documentation for installation, development, release, and rollback.

### Fixed

- Fixed Huawei Drive upload failures for filenames containing `:`.
- Improved menu bar status icon consistency and app bundle naming.

## [1.1.4] - 2026-04-20

### Changed

- Renamed the packaged app to `华为云盘.app`.
- Polished menu bar visuals and packaging output naming.

### Fixed

- Normalized problematic remote filenames during upload.
