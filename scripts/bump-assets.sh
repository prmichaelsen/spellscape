#!/usr/bin/env bash
# bump-assets.sh — update ?v= cache keys in index.html and CACHE_NAME in sw.js.
# Uses sha256 of each file's content (first 8 hex chars) so each file's cache
# key changes only when that file changes — independent of git history.
# Run after staging code, before final commit.
set -euo pipefail

JS_HASH=$(sha256sum app.js    | cut -c1-8)
CSS_HASH=$(sha256sum styles.css | cut -c1-8)

# SW_HASH includes all JS files cached by the service worker so the cache
# name rotates whenever any cached module changes, not just app.js.
# This prevents browsers from serving stale ES-module files after a deploy.
SW_HASH=$(cat app.js \
              js/api.js \
              js/main.js \
              js/desktop/shell.js \
              js/desktop/views/account.js \
              js/desktop/views/deck.js \
              js/desktop/views/search.js \
              js/desktop/views/mydecks.js \
              js/desktop/views/community.js \
          2>/dev/null | sha256sum | cut -c1-8)

# index.html: replace any existing ?v=... or bare href/src with versioned forms
sed -i "s|href=\"styles\.css\"|href=\"styles.css?v=${CSS_HASH}\"|g"  index.html
sed -i "s|href=\"styles\.css?v=[^\"]*\"|href=\"styles.css?v=${CSS_HASH}\"|g" index.html
sed -i "s|src=\"app\.js\"|src=\"app.js?v=${JS_HASH}\"|g"             index.html
sed -i "s|src=\"app\.js?v=[^\"]*\"|src=\"app.js?v=${JS_HASH}\"|g"   index.html

# sw.js: replace cache name version (derived from ALL cached modules)
sed -i "s|'spellscape-v[^']*'|'spellscape-v${SW_HASH}'|g" sw.js

echo "Bumped cache keys:"
echo "  styles.css?v=${CSS_HASH}"
echo "  app.js?v=${JS_HASH}"
echo "  sw.js CACHE_NAME → spellscape-v${SW_HASH}"
