// kensington/live client transport. Manages one WebSocket per tab, multiplexed
// across all liveSignal subscriptions. Reconnects with exponential backoff.
// Buffers outbound writes while disconnected; replays on (re)connect. Also
// retries immediately on window focus / tab visibility regain, so a
// connection dropped for a long time (laptop sleep, internet outage) does
// not leave the user waiting out the remaining backoff delay.

import { describeSignal, libraryThen, libraryTimeout, noteLiveRejected } from '../lib/inspect/hook.js';
import { signal } from '../lib/reactive/signal.js';
import { DEFAULT_LIVE_PATH } from './constants.js';
import { _registerTransport } from './state.js';

// Re-export `liveSignal` so shared component files can import it from this
// client-only subpath without pulling the server runtime into a client bundle.
export { liveSignal } from './state.js';
import {
  decode,
  encode,
  MSG_BATCH_UPDATE,
  MSG_ERROR,
  MSG_SET,
  MSG_SET_FAIL,
  MSG_SET_OK,
  MSG_SNAPSHOT,
  MSG_SUBSCRIBE,
  MSG_UNSUBSCRIBE,
  MSG_UPDATE,
} from './protocol.js';
import { warnIfInitialMismatch, warnIfPersistMismatch } from './warn.js';

// Compare-and-swap retry cap for `.set(fn)`. After this many conflicts in a
// row the library gives up to avoid pathological loops in high-contention
// scenarios. The local Signal is left in whatever optimistic state the last
// attempt produced; the next broadcast from the server will overwrite it
// with the authoritative value. Sized for realistic contention. N concurrent
// writers on the same name need worst-case N-1 retries since each server
// round resolves one writer, so this comfortably handles a few dozen tabs
// each firing a small burst.
const MAX_CAS_RETRIES = 32;

// MSG_SUBSCRIBE carries the client's persist intent only when it has a
// positive one. A bare client.liveSignal() defaults to false, but "false" on
// the wire is indistinguishable from a positive declaration; the server would
// then mismatch-warn against a previously-declared `true` from server-side
// liveSignal. Omitting the field encodes "no declaration", which the server
// treats as a non-authoritative follow rather than a declaration.
function buildSubscribeMsg(name, persist) {
  if (persist === true) {
    return { type: MSG_SUBSCRIBE, name, persist: true };
  }
  return { type: MSG_SUBSCRIBE, name };
}

// Walk a value tree looking for NaN, Infinity, or -Infinity. These coerce
// to null on `JSON.stringify` silently, which corrupts the value on the wire
// and leaves the local optimistic apply diverging from the registry. Called
// from checkSerializable before stringify so the rejection fires with a
// pointed message. Cycles are not a concern here. `JSON.stringify` throws
// on them and that catch path handles them, but we still guard with a
// WeakSet so the walker itself doesn't recurse forever on a circular input.
function containsNonFiniteNumber(value, seen) {
  if (typeof value === 'number') { return !Number.isFinite(value); }
  if (value === null || typeof value !== 'object') { return false; }
  const visited = seen ?? new WeakSet();
  if (visited.has(value)) { return false; }
  visited.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsNonFiniteNumber(item, visited)) { return true; }
    }
    return false;
  }
  for (const key of Object.keys(value)) {
    if (containsNonFiniteNumber(value[key], visited)) { return true; }
  }
  return false;
}

// Attach a no-op `.catch` so an unawaited / un-`.catch`'d returned Promise
// does not surface as an unhandled rejection. The original Promise is
// returned unchanged; user code that adds its own `.catch` (or `await`s)
// still sees the rejection, because `.then`/`.catch` handlers on the same
// Promise are independent. Used on the result of every `.set` so fire-and-
// forget `sig.set(value)` stays ergonomic.
function silenceUnhandled(promise) {
  // The original then(), so inspect never counts this as async work of the app's running effect.
  libraryThen(promise, undefined, () => {});
  return promise;
}

