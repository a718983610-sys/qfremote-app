#!/usr/bin/env bash
# Candidate-only packaging. Do not install or launch any Windows executable.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
[[ $# == 1 && $1 == /* && ! -e "$1" ]] || { echo 'Supply a new absolute output directory' >&2; exit 2; }
out=$1
temp="$(mktemp -d)"
trap 'rm -rf -- "$temp"' EXIT
revision="$(git -C "$root" rev-parse --verify 'HEAD^{commit}')"
node "$root/tools/stage-qfcore-only.cjs" "$temp/app" "$revision"
mkdir "$temp/build-assets"
node - "$root" "$temp" "$out" "$revision" <<'NODE'
const [root,tmp,output,revision]=process.argv.slice(2);
const fs=require('node:fs'),path=require('node:path');
const {committedWindowsInputs}=require(path.join(root,'tools/stage-qfcore-only.cjs'));
const readBytes=committedWindowsInputs(root,revision);
const read=n=>JSON.parse(readBytes(n));
fs.writeFileSync(path.join(tmp,'build-assets/icon.ico'),readBytes('build/icon.ico'),{flag:'wx'});
const source=read('package.json'), lock=read('package-lock.json');
const electronVersion=lock.packages['node_modules/electron'].version;
if(!/^\d+\.\d+\.\d+$/.test(electronVersion))throw Error('missing locked Electron version');
const config={appId:source.build.appId,electronVersion,asar:true,npmRebuild:false,
  directories:{buildResources:path.join(tmp,'build-assets'),output},
  win:{icon:path.join(tmp,'build-assets','icon.ico')},forceCodeSigning:false};
fs.writeFileSync(path.join(tmp,'builder-config.json'),JSON.stringify(config));
NODE
CSC_IDENTITY_AUTO_DISCOVERY=false "$root/node_modules/.bin/electron-builder" \
  --projectDir "$temp/app" --config "$temp/builder-config.json" --win --dir --x64
node "$root/tools/check-qfcore-win-payload.cjs" "$temp/app" "$out/win-unpacked"
