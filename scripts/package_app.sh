#!/bin/zsh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="${ROOT_DIR}/.build/arm64-apple-macosx/release"
DIST_DIR="${ROOT_DIR}/dist"
INFO_PLIST="${ROOT_DIR}/Info.plist"
RESOURCES_DIR="${ROOT_DIR}/HuaweiDrive/Resources"
INSTALL_DIR="${1:-/Applications}"
VERSION_FILE="${ROOT_DIR}/VERSION"
PACKAGE_JSON="${ROOT_DIR}/HuaweiDrive/Resources/scripts/package.json"

APP_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "${INFO_PLIST}")"
APP_DISPLAY_NAME="$(
  /usr/libexec/PlistBuddy -c 'Print :CFBundleDisplayName' "${INFO_PLIST}" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c 'Print :CFBundleName' "${INFO_PLIST}"
)"
APP_BUNDLE_NAME="${APP_DISPLAY_NAME}.app"
STAGE_APP="${DIST_DIR}/${APP_BUNDLE_NAME}"
INSTALL_APP="${INSTALL_DIR}/${APP_BUNDLE_NAME}"
LEGACY_INSTALL_APP="${INSTALL_DIR}/${APP_NAME}.app"
EXECUTABLE_PATH="${BUILD_DIR}/${APP_NAME}"

if [[ ! -f "${INFO_PLIST}" ]]; then
  echo "Missing Info.plist at ${INFO_PLIST}" >&2
  exit 1
fi

if [[ ! -d "${RESOURCES_DIR}" ]]; then
  echo "Missing resources at ${RESOURCES_DIR}" >&2
  exit 1
fi

if [[ ! -f "${VERSION_FILE}" ]]; then
  echo "Missing VERSION file at ${VERSION_FILE}" >&2
  exit 1
fi

REPO_VERSION="$(tr -d '\n' < "${VERSION_FILE}")"
APP_VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "${INFO_PLIST}")"
SCRIPT_VERSION="$(node --input-type=module -e 'import fs from "fs"; const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(data.version);' "${PACKAGE_JSON}")"

if [[ "${REPO_VERSION}" != "${APP_VERSION}" || "${REPO_VERSION}" != "${SCRIPT_VERSION}" ]]; then
  echo "Version mismatch detected:" >&2
  echo "  VERSION=${REPO_VERSION}" >&2
  echo "  Info.plist=${APP_VERSION}" >&2
  echo "  package.json=${SCRIPT_VERSION}" >&2
  echo "Run ./scripts/bump_version.sh <version> first." >&2
  exit 1
fi

mkdir -p "${ROOT_DIR}/.cache/clang/ModuleCache"

echo "Building ${APP_NAME} (release)..."
cd "${ROOT_DIR}"
swift build -c release \
  -Xswiftc -module-cache-path \
  -Xswiftc "${ROOT_DIR}/.cache/clang/ModuleCache"

if [[ ! -x "${EXECUTABLE_PATH}" ]]; then
  echo "Missing release executable at ${EXECUTABLE_PATH}" >&2
  exit 1
fi

echo "Packaging ${APP_BUNDLE_NAME}..."
rm -rf "${STAGE_APP}"
mkdir -p "${STAGE_APP}/Contents/MacOS" "${STAGE_APP}/Contents/Resources"

cp "${INFO_PLIST}" "${STAGE_APP}/Contents/Info.plist"
cp "${EXECUTABLE_PATH}" "${STAGE_APP}/Contents/MacOS/${APP_NAME}"
chmod +x "${STAGE_APP}/Contents/MacOS/${APP_NAME}"
ditto "${RESOURCES_DIR}" "${STAGE_APP}/Contents/Resources"

echo "Codesigning ${APP_BUNDLE_NAME}..."
codesign --force --deep --sign - "${STAGE_APP}"

echo "Installing to ${INSTALL_APP}..."
mkdir -p "${INSTALL_DIR}"
if [[ "${LEGACY_INSTALL_APP}" != "${INSTALL_APP}" ]]; then
  rm -rf "${LEGACY_INSTALL_APP}"
fi
rm -rf "${INSTALL_APP}"
ditto "${STAGE_APP}" "${INSTALL_APP}"
codesign --force --deep --sign - "${INSTALL_APP}"

echo "Installed ${APP_BUNDLE_NAME} ${REPO_VERSION} to ${INSTALL_APP}"