// Build a structured Error for a rejected .set. The reason field carries the
// machine-readable cause ('forbidden', 'conflict', 'unserializable', etc.) so
// dev code can branch on err.reason instead of parsing err.message. The
// attemptedValue is the value the caller tried to write; authoritativeValue
// is the server's truth (already applied to the local Signal before this
// error fires).
function buildSetRejection(name, reason, attemptedValue, authoritativeValue) {
  const err = new Error(`live ${name} set rejected: ${reason ?? 'unknown'}`);
  err.name = 'LiveSetRejected';
  err.signalName = name;
  err.reason = reason ?? 'unknown';
  err.attemptedValue = attemptedValue;
  err.authoritativeValue = authoritativeValue;
  return err;
}

class ClientTransport {
  constructor(options = {}) {
    const {
      url = DEFAULT_LIVE_PATH,
      reconnect = { initialDelay: 250, maxDelay: 30000 },
      onStatus,
    } = options;
    // Internal test/diagnostics hooks. Not part of the public ConnectLiveOptions
    // type. `onFrame` observes decoded wire frames; frame shapes carry no
    // cross-version stability guarantee. Kept off the supported surface.
    const internal = options._internal ?? {};
    this.url = url;
    this.reconnectOpts = reconnect;
    // reconnect.onFocus (default true) retries immediately when the window
    // regains focus or the tab becomes visible again, skipping the remaining
    // backoff delay.
    this.reconnectOnFocus = reconnect.onFocus !== false;
    this.onStatus = onStatus ?? (() => {});
    this.onFrame = internal.onFrame ?? null;
    this.signals = new Map(); // name → Signal
    this.initialValues = new Map(); // name → first-call initial, for duplicate-name detection
    this.persistFlags = new Map(); // name → boolean. First-declaration-wins; sent on every SUBSCRIBE.
    this.lastSeen = new Map(); // name → lamport of last applied update
    this.outbound = []; // queued while disconnected
    // Pending writes. opId → { name, attemptedValue, isCas, fn?, attempts?, resolve, reject }.
    // Both .set(value) and .set(fn) suspend here until MSG_SET_OK or MSG_SET_FAIL
    // arrives. CAS attempts (fn form) carry the fn closure and retry on conflict;
    // direct writes (value form) reject on any non-success reply.
    this.pendingWrites = new Map();
    this.nextOpId = 1;
    // Names we've already warned about for unserializable values. Lazy
    // initialization here so the field shape is stable across the instance's
    // lifetime; checkSerializable just adds entries.
    this.unserializableWarned = new Set();
    this.ws = null;
    // Reactive status. Read with `transport.status.get()` inside a computed/effect
    // to render a connection pill reactively, or use the `onStatus` callback for
    // imperative wiring. Both fire on every transition.
    this.status = signal('connecting');
    describeSignal(this.status, 'live connection status');
    this.reconnectTimer = null;
    this.pageSuspended = false;
    // reconnectDelay grows by 2× per failed attempt; reconnectAttempts is
    // compared against reconnectOpts.maxRetries (default Infinity). Both are
    // reset by resetReconnectState() at construction, on 'open', and on
    // manual reconnect().
    this.resetReconnectState();
    this.closed = false;
    // _pauseSend() flips this to true; outgoing writes accumulate in `outbound`
    // alongside the existing while-disconnected buffer. _resumeSend() flushes.
    // Internal test hook only.
    this.sendPaused = false;
    // Names with a server-side subscription wanted. See requestSubscription().
    this.remoteSubscribed = new Set();
    // Set by attachFocusListeners() when running in a browser with
    // reconnect.onFocus enabled. Tracked so close() knows whether there is
    // anything to remove.
    this.focusListenersAttached = false;
    this.pageLifecycleListenersAttached = false;
    this.attachFocusListeners();
    this.attachPageLifecycleListeners();
  }

  // Send a single message on an open WebSocket and notify onFrame. Used by
  // the open handler's resubscribe + outbound flush, by resumeSend's flush,
  // and (indirectly) by send(). Callers must guarantee the socket is open.
  rawSendOnSocket(ws, msg) {
    ws.send(encode(msg));
    this.notifyFrame('out', msg);
  }

