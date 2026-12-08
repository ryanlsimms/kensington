import { __slim__ } from '../attributes.js';
import { attachHandleElement, inspectState, recordTagOrigin, tagOriginOf } from '../lib/inspect/hook.js';
import { addOnStop, trackForStop } from '../lib/reactive/dom-tracker.js';
import { withRuntimeValidation } from '../lib/reactive/runtime-guard.js';
import { _internalEffect, isKensingtonSignal } from '../lib/reactive/signal.js';
import showInvalid from '../lib/util/show-invalid.js';

const TYPE_ERROR = 'inlineComment only accepts a string or number';
const DOUBLE_DASH_ERROR = 'inlineComment text must not contain "--"';

export default class CommentTag {
  #domElement = null;

  constructor(text, validationLevel = 'off', logger = undefined) {
    this.text = text;
    this.validationLevel = validationLevel;
    this.logger = logger;
    // The line that made a reactive comment names its anchor effect in inspect.
    if (!__slim__ && inspectState.active && isKensingtonSignal(text)) {
      recordTagOrigin(this);
    }
  }

  #normalize(raw) {
    if (!['string', 'number'].includes(typeof raw)) {
      showInvalid(TYPE_ERROR, this.validationLevel, this.logger);
      return null;
    }
    let text = String(raw);
    if (text.includes('--')) {
      showInvalid(DOUBLE_DASH_ERROR, this.validationLevel, this.logger);
      text = text.replace(/--/g, '');
    }
    return text;
  }

  toString() {
    return withRuntimeValidation(this.validationLevel, this.logger, () => this.#toString());
  }

  #toString() {
    const raw = isKensingtonSignal(this.text) ? this.text.get() : this.text;
    const text = this.#normalize(raw);
    if (text === null) { return ''; }
    if (/[\r\n]/.test(text)) {
      const normalized = text.replace(/\r\n?/g, '\n');
      const indented = normalized.split('\n').map(line => `  ${line}`).join('\n');
      return `<!--\n${indented}\n-->`;
    }
    return `<!-- ${text} -->`;
  }

  toElement() {
    return withRuntimeValidation(this.validationLevel, this.logger, () => this.#toElement());
  }

  #toElement() {
    if (this.#domElement) {
      if (this.#domElement.parentNode !== null) {
        showInvalid(`toElement() called on a tag instance already in the DOM — the same node will be moved. Call the tag as a function to create a new independent node.`, this.validationLevel, this.logger);
      }
      return this.#domElement;
    }
    if (typeof document === 'undefined') {
      throw new Error('toElement only supported in browser');
    }
    if (isKensingtonSignal(this.text)) {
      const sig = this.text;
      const comment = document.createComment('');
      const ref = new WeakRef(comment);
      const e = _internalEffect(() => {
        const c = ref.deref();
        if (!c) { e.stop(); return; }
        const text = this.#normalize(sig.get());
        if (text === null) { return; }
        c.nodeValue = text;
      });
      // Inspect describes the effect by its comment, so a row on the page is not taken for a leak.
      if (!__slim__ && inspectState.active) {
        attachHandleElement(e, ref, '(comment)', 'inlineComment', tagOriginOf(this));
      }
      const clearCache = () => { if (this.#domElement === comment) { this.#domElement = null; } };
      trackForStop(comment, () => e.stop());
      addOnStop(comment, clearCache);
      this.#domElement = comment;
      return comment;
    }

    const comment = document.createComment(this.#normalize(this.text) ?? '');
    this.#domElement = comment;
    return comment;
  }

  getDomElement() {
    return this.#domElement?.isConnected ? this.#domElement : null;
  }

  // Reports whether the tag was rendered into a host element that has since been
  // removed. For static comments #domElement stays set after the first render, so
  // this only fires when clearCache nulled it on removal of a signal-text comment.
  // A parent ContentTag's reuse check uses this to decide whether to rebuild.
  _isStaleAfterRemoval() {
    return this.#domElement === null;
  }
}
CommentTag.prototype._isKensingtonTag = true;
