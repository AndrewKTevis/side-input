/* Side Input iframe SDK v1. Injected by the trusted host; never carries credentials. */
(function () {
  'use strict';
  if (window.SideInput) return;
  // Keep the wire format compatible with host tabs opened before the rename.
  var PROTOCOL = 'touchbridge/1';
  var MAX_BYTES = 1024 * 1024;
  var channel = window.__TOUCHBRIDGE_CHANNEL__;
  try { delete window.__TOUCHBRIDGE_CHANNEL__; } catch (_) {}
  var pending = new Map();
  var listeners = new Set();
  var actionListeners = new Set();
  var submitHandler = null;
  var sequence = 0;
  var initialized = false;
  var disposed = false;
  var state = {};
  var draft = null;
  var session = null;
  var touchGesture = null;
  var nativeGesture = false;
  var magnified = false;
  var resolveReady;
  var rejectReady;
  var handshakeTimer;
  var handshakeDeadline;
  var ready = new Promise(function (resolve, reject) {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // The app may attach its handler after its script loads.
  ready.catch(function () {});

  function error(message, code) {
    var result = new Error(message);
    result.code = code || 'BRIDGE_ERROR';
    return result;
  }

  function json(value) {
    var text;
    try {
      text = JSON.stringify(value, function (_, item) {
        if (typeof item === 'number' && !Number.isFinite(item)) {
          throw error('Data contains a non-finite number.', 'INVALID_DATA');
        }
        if (typeof item === 'function' || typeof item === 'symbol' || typeof item === 'bigint') {
          throw error('Data must be JSON serializable.', 'INVALID_DATA');
        }
        return item;
      });
    } catch (cause) {
      throw error(cause.message || 'Data must be JSON serializable.', 'INVALID_DATA');
    }
    if (text === undefined) throw error('Data must be JSON serializable.', 'INVALID_DATA');
    if (new TextEncoder().encode(text).byteLength > MAX_BYTES) {
      throw error('A bridge message may not exceed 1 MiB.', 'DATA_TOO_LARGE');
    }
    return JSON.parse(text);
  }

  function post(message) {
    if (disposed) throw error('The app is no longer active.', 'APP_CLOSED');
    window.parent.postMessage(Object.assign({ bridge: PROTOCOL, channel: channel }, message), '*');
  }

  function ownsGestures(target) {
    return target?.closest?.('[data-side-input-gestures="off"]');
  }

  function canNavigate(target) { return initialized && !disposed && !ownsGestures(target); }
  function prevent(event) { if (event.cancelable) event.preventDefault(); }
  function viewport(action, fields) { post(Object.assign({ kind: 'viewport', action: action }, fields)); }
  function anchor(x, y) { return { x: x / Math.max(1, window.innerWidth), y: y / Math.max(1, window.innerHeight) }; }

  function touchPair(event) {
    var touches = Array.from(event.touches);
    if (!touchGesture) return touches.slice(0, 2);
    return touchGesture.ids.map(id => touches.find(touch => touch.identifier === id)).filter(Boolean);
  }

  function touchPosition([first, second]) {
    return {
      x: (first.screenX + second.screenX) / 2,
      y: (first.screenY + second.screenY) / 2,
      distance: Math.hypot(first.screenX - second.screenX, first.screenY - second.screenY),
    };
  }

  function startTouch(event) {
    if (event.touches.length < 2) return;
    prevent(event);
    if (touchGesture || !canNavigate(event.target)) return;
    var pair = touchPair(event);
    if (pair.some(touch => ownsGestures(touch.target))) return;
    var start = touchPosition(pair);
    if (!(start.distance > 0)) return;
    nativeGesture = false;
    touchGesture = { ids: pair.map(touch => touch.identifier), start: start };
    viewport('start', anchor((pair[0].clientX + pair[1].clientX) / 2, (pair[0].clientY + pair[1].clientY) / 2));
  }

  function moveTouch(event) {
    if (!touchGesture) { startTouch(event); return; }
    prevent(event);
    var pair = touchPair(event);
    if (pair.length < 2) return;
    var at = touchPosition(pair), start = touchGesture.start;
    viewport('change', { scale: at.distance / start.distance, dx: at.x - start.x, dy: at.y - start.y });
  }

  function endTouch(event) {
    if (!touchGesture || touchPair(event).length === 2) return;
    prevent(event);
    touchGesture = null;
    viewport('end');
  }

  function handleNativeGesture(event) {
    prevent(event);
    if (touchGesture || (!nativeGesture && !canNavigate(event.target))) return;
    if (event.type === 'gesturestart') {
      nativeGesture = true;
      viewport('start', anchor(event.clientX, event.clientY));
    } else if (nativeGesture && event.type === 'gesturechange') {
      viewport('change', { scale: event.scale, dx: 0, dy: 0 });
    } else if (nativeGesture) {
      nativeGesture = false;
      viewport('end');
    }
  }

  function scrollViewport(event) {
    var zoom = event.ctrlKey || event.metaKey;
    if (zoom) prevent(event);
    if (!canNavigate(event.target) || (!zoom && !magnified)) return;
    prevent(event);
    var unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
    if (zoom) {
      if (!touchGesture && !nativeGesture) viewport('wheel', { ...anchor(event.clientX, event.clientY), scale: Math.exp(-event.deltaY * unit * .005) });
    } else viewport('pan', { dx: -event.deltaX * unit, dy: -event.deltaY * unit });
  }

  var viewportEvents = {
    touchstart: startTouch, touchmove: moveTouch, touchend: endTouch, touchcancel: endTouch,
    gesturestart: handleNativeGesture, gesturechange: handleNativeGesture, gestureend: handleNativeGesture,
    wheel: scrollViewport,
  };

  function notify() {
    listeners.forEach(function (listener) {
      try { listener(state, { draft: draft, session: session }); }
      catch (cause) { console.error('Side Input onState callback failed:', cause); }
    });
  }

  async function request(method, data, type) {
    var payload = json(data === undefined ? null : data);
    await ready;
    if (disposed) throw error('The app is no longer active.', 'APP_CLOSED');
    var id = 'request-' + (++sequence);
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        pending.delete(id);
        reject(error('No acknowledgement from Side Input. Check the connection before retrying.', 'ACK_TIMEOUT'));
      }, 30000);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      try {
        var message = { kind: 'request', id: id, method: method, data: payload };
        if (type !== undefined) message.type = type;
        post(message);
      } catch (cause) {
        clearTimeout(timer);
        pending.delete(id);
        reject(cause);
      }
    });
  }

  async function prepareSubmission(id) {
    var reply = { kind: 'prepared-submit', id: id };
    try {
      if (!submitHandler) reply.useDraft = true;
      else {
        var result = json(await submitHandler());
        if (result !== null && (typeof result !== 'object' || Array.isArray(result))) {
          throw error('Submission data must be an object.', 'INVALID_DATA');
        }
        reply.data = result;
      }
    } catch (cause) {
      reply.error = typeof cause?.message === 'string' ? cause.message.slice(0, 300) : '';
    }
    if (!disposed) post(reply);
  }

  var api = Object.freeze({
    version: 1,
    ready: ready,
    get state() { return state; },
    get draft() { return draft; },
    get session() { return session; },
    emit: function (type, data) {
      if (typeof type !== 'string' || !/^[a-zA-Z][a-zA-Z0-9._:-]{0,79}$/.test(type)) {
        return Promise.reject(error('Event type must be a short name, for example curve.change.', 'INVALID_TYPE'));
      }
      return request('emit', data, type);
    },
    saveDraft: async function (data) {
      var copy = json(data);
      var answer = await request('saveDraft', copy);
      draft = copy;
      return answer;
    },
    submit: function (data) { return request('submit', data); },
    onSubmit: function (handler) {
      if (typeof handler !== 'function') throw new TypeError('onSubmit requires a function.');
      submitHandler = handler;
      return function () { if (submitHandler === handler) submitHandler = null; };
    },
    onAction: function (listener) {
      if (typeof listener !== 'function') throw new TypeError('onAction requires a function.');
      actionListeners.add(listener);
      return function () { actionListeners.delete(listener); };
    },
    onState: function (listener) {
      if (typeof listener !== 'function') throw new TypeError('onState requires a function.');
      listeners.add(listener);
      if (initialized) {
        try { listener(state, { draft: draft, session: session }); }
        catch (cause) { console.error('Side Input onState callback failed:', cause); }
      }
      return function () { listeners.delete(listener); };
    }
  });
  Object.defineProperties(window, {
    SideInput: { value: api },
    TouchBridge: { value: api }
  });

  function receive(event) {
    if (event.source !== window.parent || !event.data || disposed) return;
    var message = event.data;
    if (message.bridge !== PROTOCOL || message.channel !== channel) return;
    if (message.kind === 'init' || message.kind === 'state') {
      if (!initialized && message.kind !== 'init') return;
      try {
        if (Object.prototype.hasOwnProperty.call(message, 'state')) state = json(message.state);
        if (Object.prototype.hasOwnProperty.call(message, 'draft')) draft = json(message.draft);
        if (Object.prototype.hasOwnProperty.call(message, 'session')) session = json(message.session);
      } catch (_) { return; }
      if (!initialized) {
        initialized = true;
        clearTimeout(handshakeDeadline);
        clearInterval(handshakeTimer);
        resolveReady(api);
      }
      notify();
    } else if (message.kind === 'prepare-submit' && initialized && session?.status === 'open' && typeof message.id === 'string') {
      prepareSubmission(message.id);
    } else if (message.kind === 'viewport-state' && initialized) {
      magnified = message.magnified === true;
    } else if (message.kind === 'action' && initialized && session && session.status === 'open' && message.action && typeof message.action.id === 'string') {
      var action = Object.freeze({ id: message.action.id });
      actionListeners.forEach(function (listener) {
        function failed(cause) { console.error('Side Input onAction callback failed:', cause); }
        try { Promise.resolve(listener(action)).catch(failed); }
        catch (cause) { failed(cause); }
      });
    } else if (message.kind === 'response' && typeof message.id === 'string') {
      var item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.ok === true) item.resolve(message.value);
      else item.reject(error(message.error && message.error.message || 'Side Input could not save this input.', message.error && message.error.code));
    }
  }
  window.addEventListener('message', receive);

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearInterval(handshakeTimer);
    clearTimeout(handshakeDeadline);
    window.removeEventListener('message', receive);
    for (var [type, listener] of Object.entries(viewportEvents)) window.removeEventListener(type, listener, true);
    var cause = error('The app is no longer active.', 'APP_CLOSED');
    rejectReady(cause);
    pending.forEach(function (item) { clearTimeout(item.timer); item.reject(cause); });
    pending.clear();
    listeners.clear();
    actionListeners.clear();
    submitHandler = null;
  }
  window.addEventListener('pagehide', dispose, { once: true });

  if (window.parent === window || typeof channel !== 'string' || channel.length < 16) {
    rejectReady(error('Open this app inside a Side Input custom session.', 'NO_HOST'));
    return;
  }
  for (var [type, listener] of Object.entries(viewportEvents)) window.addEventListener(type, listener, { passive: false, capture: true });
  function hello() { post({ kind: 'ready' }); }
  hello();
  handshakeTimer = setInterval(hello, 300);
  handshakeDeadline = setTimeout(function () {
    clearInterval(handshakeTimer);
    rejectReady(error('Side Input did not initialize this app.', 'INIT_TIMEOUT'));
  }, 30000);
}());
