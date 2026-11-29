#!/usr/bin/env bash
# bump-assets.sh — update ?v= cache keys in index.html and CACHE_NAME in sw.js.
# Uses sha256 of each file's content (first 8 hex chars) so each file's cache
# key changes only when that file changes — independent of git history.
# Run after staging code, before final commit.
set -euo pipefail

JS_HASH=$(sha256sum app.js    | cut -c1-8)
CSS_HASH=$(sha256sum styles.css | cut -c1-8)

# index.html: replace any existing ?v=... or bare href/src with versioned forms
sed -i "s|href=\"styles\.css\"|href=\"styles.css?v=${CSS_HASH}\"|g"  index.html
sed -i "s|href=\"styles\.css?v=[^\"]*\"|href=\"styles.css?v=${CSS_HASH}\"|g" index.html
sed -i "s|src=\"app\.js\"|src=\"app.js?v=${JS_HASH}\"|g"             index.html
sed -i "s|src=\"app\.js?v=[^\"]*\"|src=\"app.js?v=${JS_HASH}\"|g"   index.html

# sw.js: replace cache name version
sed -i "s|'spellscape-v[^']*'|'spellscape-v${JS_HASH}'|g" sw.js

echo "Bumped cache keys:"
echo "  styles.css?v=${CSS_HASH}"
echo "  app.js?v=${JS_HASH}"
echo "  sw.js CACHE_NAME → spellscape-v${JS_HASH}"
