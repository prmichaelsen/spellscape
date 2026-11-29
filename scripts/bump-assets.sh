#!/usr/bin/env bash
# bump-assets.sh — update ?v= query strings in index.html and CACHE_NAME in sw.js
# to the current HEAD short hash. Run after staging code, before final commit.
set -euo pipefail
HASH=$(git rev-parse --short HEAD)
# index.html: replace existing ?v=... or bare href/src with versioned forms
sed -i "s|href=\"styles\.css\"|href=\"styles.css?v=${HASH}\"|g"  index.html
sed -i "s|href=\"styles\.css?v=[^\"]*\"|href=\"styles.css?v=${HASH}\"|g" index.html
sed -i "s|src=\"app\.js\"|src=\"app.js?v=${HASH}\"|g"            index.html
sed -i "s|src=\"app\.js?v=[^\"]*\"|src=\"app.js?v=${HASH}\"|g"  index.html
# sw.js: replace cache name version
sed -i "s|'spellscape-v[^']*'|'spellscape-v${HASH}'|g" sw.js
echo "Bumped to ${HASH}"
echo "  styles.css?v=${HASH}"
echo "  app.js?v=${HASH}"
echo "  sw.js CACHE_NAME → spellscape-v${HASH}"
