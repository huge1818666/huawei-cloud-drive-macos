# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog, and this project follows Semantic Versioning.

## [1.2.0] - 2026-04-25

### Added

- Added `VERSION` as the single repository release version source.
- Added `CHANGELOG.md` for release history tracking.
- Added [`docs/RELEASE.md`](/Users/huge/Projects/HuaweiDriveApp/docs/RELEASE.md) to document release, tagging, GitHub publishing, and rollback workflow.
- Added [`scripts/bump_version.sh`](/Users/huge/Projects/HuaweiDriveApp/scripts/bump_version.sh) to update repository and app versions in one place.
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

