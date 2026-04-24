# Release Guide

This repository uses a simple Git + semantic versioning workflow.

## Version Source of Truth

- Repository version: [`VERSION`](/Users/huge/Projects/HuaweiDriveApp/VERSION)
- App version: [`Info.plist`](/Users/huge/Projects/HuaweiDriveApp/Info.plist)
- Script/runtime version: [`HuaweiDrive/Resources/scripts/package.json`](/Users/huge/Projects/HuaweiDriveApp/HuaweiDrive/Resources/scripts/package.json)

Keep these versions aligned. Use the provided bump script instead of editing them manually.

## Release Steps

1. Update version:

   ```bash
   ./scripts/bump_version.sh 1.2.1
   ```

2. Update [`CHANGELOG.md`](/Users/huge/Projects/HuaweiDriveApp/CHANGELOG.md)

3. Run verification:

   ```bash
   swift test
   node --test HuaweiDrive/Resources/scripts/test/*.test.js
   ```

4. Build and package:

   ```bash
   ./scripts/package_app.sh
   ```

5. Commit:

   ```bash
   git add .
   git commit -m "Release v1.2.1"
   ```

6. Tag:

   ```bash
   git tag -a v1.2.1 -m "Release v1.2.1"
   ```

7. Push:

   ```bash
   git push origin main
   git push origin v1.2.1
   ```

8. Publish GitHub Release and upload the packaged zip.

## Rollback

### Roll back code to a prior release

```bash
git checkout v1.2.0
```

### Roll back current branch by revert

```bash
git revert <commit>
```

### Rebuild an older app version

```bash
git checkout v1.2.0
./scripts/package_app.sh
```

## Repository Rules

- Do not commit `.build`, `dist`, `.cache`, local databases, or token files.
- Prefer one logical change per commit.
- Create a tag for every release version that is shipped to users.
- Update `CHANGELOG.md` before creating a release tag.

## GitHub Publishing Notes

- Keep README installation steps synchronized with the latest release process.
- Publish macOS app bundles as zipped artifacts, not raw `.app` folders.
- If OAuth credentials or API configuration become sensitive, externalize them before public release.
