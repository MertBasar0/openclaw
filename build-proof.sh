#!/usr/bin/env bash
set -euo pipefail
mkdir -p /work/home /work/candidate
git -C /work/candidate init -q
git -C /work/candidate fetch --no-tags --depth=1 https://github.com/openclaw/openclaw.git   456839f1a19873795f5114418743fe0a4dceff66
git -C /work/candidate checkout --detach FETCH_HEAD
test "$(git -C /work/candidate rev-parse HEAD)" = 456839f1a19873795f5114418743fe0a4dceff66
git -C /work/candidate cat-file commit HEAD | grep -q '^parent c071b936d6f2d548d6ae455db0291e9e95e7d6f4$'
git -C /work/candidate cat-file commit HEAD | grep -q '^parent 76af28f735b5a86b1e6b54a4ead037cbf43c0b32$'
npm install --prefix /work/stable --no-fund --no-audit --ignore-scripts openclaw@2026.12.5
npm install --prefix /work/tools --no-fund --no-audit --ignore-scripts pnpm@12.15.0
node /work/stable/node_modules/openclaw/openclaw.mjs --version | tee /work/versions.txt
cd /work/candidate
export PATH="/work/tools/node_modules/.bin:$PATH"
pnpm install --frozen-lockfile --store-dir /work/pnpm-store
pnpm build:runtime
node dist/index.js --version | tee -a /work/versions.txt
git rev-parse HEAD | tee -a /work/versions.txt
