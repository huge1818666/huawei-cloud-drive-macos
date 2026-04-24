#!/bin/zsh
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <version>" >&2
  echo "Example: $0 1.2.1" >&2
  exit 1
fi

NEW_VERSION="$1"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION_FILE="${ROOT_DIR}/VERSION"
INFO_PLIST="${ROOT_DIR}/Info.plist"
PACKAGE_JSON="${ROOT_DIR}/HuaweiDrive/Resources/scripts/package.json"
PACKAGE_LOCK="${ROOT_DIR}/HuaweiDrive/Resources/scripts/package-lock.json"

if [[ ! "${NEW_VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Version must match semantic versioning format: X.Y.Z" >&2
  exit 1
fi

printf '%s\n' "${NEW_VERSION}" > "${VERSION_FILE}"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${NEW_VERSION}" "${INFO_PLIST}"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${NEW_VERSION}" "${INFO_PLIST}"

node --input-type=module -e '
  import fs from "fs";
  const [packageJsonPath, packageLockPath, version] = process.argv.slice(1);
  for (const targetPath of [packageJsonPath, packageLockPath]) {
    const data = JSON.parse(fs.readFileSync(targetPath, "utf8"));
    data.version = version;
    if (data.packages && data.packages[""]) {
      data.packages[""].version = version;
    }
    fs.writeFileSync(targetPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  }
' "${PACKAGE_JSON}" "${PACKAGE_LOCK}" "${NEW_VERSION}"

echo "Updated repository and app version to ${NEW_VERSION}"