  // Invoke the user's onFrame callback, swallowing any throws so user code
  // can't break the transport. No-op when onFrame wasn't configured.
  notifyFrame(direction, frame) {
    if (this.onFrame === null) { return; }
    try { this.onFrame(direction, frame); } catch { /* user callback */ }
  }

  connect() {
    // A reconnect can be requested more than once before its queued connect() runs.
    // Keep at most one current socket; event handlers below also reject events from a
    // socket that was replaced after they were installed.
    if (this.closed || this.pageSuspended || this.ws !== null) { return; }
    let ws;
    try { ws = new WebSocket(this.url); }
    catch (err) {
      console.error(`kensington/live: WebSocket constructor failed for ${this.url}`, err);
      if (!this.pageSuspended) { this.scheduleReconnect(); }
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.closed || this.ws !== ws) { return; }

      this.resetReconnectState();
      // Re-subscribe to every name we have a signal for. The server will reply
      // with a snapshot containing the current value, which we apply via
      // `_setFromRemote` (no re-broadcast). Re-send the persist flag too so
      // the server can re-record policy after a restart.
      for (const name of this.remoteSubscribed) {
        this.rawSendOnSocket(ws, buildSubscribeMsg(name, this.persistFlags.get(name) === true));
      }
      // Flush writes queued while disconnected before exposing `connected`.
      // A status effect may immediately write another live signal; publishing
      // the status last preserves FIFO wire order with the older queue.
      while (this.outbound.length > 0) {
        this.rawSendOnSocket(ws, this.outbound.shift());
      }
      this.setStatus('connected');
    });

    ws.addEventListener('message', e => {
      if (this.closed || this.ws !== ws) { return; }
      this.handleMessage(e.data);
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) { return; }

      this.ws = null;
      // Any sent-but-unacked writes are dead now. The server may or may not
      // have processed them; on reconnect we re-subscribe and the snapshot
      // becomes the source of truth, so the opIds will never be replied to.
      // Reject the pending Promises so awaiters don't hang for the full
      // reconnect window (or forever if reconnect succeeds and the replies
      // never arrive).
      this.failPendingWrites('disconnected');
      if (!this.pageSuspended) { this.scheduleReconnect(); }
    });
    ws.addEventListener('error', err => {
      if (this.closed || this.pageSuspended || this.ws !== ws) { return; }
      console.error(`kensington/live: WebSocket error on ${this.url}`, err);
    });
    // Publish the transition only after the replacement socket and all of its
    // handlers are installed, so status subscribers cannot observe a half-
    // initialized connection attempt.
    this.setStatus('connecting');
  }

  scheduleReconnect() {
    if (this.closed || this.pageSuspended) { return; }
    const maxRetries = this.reconnectOpts.maxRetries ?? Infinity;
    if (this.reconnectAttempts >= maxRetries) {
      // Exhausted. Stay disconnected until the caller explicitly resets via
      // transport.reconnect() (which clears the counter and starts again).
      this.setStatus('disconnected');
      return;
    }
    if (this.reconnectTimer === null) {
      const delay = this.reconnectDelay;
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.reconnectOpts.maxDelay);
      this.reconnectTimer = libraryTimeout(() => {
        this.reconnectTimer = null;
        this.reconnectAttempts += 1;
        this.connect();
      }, delay);
    }
    // Expose reconnecting only after the timer exists. Status effects can
    // safely inspect or cancel all state associated with this transition.
    this.setStatus('reconnecting');
  }

  setStatus(next) {
    if (this.status.value === next) { return; }

    if (next === 'disconnected') {
      // No socket to deliver pending writes on, and any reply for an already-
      // sent opId will be dropped after reconnect anyway. Reject in-flight
      // writes so awaiters don't hang. New writes attempted while status is
      // 'disconnected' are also rejected immediately in write().
      this.failPendingWrites('disconnected');
    }
    this.status.set(next);
    try { this.onStatus(next); } catch { /* user callback */ }
  }

  failPendingWrites(reason) {
    if (this.pendingWrites.size === 0 && this.outbound.length === 0) { return; }
    for (const pending of this.pendingWrites.values()) {
      pending.reject(buildSetRejection(pending.name, reason, pending.attemptedValue));
    }
    this.pendingWrites.clear();
    // Drop any MSG_SET frames buffered for the dead socket. Their pending
    // entries were just rejected; replaying them on reconnect would land
    // a write whose .catch already reported failure, leaving the user with
    // a "rejected" Promise that nevertheless succeeded server-side.
    // Subscription frames never sit in this queue. The open handler
    // re-subscribes from `remoteSubscribed` instead.
    this.outbound = this.outbound.filter(msg => msg.type !== MSG_SET);
  }

  // Reset backoff state. Called from the constructor (initial values), the
  // open-handler (we successfully reconnected, so future failures start fast
  // again), and reconnect() (the caller wants the next attempt to be fast).
  resetReconnectState() {
    this.reconnectDelay = this.reconnectOpts.initialDelay;
    this.reconnectAttempts = 0;
  }

  // Look up and remove a pending write entry. Returns undefined if no entry
  // exists for the opId (already handled, or a stray reply). Centralises the
  // get + delete pattern that appears at every MSG_SET_OK / MSG_SET_FAIL path.
  takePendingWrite(opId) {
    const pending = this.pendingWrites.get(opId);
    if (pending !== undefined) { this.pendingWrites.delete(opId); }
    return pending;
  }

  reapplyLatestPendingValue(name) {
    let latestPending;
    for (const pending of this.pendingWrites.values()) {
      if (pending.name === name) { latestPending = pending; }
    }
    if (latestPending === undefined) { return; }
    const sig = this.signals.get(name);
    if (sig !== undefined) { sig._setFromRemote(latestPending.attemptedValue); }
  }

  // Apply a single remote update. Drops stale broadcasts (those whose lamport
  // is not strictly greater than the last we applied for this name). Used by
  // both MSG_UPDATE (one name) and MSG_BATCH_UPDATE (many names).
  applyRemoteUpdate(name, value, lamport) {
    const seen = this.lastSeen.get(name) ?? -1;
    if (lamport <= seen) { return; }

    // Commit the causal metadata before the reactive value becomes visible.
    // Effects that react to the value can now safely issue a CAS write using
    // the lamport from this update.
    this.lastSeen.set(name, lamport);
    const sig = this.signals.get(name);
    if (sig !== undefined) { sig._setFromRemote(value); }
  }

  applySnapshot(msg) {
    // Normalize legacy values and the explicit presence markers once. A supplied value
    // takes precedence over present, and present takes precedence over missing.
    const values = new Map(Object.entries(
      msg.values && typeof msg.values === 'object' ? msg.values : {},
    ));
    for (const name of Array.isArray(msg.present) ? msg.present : []) {
      if (!values.has(name)) { values.set(name, undefined); }
    }
    for (const name of Array.isArray(msg.missing) ? msg.missing : []) {
      if (!values.has(name)) { values.set(name, this.initialValues.get(name)); }
    }

    for (const [name, value] of values) {
      this.lastSeen.set(name, msg.lamport ?? 0);
      this.signals.get(name)?._setFromRemote(value);
    }
    // Subscriptions precede replayable writes on reconnect. Restore their optimistic
    // values after the snapshot baseline until each write receives its own verdict.
    for (const name of values.keys()) { this.reapplyLatestPendingValue(name); }
  }

  handleMessage(raw) {
    const msg = decode(raw);
    if (msg === null) { return; }
    this.notifyFrame('in', msg);
    if (msg.type === MSG_SNAPSHOT) {
      this.applySnapshot(msg);
    } else if (msg.type === MSG_UPDATE) {
      this.applyRemoteUpdate(msg.name, msg.value, msg.lamport);
    } else if (msg.type === MSG_BATCH_UPDATE) {
      const updates = Array.isArray(msg.updates) ? msg.updates : [];

      for (const u of updates) {
        this.applyRemoteUpdate(u.name, u.value, u.lamport);
      }
    } else if (msg.type === MSG_SET_OK) {
      // Our write succeeded. Update lastSeen and resolve the pending entry.
      this.lastSeen.set(msg.name, msg.lamport);
      const pending = this.takePendingWrite(msg.opId);
      if (pending !== undefined) { pending.resolve(); }
    } else if (msg.type === MSG_SET_FAIL) {
      const pending = this.takePendingWrite(msg.opId);
      if (pending === undefined) { return; } // stale reply for an already-handled opId

      this.lastSeen.set(msg.name, msg.lamport ?? this.lastSeen.get(msg.name) ?? 0);
      // Apply the server's authoritative value to the local Signal so the
      // optimistic-local apply is overwritten with reality.
      let authoritativeValue = msg.value;
      const hasAuthoritativeValue = msg.hasValue === true
          || (msg.hasValue === undefined && Object.hasOwn(msg, 'value'));
      if (!hasAuthoritativeValue && msg.hasValue === false) {
        authoritativeValue = this.initialValues.get(msg.name);
      }
      if (hasAuthoritativeValue || msg.hasValue === false) {
        const sig = this.signals.get(msg.name);
        if (sig !== undefined) { sig._setFromRemote(authoritativeValue); }
      }
      if (msg.reason === 'conflict' && pending.isCas) {
        // CAS conflict. Re-run fn against the new value and retry.
        // Automatic batching hides the intermediate rollback from effects and bindings.
        this.retryCas(pending);
      } else {
        // forbidden, unserializable, conflict-on-direct, or unknown reason. Give up.
        const refused = this.signals.get(msg.name);
        noteLiveRejected(refused?._livePlaceholder ?? refused, msg.reason, pending.attemptedValue, authoritativeValue);
        this.reapplyLatestPendingValue(msg.name);
        pending.reject(buildSetRejection(
          msg.name,
          msg.reason,
          pending.attemptedValue,
          authoritativeValue,
        ));
      }
    } else if (msg.type === MSG_ERROR) {
      // Subscribe-side rejection (canRead). Not tied to a specific write,
      // so there's no per-call Promise to reject. Log via console.error; the
      // setup is misconfigured.
      console.error(`kensington/live: ${msg.name} subscribe rejected: ${msg.reason ?? 'unknown'}`);
    }
  }

  // Re-run the user's fn against the current local value (now reflecting the
  // server's authoritative state after a conflict response) and send a fresh
  // CAS attempt.
  retryCas(pending) {
    pending.attempts += 1;
    if (pending.attempts > MAX_CAS_RETRIES) {
      pending.reject(buildSetRejection(pending.name, 'retries-exhausted', pending.attemptedValue));
      return;
    }
    const sig = this.signals.get(pending.name);
    if (sig === undefined) {
      pending.reject(buildSetRejection(pending.name, 'unsubscribed', pending.attemptedValue));
      return;
    }
    let next;
    try {
      next = pending.fn(sig._readInternal());
    } catch (err) {
      pending.reject(err);
      return;
    }
    if (!this.checkSerializable(pending.name, next)) {
      pending.reject(buildSetRejection(pending.name, 'unserializable', next));
      return;
    }
    pending.attemptedValue = next;
    // Optimistically apply locally so subscribers see the latest computed
    // value while we wait for the server's verdict.

    sig._setFromRemote(next);
    this.sendPendingWrite(pending);
  }

  // Register before sending so replies and reentrant effects can find this write.
  // CAS retries get a fresh opId and use the latest authoritative Lamport position.
  sendPendingWrite(pending) {
    const opId = this.nextOpId++;
    this.pendingWrites.set(opId, pending);
    const msg = { type: MSG_SET, name: pending.name, value: pending.attemptedValue, opId };
    if (pending.isCas) { msg.ifLamport = this.lastSeen.get(pending.name) ?? 0; }
    this.send(msg);
  }

  send(msg) {
    if (!this.sendPaused && this.ws !== null && this.ws.readyState === 1) {
      this.rawSendOnSocket(this.ws, msg);
    } else {
      this.outbound.push(msg);
    }
  }

  getOrCreateSignal(name, initial, options = {}) {
    const persist = options.persist === true;
    const existing = this.signals.get(name);
    if (existing !== undefined) {
      warnIfInitialMismatch(name, this.initialValues.get(name), initial);
      warnIfPersistMismatch(name, this.persistFlags.get(name) === true, persist);
      return existing;
    }

    const sig = signal(initial);
    sig._liveName = name;
    this.initialValues.set(name, initial);
    this.persistFlags.set(name, persist);

    // Wrap .set so each user-driven write also broadcasts. Two forms, unified
    // return shape (Promise<void>):
    //   .set(value)  Direct write. Optimistic local apply, sent with an opId
    //                and no ifLamport. Server applies unconditionally subject
    //                to canWrite. Last-write-wins under concurrency. The
    //                returned Promise resolves on set-ok or rejects on
    //                set-fail (forbidden / unserializable). On rejection the
    //                server's authoritative value rolls back the local Signal.
    //   .set(fn)     Compare-and-swap. fn runs locally for an optimistic
    //                update; the message carries ifLamport so the server
    //                applies only if its lamport matches. On conflict the
    //                client re-runs fn against the authoritative value and
    //                retries. Same return shape; rejection on permanent
    //                failure (forbidden / unserializable / retries exhausted).
    const origSet = sig.set.bind(sig);
    sig.set = valueOrFn => this.write(name, sig, origSet, valueOrFn);

    // Override .stop() to also tear down the server subscription so calling
    // .stop() does not leave the transport receiving broadcasts for a name
    // nobody is listening to.
    const origStop = sig.stop.bind(sig);
    sig.stop = () => { origStop(); this.unsubscribe(name); };

    // Auto-unsubscribe / auto-resubscribe around the sleep/wake cycle. When
    // every local subscriber goes away (DOM bindings tear down, computeds
    // auto-dispose), tell the server to stop broadcasting. On the next
    // local subscription, re-subscribe; the server sends a snapshot and we
    // apply it via `_setFromRemote`.
    sig._onZeroSubscribers = () => {
      if (!this.signals.has(name)) { return; } // already explicitly stopped
      this.releaseSubscription(name);
    };
    sig._onFirstSubscriber = () => {
      if (!this.signals.has(name)) { return; }
      this.requestSubscription(name);
    };

    this.signals.set(name, sig);
    this.requestSubscription(name);
    return sig;
  }

  // `remoteSubscribed` holds the names the server should broadcast to this
  // client. Subscription frames go out only when that set changes and the
  // socket is open. While the socket is down nothing is queued, because the
  // open handler subscribes every name in the set. Queuing as well would make
  // the server send one snapshot per duplicate frame.
  requestSubscription(name) {
    if (this.remoteSubscribed.has(name)) { return; }
    this.remoteSubscribed.add(name);
    this.sendSubscriptionFrame(buildSubscribeMsg(name, this.persistFlags.get(name) === true));
  }

  releaseSubscription(name) {
    if (!this.remoteSubscribed.delete(name)) { return; }
    this.sendSubscriptionFrame({ type: MSG_UNSUBSCRIBE, name });
  }

  sendSubscriptionFrame(msg) {
    if (this.ws !== null && this.ws.readyState === 1) {
      this.rawSendOnSocket(this.ws, msg);
    }
  }

  // Both write forms validate and apply optimistically before waiting for a verdict.
  // Only CAS writes carry an updater and retry on conflict. Keep their shared setup
  // in the same turn so effects cannot run before the write is registered and queued.
  write(name, sig, origSet, valueOrFn) {
    const isCas = typeof valueOrFn === 'function';
    if (this.status.value === 'disconnected') {
      return silenceUnhandled(Promise.reject(buildSetRejection(
        name, 'disconnected', isCas ? undefined : valueOrFn,
      )));
    }
    let value;
    try {
      value = isCas ? valueOrFn(sig._readInternal()) : valueOrFn;
    } catch (err) {
      return silenceUnhandled(Promise.reject(err));
    }
    if (!this.checkSerializable(name, value)) {
      return silenceUnhandled(Promise.reject(buildSetRejection(name, 'unserializable', value)));
    }
    origSet(value);
    const pendingWrite = new Promise((resolve, reject) => {
      this.sendPendingWrite({
        name,
        attemptedValue: value,
        isCas,
        fn: isCas ? valueOrFn : undefined,
        attempts: 0,
        resolve,
        reject,
      });
    });

    return silenceUnhandled(pendingWrite);
  }

  // Validate that a value can round-trip through JSON. Fires a once-per-name
  // warning and returns false (which rejects the .set) when the value would
  // throw on JSON.stringify (circular reference, BigInt), silently drop
  // (top-level function, Symbol, undefined), or silently coerce to null
  // (NaN, Infinity, -Infinity).
  checkSerializable(name, value) {
    if (containsNonFiniteNumber(value)) {
      if (!this.unserializableWarned.has(name)) {
        this.unserializableWarned.add(name);
        console.warn(
          `kensington/live: liveSignal '${name}' .set() rejected — value contains a non-finite number `
          + '(NaN, Infinity, or -Infinity). JSON.stringify coerces these to null, which silently corrupts '
          + 'the value on the wire. Use a sentinel value (null, a string, or a finite number) instead.',
        );
      }
      return false;
    }
    let ser;
    try {
      ser = JSON.stringify(value);
    } catch (err) {
      if (!this.unserializableWarned.has(name)) {
        this.unserializableWarned.add(name);
        console.warn(
          `kensington/live: liveSignal '${name}' .set() rejected — value is not JSON-serializable. `
          + `${err.message}. `
          + 'liveSignal values must round-trip through JSON.stringify/JSON.parse '
          + '(no circular references, BigInts, Maps, Sets, Dates, class instances, functions, or Symbols).',
        );
      }
      return false;
    }
    if (ser === undefined) {
      if (!this.unserializableWarned.has(name)) {
        this.unserializableWarned.add(name);
        console.warn(
          `kensington/live: liveSignal '${name}' .set() rejected — value serializes to undefined `
          + '(typeof function, Symbol, or top-level undefined). liveSignal values must be JSON values.',
        );
      }
      return false;
    }
    return true;
  }

  unsubscribe(name) {
    if (this.signals.has(name)) {
      this.signals.delete(name);
      this.lastSeen.delete(name);
      this.initialValues.delete(name);
      this.releaseSubscription(name);
      this.persistFlags.delete(name);
    }
  }

  close() {
    this.closed = true;
    this.detachFocusListeners();
    this.detachPageLifecycleListeners();
    this.dropSocket();
    // The setStatus('disconnected') transition rejects any in-flight write
    // promises via failPendingWrites, so awaiters don't hang.
    this.setStatus('disconnected');
  }

  // Close the socket before the browser freezes this document for bfcache.
  // Browsers may close it themselves while the page is frozen, which can
  // otherwise produce a noisy error and leave the transport attached to a
  // stale socket when the document is restored.
  attachPageLifecycleListeners() {
    if (typeof window === 'undefined') { return; }
    this.onPageHide = () => { this.suspendForPageHide(); };
    this.onPageShow = () => {
      if (this.pageSuspended) { this.resumeAfterPageShow(); }
    };
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('pageshow', this.onPageShow);
    this.pageLifecycleListenersAttached = true;
  }

  detachPageLifecycleListeners() {
    if (!this.pageLifecycleListenersAttached) { return; }
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('pageshow', this.onPageShow);
    this.pageLifecycleListenersAttached = false;
  }

  suspendForPageHide() {
    if (this.closed || this.pageSuspended) { return; }
    this.pageSuspended = true;
    this.failPendingWrites('disconnected');
    this.dropSocket();
    this.setStatus('disconnected');
  }

  resumeAfterPageShow() {
    if (this.closed || !this.pageSuspended) { return; }
    this.pageSuspended = false;
    this.reconnect();
  }

  // Attach `visibilitychange` and `focus` listeners so a connection dropped
  // for a long time retries immediately once the user comes back to the
  // tab, instead of waiting out the remaining backoff delay. No-op outside
  // a browser (SSR, Node) or when disabled via `reconnect: { onFocus: false }`.
  attachFocusListeners() {
    if (!this.reconnectOnFocus) { return; }
    if (typeof window === 'undefined' || typeof document === 'undefined') { return; }
    this.onVisibilityChange = () => {
      if (document.visibilityState === 'visible') { this.retryNowIfStale(); }
    };
    this.onWindowFocus = () => { this.retryNowIfStale(); };
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('focus', this.onWindowFocus);
    this.focusListenersAttached = true;
  }

  // Remove the listeners installed by attachFocusListeners(). Called from
  // close() so a terminal transport doesn't leak listeners on the shared
  // window/document objects.
  detachFocusListeners() {
    if (!this.focusListenersAttached) { return; }
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('focus', this.onWindowFocus);
    this.focusListenersAttached = false;
  }

  // Called on tab focus/visibility regain. Skips the remaining scheduled
  // backoff delay and retries right away when the transport is currently
  // disconnected or waiting on a scheduled retry, including the case where
  // maxRetries was already exhausted (a returning user is a fresh signal
  // worth one more attempt). No-op while already connected or mid-handshake.
  retryNowIfStale() {
    if (this.closed || this.pageSuspended) { return; }
    if (this.status.value !== 'disconnected' && this.status.value !== 'reconnecting') { return; }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connect();
  }

  // Close the current WebSocket (if any) and clear any pending reconnect
  // timer. Shared by reconnect()/close(); each adds its own status transition
  // and bookkeeping on top.
  dropSocket() {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws !== null) {
      const ws = this.ws;
      // Clear the active reference first. Some WebSocket implementations and
      // test doubles can dispatch close synchronously from close().
      this.ws = null;
      try { ws.close(); } catch { /* socket already gone */ }
    }
  }

  // Drop the current WebSocket and immediately re-open. The transport handle,
  // subscriptions, and non-write outbound frames survive. Pending writes are
  // rejected before the socket is replaced: an already-sent write may have
  // committed even when its acknowledgement was lost, so replaying it could
  // apply an updater twice. The reconnect snapshot reconciles optimistic state.
  // Resets backoff so the reconnect attempts start fast.
  reconnect() {
    if (this.closed) { return; }

    this.failPendingWrites('disconnected');
    this.dropSocket();
    this.resetReconnectState();
    // Use a microtask so any caller-side state changes in the same tick land
    // before connect() reads them (e.g. updating env.userName before triggering
    // a reconnect that wants the new identity in the WS URL).
    queueMicrotask(() => { if (!this.closed && !this.pageSuspended) { this.connect(); } });
    this.setStatus('reconnecting');
  }

  // Buffer outgoing writes until _resumeSend() is called. Already-flushed
  // messages are not retracted; only future send() calls accumulate in the
  // outbound queue. Reads (incoming MSG_UPDATE, MSG_SNAPSHOT) still apply.
  // Internal test hook to force CAS contention or observe optimistic-local-
  // apply behavior. The status signal is unchanged (the socket is still
  // connected); the buffer is application-level.
  _pauseSend() {
    this.sendPaused = true;
  }

  // Resume sending. Flushes the accumulated outbound buffer in FIFO order.
  _resumeSend() {
    if (!this.sendPaused) { return; }
    this.sendPaused = false;
    if (this.ws === null || this.ws.readyState !== 1) { return; }
    while (this.outbound.length > 0) {
      this.rawSendOnSocket(this.ws, this.outbound.shift());
    }
  }
}

export function connectLive(opts) {
  const transport = new ClientTransport(opts);
  _registerTransport(transport);
  transport.connect();
  return transport;
}
