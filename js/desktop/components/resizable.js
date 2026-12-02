/**
 * ResizablePanel — a right-side panel whose left edge is draggable.
 *
 * Usage:
 *   const panel = new ResizablePanel({ key: 'chat', defaultWidth: 360 });
 *   panel.setContent(el);
 *   container.appendChild(panel.el);
 *
 * Rules (per directive):
 *  - Min width: 280px
 *  - Max width: 50% of viewport
 *  - Keyboard: focusable handle, Left/Right arrows step 16px
 *  - Double-click handle: reset to defaultWidth
 *  - Width persisted per key in localStorage
 *  - cursor: col-resize on handle, 8px hit area, hover highlight
 *
 * @module desktop/components/resizable
 */

'use strict';

export class ResizablePanel {
  /**
   * @param {{ key: string, defaultWidth?: number, minWidth?: number }} opts
   */
  constructor({ key, defaultWidth = 360, minWidth = 280 }) {
    this.key          = key;
    this.defaultWidth = defaultWidth;
    this.minWidth     = minWidth;

    this._width = this._loadWidth();
    this._build();
  }

  // ── Private ────────────────────────────────────────────────────────────────

  _loadWidth() {
    try {
      const v = localStorage.getItem(`spellscape-panel-width-${this.key}`);
      if (v) {
        const n = parseInt(v, 10);
        if (!isNaN(n) && n >= this.minWidth) return n;
      }
    } catch { /* private browsing */ }
    return this.defaultWidth;
  }

  _saveWidth(w) {
    try {
      localStorage.setItem(`spellscape-panel-width-${this.key}`, String(w));
    } catch { /* ignore */ }
  }

  _maxWidth() {
    return Math.floor(window.innerWidth * 0.5);
  }

  _clamp(w) {
    return Math.max(this.minWidth, Math.min(this._maxWidth(), w));
  }

  _applyWidth(w) {
    this._width = this._clamp(w);
    this.el.style.width = `${this._width}px`;
  }

  _build() {
    // Wrapper
    this.el = document.createElement('div');
    this.el.className = 'resizable-panel';
    this.el.style.width = `${this._width}px`;

    // Drag handle (left edge)
    this.handle = document.createElement('div');
    this.handle.className = 'resizable-handle';
    this.handle.setAttribute('role', 'separator');
    this.handle.setAttribute('aria-label', 'Resize panel');
    this.handle.setAttribute('aria-orientation', 'vertical');
    this.handle.setAttribute('tabindex', '0');

    // Content slot
    this.content = document.createElement('div');
    this.content.className = 'resizable-content';

    this.el.append(this.handle, this.content);

    this._bindDrag();
    this._bindKeyboard();
  }

  _bindDrag() {
    let startX   = 0;
    let startW   = 0;
    let dragging = false;

    const onMove = (e) => {
      if (!dragging) return;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const delta   = startX - clientX; // dragging left edge leftward widens
      this._applyWidth(startW + delta);
    };

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      this._saveWidth(this._width);
      document.body.style.cursor      = '';
      document.body.style.userSelect  = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup',   onUp);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend',  onUp);
    };

    this.handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      startX   = e.clientX;
      startW   = this._width;
      dragging = true;
      document.body.style.cursor     = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });

    this.handle.addEventListener('touchstart', (e) => {
      startX   = e.touches[0].clientX;
      startW   = this._width;
      dragging = true;
      document.addEventListener('touchmove', onMove, { passive: true });
      document.addEventListener('touchend',  onUp);
    }, { passive: true });

    // Double-click resets width
    this.handle.addEventListener('dblclick', () => {
      this._applyWidth(this.defaultWidth);
      this._saveWidth(this._width);
    });
  }

  _bindKeyboard() {
    this.handle.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this._applyWidth(this._width + 16); // ← wider (left edge moves left)
        this._saveWidth(this._width);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this._applyWidth(this._width - 16); // → narrower
        this._saveWidth(this._width);
      }
    });
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /** Replace the panel's inner content element. */
  setContent(el) {
    this.content.innerHTML = '';
    if (el) this.content.appendChild(el);
  }

  /** Show or hide the whole panel. */
  setVisible(visible) {
    this.el.hidden = !visible;
  }

  get visible() {
    return !this.el.hidden;
  }

  /** Current width in pixels. */
  get width() {
    return this._width;
  }
}
