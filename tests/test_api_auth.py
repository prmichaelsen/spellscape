"""
Static-analysis guard: every fetch() call to API_BASE + '/api/...' in
app.js must go through apiCall(), not via raw fetch().

Why: iOS Safari's ITP blocks cross-site cookies, so raw fetch() with only
credentials:'include' cannot authenticate the request.  apiCall() adds
'Authorization: Bearer <token>' from localStorage, which works on iOS.

If this test fails, switch the offending call from:
    fetch(API_BASE + '/api/...', { credentials: 'include', ... })
to:
    apiCall('/api/...', { method: '...', body: { ... } })

The legitimate fetch(API_BASE + path) inside apiCall() itself is excluded
from the check.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_api_auth.py -v
"""

import os
import re

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_JS = os.path.join(REPO_ROOT, 'app.js')


def test_no_raw_fetch_to_api_base():
    """Guard: all /api/ calls must go through apiCall(), not raw fetch().

    Catches regressions where someone adds a direct:
        fetch(API_BASE + '/api/...')
    outside the apiCall() helper.  Those calls skip the Authorization header
    and silently fail on iOS Safari (ITP blocks the session cookie).
    """
    with open(APP_JS, 'r') as f:
        lines = f.readlines()

    offenders = []
    for i, line in enumerate(lines, 1):
        stripped = line.strip()
        # Allow: the one legitimate raw fetch inside apiCall() itself —
        # it uses `path` as a variable, not a string literal starting '/api/'.
        if re.search(r'fetch\(API_BASE\s*\+\s*path\b', stripped):
            continue
        # Flag: fetch(API_BASE + '/api/   or   fetch(API_BASE + "/api/
        if re.search(r'fetch\(API_BASE\s*\+\s*[\'\"]/api/', stripped):
            offenders.append(f'  line {i}: {stripped}')

    assert not offenders, (
        'Raw fetch() to /api/ paths found outside apiCall() in app.js.\n'
        'Use apiCall() so Authorization: Bearer is sent on iOS (ITP blocks cookies):\n'
        + '\n'.join(offenders)
    )
