/**
 * Command line: shows the current prompt with clickable options, accepts
 * typed commands and values, keeps a scrollable history, and suggests
 * commands as you type.
 */
import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { showMenu } from './menu.js';
import { DraftingAids } from './aids.js';
import { SelectionBar } from './selectionbar.js';
import { Keypad, KEYPAD_KINDS } from './keypad.js';
import { PHONE_MEDIA } from './phone-tools.js';

const MAX_HISTORY = 400;

export class CommandLine {
  constructor(app) {
    this.app = app;
    this.typed = [];
    this.typedIndex = -1;
    this.suggestions = [];
    this.suggestIndex = -1;
    this.expanded = false;
    this._promptKind = null;

    this.history = h('div.cmd-history', { role: 'log', 'aria-live': 'polite', 'aria-label': 'Command history' });
    this.promptEl = h('span.cmd-prompt', { 'aria-live': 'polite' });
    this.optionsEl = h('span.cmd-options');
    this.input = h('input.cmd-input', {
      type: 'text',
      autocomplete: 'off',
      autocapitalize: 'off',
      spellcheck: 'false',
      'aria-label': 'Command',
      role: 'combobox',
      'aria-expanded': 'false',
      'aria-autocomplete': 'list',
      'aria-controls': 'cmd-suggest',
      enterkeyhint: 'enter',
      placeholder: 'Type a command',
    });
    this.suggestEl = h('ul.cmd-suggest', { id: 'cmd-suggest', role: 'listbox', 'aria-label': 'Command suggestions', hidden: true });
    this.menuBtn = h(
      'button.icon-btn.cmd-btn',
      { type: 'button', 'aria-label': 'Recent commands', 'aria-haspopup': 'menu', 'data-tip': 'Recent commands', onClick: (e) => this.recentMenu(e.currentTarget) },
      icon('terminal', 16),
    );
    this.expandBtn = h(
      'button.icon-btn.cmd-btn',
      { type: 'button', 'aria-label': 'Show command history', 'aria-expanded': 'false', 'data-tip': 'Command history', 'data-tip-keys': 'F2', onClick: () => this.toggleHistory() },
      icon('history', 16),
    );
    this.enterBtn = h('button.btn.sm.cmd-action', { type: 'button', onClick: () => this.submit() }, 'Enter');
    this.cancelBtn = h('button.btn.sm.ghost.cmd-action', { type: 'button', onClick: () => this.app.editor.cancel() }, 'Cancel');
    // Phone touch shell: drafting aids live in a panel off the command line instead of a strip over the drawing.
    this.aids = new DraftingAids(app);
    // Phone touch shell: numeric quick-entry keys above the command line during drawing prompts.
    this.keypad = new Keypad(app, this);
    // Phone touch shell: actions for the selected objects sit just above the command line.
    this.selbar = new SelectionBar(app);
    this.line = h(
      'div.cmd-line',
      this.menuBtn,
      h('div.cmd-main', h('div.cmd-text', this.promptEl, this.optionsEl), this.input),
      h('div.cmd-actions', this.cancelBtn, this.enterBtn),
      this.aids.button,
      this.expandBtn,
      this.aids.panel,
    );
    this.el = h('div.cmdline', { role: 'region', 'aria-label': 'Command line' }, this.suggestEl, this.history, this.keypad.el, this.selbar.el, this.line);
    this.el.classList.add('idle');
    this._bind();
    this._watchPhone();
    this.prompt(null);
    this.selbar.refresh();
  }

  /** Follow the touch-shell media query so the keypad appears or folds when the layout changes. */
  _watchPhone() {
    window.matchMedia?.(PHONE_MEDIA)?.addEventListener?.('change', () => this.refreshKeypad());
  }

