/**
 * Spellscape entry point.
 *
 * Detects viewport at startup:
 *  - >= 1024px  → DesktopShell (ES modules)
 *  - <  1024px  → MobileShell  (existing app.js, already loaded via <script> in index.html)
 *
 * Re-evaluates on resize across the 1024px breakpoint and reloads.
 *
 * @module main
 */

'use strict';

const DESKTOP_BREAKPOINT = 1024;
const mq = window.matchMedia(`(min-width: ${DESKTOP_BREAKPOINT}px)`);

function isDesktop() {
  return mq.matches;
}

async function boot() {
  if (isDesktop()) {
    // Load and mount desktop shell
    const { mount } = await import('./desktop/shell.js');
    await mount();
  } else {
    // Mobile: app.js is already loaded as a plain <script> tag in index.html
    // and runs itself on DOMContentLoaded.  Nothing to do here except ensure
    // #mobileShell is visible.
    const mob = document.getElementById('mobileShell');
    if (mob) mob.hidden = false;
  }
}

// Listen for breakpoint crossing and reload
mq.addEventListener('change', () => {
  window.location.reload();
});

// Wait for DOM then boot
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
