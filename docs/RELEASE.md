# Release Guide

This repository uses a simple Git + semantic versioning workflow.

## Version Source of Truth

- Repository version: [`VERSION`](../VERSION)
- App version: [`Info.plist`](../Info.plist)
- Script/runtime version: [`HuaweiDrive/Resources/scripts/package.json`](../HuaweiDrive/Resources/scripts/package.json)

Keep these versions aligned. Use the provided bump script instead of editing them manually.

## Release Steps

1. Update version:

   ```bash
   ./scripts/bump_version.sh 1.2.1
   ```

2. Update [`CHANGELOG.md`](../CHANGELOG.md)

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

### Roll back current branch by revert

```bash
git revert <commit>
```

### Rebuild an older app version without changing the current worktree

```bash
mkdir -p /tmp/HuaweiDrive-v1.2.0
git archive v1.2.0 | tar -x -C /tmp/HuaweiDrive-v1.2.0
cd /tmp/HuaweiDrive-v1.2.0
./scripts/package_app.sh
```

## Repository Rules

- Do not commit `.build`, `dist`, `.cache`, local databases, or token files.
- Prefer one logical change per commit.
- Create a tag for every release version that is shipped to users.
- Update `CHANGELOG.md` before creating a release tag.
- Keep safe mode enabled by default unless the release intentionally changes deletion behavior.

## GitHub Publishing Notes

- Keep README installation steps synchronized with the latest release process.
- Publish macOS app bundles as zipped artifacts, not raw `.app` folders.
- If OAuth credentials or API configuration become sensitive, externalize them before public release.

## OAuth Credentials

Do not commit OAuth secrets. Provide the client secret via `HUAWEI_DRIVE_CLIENT_SECRET`, or create a local runtime file at `~/Library/Application Support/HuaweiDrive/credentials.json`:

```json
{
  "clientSecret": "your-client-secret"
}
```

## Runtime Notes

- The Node sync engine stores local state in `.hw-drive-state.json`; it does not require native SQLite modules or node-gyp.
- Multiple local sync roots are stored in `config.json` as `syncRoots`; legacy `localDir`/`remoteFolder` configs are still accepted.
- `safeMode: true` means upload-only deletion safety. Set it to `false` only when mirror deletion is explicitly desired.