  _bind() {
    const inp = this.input;
    inp.addEventListener('keydown', (e) => this._key(e));
    inp.addEventListener('input', () => {
      this._suggest();
      this.app.editor?.drawOverlay();
    });
    // While the command input itself has focus the on-screen letter keyboard is up:
    // the numeric tray steps aside (the classic interface and computers never show it).
    inp.addEventListener('focus', () => this.el.classList.add('typing'));
    inp.addEventListener('blur', () => this.el.classList.remove('typing'));
    // Text picked in the history stays selected until the next press elsewhere
    // (the canvas keeps the browser from clearing it), so Copy can tell text
    // that is meant to be copied from a selection left behind.
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.history.contains(e.target) && this.textSelected()) window.getSelection().removeAllRanges();
      },
      true,
    );
    // Later, so a click on a suggestion still lands; not when typing has refocused the line.
    inp.addEventListener('blur', () =>
      setTimeout(() => document.activeElement !== inp && this._hideSuggest(), 120),
    );
  }

  _key(e) {
    // Enter and Space belong to the input method while it composes (Space picks a candidate).
    if (e.isComposing || e.keyCode === 229) return;
    const ed = this.app.editor;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (this.suggestIndex >= 0 && !this.suggestEl.hidden) return this._pick(this.suggestIndex);
      this.submit();
    } else if (e.key === ' ' && ed.spaceSubmits && ed.request?.kind !== 'text') {
      e.preventDefault();
      if (this.suggestIndex >= 0 && !this.suggestEl.hidden) return this._pick(this.suggestIndex);
      this.submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!this.suggestEl.hidden) return this._hideSuggest();
      this.input.value = '';
      ed.cancel();
      this.app.focusCanvas();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      if (!this.suggestEl.hidden && this.suggestions.length) {
        this.suggestIndex = (this.suggestIndex + dir + this.suggestions.length) % this.suggestions.length;
        this._renderSuggest();
        return;
      }
      if (!this.typed.length) return;
      if (this.typedIndex < 0) this.typedIndex = this.typed.length;
      this.typedIndex = Math.max(0, Math.min(this.typed.length, this.typedIndex + dir));
      this.input.value = this.typed[this.typedIndex] ?? '';
    } else if (e.key === 'Tab' && !this.suggestEl.hidden && this.suggestions.length) {
      e.preventDefault();
      this.cycleSuggest(e.shiftKey ? -1 : 1);
    } else if (e.key === 'F2') {
      e.preventDefault();
      this.toggleHistory();
    } else if (e.key === 'Backspace' && !this.input.value && this.app.editor.request) {
      e.preventDefault();
    }
  }

  submit() {
    const text = this.input.value;
    // The in-place text box holds what is typed: Enter given here (the Enter
    // button, the phone command bar, Enter on the drawing) finishes it as its
    // Done button does.
    const box = this.app.editor.request?.kind === 'text' ? this.app.textEditor?.current : null;
    if (box && !text.trim()) return box.finish();
    this.input.value = '';
    this._hideSuggest();
    if (text.trim()) this._remember(text);
    this.typedIndex = -1;
    this.app.editor.submit(text);
    this.app.editor.drawOverlay();
  }

  /** Insert a typed character coming from the canvas. */
  type(ch) {
    this.input.focus({ preventScroll: true });
    this.input.value += ch;
    this._suggest();
    this.app.editor?.drawOverlay();
  }

  /** Phone Esc key: clear the input and cancel the running command. */
  escape() {
    this._hideSuggest();
    this.input.value = '';
    this.app.editor?.cancel();
    this.app.focusCanvas?.();
  }

  /** Phone Tab key: offer suggestions for what is typed, or move to the next one. */
  tab() {
    this.input.focus({ preventScroll: true });
    if (this.suggestEl.hidden) this._suggest();
    else this.cycleSuggest(1);
  }

  /** Move through the open suggestion list. */
  cycleSuggest(dir = 1) {
    if (this.suggestEl.hidden || !this.suggestions.length) return;
    this.suggestIndex = (this.suggestIndex + dir + this.suggestions.length) % this.suggestions.length;
    this._renderSuggest();
  }

  value() {
    return this.input.value;
  }

  setValue(v) {
    this.input.value = v;
  }

  /** Type text from the numeric keypad at the caret, leaving focus where it is. */
  insertText(text) {
    const inp = this.input;
    const start = inp.selectionStart ?? inp.value.length;
    const end = inp.selectionEnd ?? start;
    inp.value = inp.value.slice(0, start) + text + inp.value.slice(end);
    const caret = start + text.length;
    try {
      inp.setSelectionRange(caret, caret);
    } catch {
      /* inputs without a text selection (not the command input) */
    }
    this._suggest();
    this.app.editor?.drawOverlay();
  }

  /** Delete the character before the caret (or the selected text) from the numeric keypad. */
  backspace() {
    const inp = this.input;
    const start = inp.selectionStart ?? inp.value.length;
    const end = inp.selectionEnd ?? start;
    if (start === end && start === 0) return;
    const from = start === end ? start - 1 : start;
    inp.value = inp.value.slice(0, from) + inp.value.slice(end);
    try {
      inp.setSelectionRange(from, from);
    } catch {
      /* inputs without a text selection (not the command input) */
    }
    this._suggest();
    this.app.editor?.drawOverlay();
  }

  /** Whether text in the history is selected (for the browser's own Copy). */
  textSelected() {
    const sel = window.getSelection?.();
    return !!sel && !sel.isCollapsed && this.history.contains(sel.anchorNode) && String(sel) !== '';
  }

  /** Show the active prompt, or the idle state when text is null. */
  prompt(text, options = [], def) {
    clear(this.promptEl);
    clear(this.optionsEl);
    const busy = text != null;
    this._promptKind = busy ? (this.app.editor?.request?.kind ?? null) : null;
    this.el.classList.toggle('busy', busy);
    this.el.classList.toggle('idle', !busy);
    this.refreshKeypad();
    if (!busy) {
      this.input.placeholder = 'Type a command';
      return;
    }
    this.input.placeholder = '';
    this.promptEl.textContent = text;
    for (const o of options || []) {
      const isDef = def && (o.value === def || o.key === def);
      this.optionsEl.append(
        h(
          `button.cmd-opt${isDef ? '.default' : ''}`,
          {
            type: 'button',
            onClick: () => {
              this.input.value = o.key;
              this.submit();
            },
            'aria-label': `${o.label}${isDef ? ' (default)' : ''}`,
          },
          o.label,
        ),
      );
    }
  }

  /** Show the numeric quick-entry keypad while a drawing prompt takes a point, length, angle or number. */
  refreshKeypad() {
    const kind = this._promptKind;
    const show = !!kind && KEYPAD_KINDS.has(kind) && !this.app.cadUi && !!this.app.isPhoneShell?.();
    this.keypad.setVisible(show);
    this.el.classList.toggle('keypad-open', show);
    // The input is focused only because the letter keyboard was called up (to type
    // a command or a value): let it go when a numeric prompt starts so that keyboard
    // closes and the quick-entry tray can take over. Tapping the input brings it back.
    if (show && document.activeElement === this.input) this.input.blur();
  }

  log(text, kind = 'info') {
    const line = h(`div.cmd-log.${kind}`, text);
    this.history.append(line);
    while (this.history.childElementCount > MAX_HISTORY) this.history.firstChild.remove();
    this.history.scrollTop = this.history.scrollHeight;
    // Recent lines stay briefly visible above the collapsed command line.
    line.classList.add('fresh');
    setTimeout(() => line.classList.remove('fresh'), 6000);
  }

  toggleHistory(force) {
    this.expanded = force ?? !this.expanded;
    this.el.classList.toggle('expanded', this.expanded);
    this.expandBtn.setAttribute('aria-expanded', String(this.expanded));
    this.history.scrollTop = this.history.scrollHeight;
  }

  recentMenu(anchor) {
    const seen = [];
    for (let i = this.typed.length - 1; i >= 0 && seen.length < 10; i--) {
      const c = this.app.editor.find(this.typed[i]);
      if (c && !seen.includes(c)) seen.push(c);
    }
    const last = this.app.editor.lastCommand ? this.app.editor.find(this.app.editor.lastCommand) : null;
    if (last && !seen.includes(last)) seen.unshift(last);
    const items = seen.length ? seen.map((c) => ({ label: c.label, icon: c.icon, action: () => this.app.run(c.name) })) : [{ label: 'No recent commands', disabled: true }];
    showMenu(anchor, items, { label: 'Recent commands' });
  }

  _suggest() {
    const t = this.input.value.trim().toUpperCase();
    if (!t || this.app.editor.request || /[\d@#<,.-]/.test(t[0])) return this._hideSuggest();
    // A typed name or alias (C for CIRCLE) comes first, before longer names that start with it.
    const hit = this.app.commands.get(t);
    const seen = new Set(hit ? [hit] : []);
    const out = hit ? [{ c: hit, exact: true, alias: t !== hit.name ? t : null }] : [];
    for (const [key, c] of this.app.commands) {
      if (seen.has(c)) continue;
      if (key.startsWith(t) || c.label.toUpperCase().startsWith(t)) {
        seen.add(c);
        out.push({ c, exact: key === t, alias: key !== c.name ? key : null });
      }
    }
    out.sort((a, b) => b.exact - a.exact || a.c.name.length - b.c.name.length);
    this.suggestions = out.slice(0, 8);
    this.suggestIndex = this.suggestions.length ? 0 : -1;
    this._renderSuggest();
  }

  _renderSuggest() {
    clear(this.suggestEl);
    if (!this.suggestions.length) return this._hideSuggest();
    this.suggestEl.hidden = false;
    this.input.setAttribute('aria-expanded', 'true');
    this.suggestions.forEach((s, i) => {
      const li = h(
        'li.cmd-sug',
        {
          role: 'option',
          id: `cmd-sug-${i}`,
          'aria-selected': String(i === this.suggestIndex),
          onPointerdown: (e) => {
            e.preventDefault();
            this._pick(i);
          },
        },
        icon(s.c.icon, 16),
        h('span.cmd-sug-name', s.c.name),
        h('span.cmd-sug-label', s.c.label),
        s.alias ? h('span.cmd-sug-alias', s.alias) : null,
      );
      this.suggestEl.append(li);
    });
    this.input.setAttribute('aria-activedescendant', this.suggestIndex >= 0 ? `cmd-sug-${this.suggestIndex}` : '');
  }

  _hideSuggest() {
    this.suggestEl.hidden = true;
    this.suggestions = [];
    this.suggestIndex = -1;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }

  _pick(i) {
    const s = this.suggestions[i];
    if (!s) return;
    this.input.value = '';
    this._hideSuggest();
    this._remember(s.c.name);
    this.typedIndex = -1;
    this.app.run(s.c.name);
  }

  /** Add an entry to the typed history (ArrowUp), keeping the last 100. */
  _remember(text) {
    this.typed.push(text);
    if (this.typed.length > 100) this.typed.shift();
  }
}
