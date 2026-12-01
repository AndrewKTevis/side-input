(() => {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const stage = $('#ride-stage');
  const routeView = $('#route-view');
  const coast = $('#coast-image');
  const scene = $('#ride-scene');
  const map = $('#route-map');
  const speed = $('#ride-speed');
  const progress = $('#ride-progress');
  const toggle = $('#ride-toggle');
  const toggleLabel = $('#ride-toggle-label');
  const reset = $('#ride-reset');
  const locationLabel = $('#ride-location');
  const distanceLabel = $('#ride-distance');
  const paceLabel = $('#ride-speed-label');
  const caption = $('#ride-caption');
  const feedback = $('#ride-feedback');
  const views = [...document.querySelectorAll('button[data-view]')];
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const bridge = window.SideInput;
  const totalKm = 3.2;
  const duration = 28000;

  const stops = [
    { id: 'headland', name: 'Headland', note: 'Start at the headland', at: 0, x: .14, y: .73 },
    { id: 'bay', name: 'Wind Bay', note: 'Ride past the bay', at: .38, x: .48, y: .59 },
    { id: 'lighthouse', name: 'Lighthouse', note: 'Climb to the lighthouse', at: .76, x: .79, y: .47 },
  ];
  const stopList = $('#route-stops');
  for (const stop of stops) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.stop = stop.id;
    button.innerHTML = '<div><strong></strong><small></small></div><span></span>';
    button.querySelector('strong').textContent = stop.name;
    button.querySelector('small').textContent = stop.note;
    button.querySelector('span').textContent = (stop.at * totalKm).toFixed(2) + ' km';
    row.append(button);
    stopList.append(row);
  }
  const stopButtons = [...stopList.querySelectorAll('button')];
  const ink = '#234449';
  const coral = '#ac4d39';
  const crank = [530, 496];
  const rear = [245, 520];
  const front = [781, 520];
  const wheelRadius = 114;
  const shapes = {
    tail: new Path2D('M403 258C361 264 322 272 280 261Q300 303 362 307L422 294Z'),
    body: new Path2D('M364 268C364 238 408 210 444 221C491 234 514 263 548 236C566 221 550 193 542 171C529 136 540 108 565 98C596 86 627 102 637 126C646 152 631 173 607 201C591 220 593 236 596 265C600 302 564 333 502 344C446 351 367 318 364 268Z'),
    plumage: new Path2D('M377 290C430 306 510 325 591 272C583 309 548 332 501 345C447 351 399 327 377 290Z'),
    wing: new Path2D('M418 245C448 225 488 238 512 258C543 282 577 279 606 271C582 303 547 315 502 301C469 290 438 283 416 266C407 257 409 252 418 245Z'),
    pouch: new Path2D('M622 142C653 143 711 162 791 182C764 209 719 222 676 207C650 199 631 180 618 154Z'),
    bill: new Path2D('M619 138C640 131 704 151 790 177Q805 181 797 186C743 184 674 171 619 153Z'),
  };

  let activeView = '';
  let editable = !bridge;
  let playing = false;
  let distance = 0;
  let camera = 0;
  let previousFrame = 0;
  let frameId = 0;
  let sceneSize = null;
  let mapSize = null;
  let coastRange = 0;
  let coastTop = 0;
  let activeStop = null;
  let configuredStop = '';
  let lastDraft = '';
  let saveSequence = 0;
  let receivedState = false;

  function setLabel(element, text) {
    if (element.textContent !== text) element.textContent = text;
  }

  function prepare(canvas) {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return null;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { context, width, height };
  }

  function path(context, points, color, width) {
    context.beginPath();
    context.moveTo(...points[0]);
    for (const point of points.slice(1)) context.lineTo(...point);
    context.strokeStyle = color;
    context.lineWidth = width;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.stroke();
  }

  function ellipse(context, x, y, radiusX, radiusY, color) {
    context.beginPath();
    context.ellipse(x, y, radiusX, radiusY, 0, 0, Math.PI * 2);
    context.fillStyle = color;
    context.fill();
  }

  function paint(context, shape, color) {
    context.fillStyle = color;
    context.fill(shape);
  }

  function wheel(context, [x, y], rotation) {
    for (let spoke = 0; spoke < 14; spoke++) {
      const angle = rotation + spoke * Math.PI / 7;
      path(context, [[x, y], [x + Math.cos(angle) * (wheelRadius - 4), y + Math.sin(angle) * (wheelRadius - 4)]], '#698481', 2.8);
    }
    context.beginPath();
    context.arc(x, y, wheelRadius, 0, Math.PI * 2);
    context.strokeStyle = ink;
    context.lineWidth = 14;
    context.stroke();
    context.strokeStyle = '#afad8f';
    context.lineWidth = 4;
    context.stroke();
    ellipse(context, x, y, 10, 10, ink);
  }

  function bicycle(context, rotation) {
    ellipse(context, 515, 646, 366, 21, 'rgb(76 77 54 / .23)');
    wheel(context, rear, rotation);
    wheel(context, front, rotation);
    const seat = [429, 343], fork = [678, 354];
    for (const tube of [[rear, seat, fork], [rear, crank, seat], [crank, fork, front]]) {
      path(context, tube, ink, 14);
      path(context, tube, coral, 8);
    }
    path(context, [[662, 335], [649, 284], [678, 269], [711, 273]], ink, 11);
    path(context, [[390, 332], [453, 334]], ink, 13);
    ellipse(context, ...crank, 28, 28, ink);
    ellipse(context, ...crank, 20, 20, '#d2d4b9');
  }

  function pedal(context, phase, side, bob) {
    const foot = [crank[0] + Math.cos(phase) * 41, crank[1] + Math.sin(phase) * 41];
    const knee = [459 + Math.cos(phase) * 23, 385 + Math.sin(phase) * 24];
    path(context, [crank, foot, [foot[0] + 12, foot[1]]], ink, 6);
    path(context, [[439, 311 + bob], knee, [foot[0] - 5, foot[1] - 6], [foot[0] + 15, foot[1] - 5]], side ? '#a45333' : '#d48749', 12);
  }

  function pelican(context, rotation) {
    const bob = motion.matches ? 0 : Math.sin(rotation * 2) * 3;
    pedal(context, rotation + Math.PI, true, bob);
    pedal(context, rotation, false, bob);
    context.save();
    context.translate(0, bob);
    paint(context, shapes.tail, '#486665');
    paint(context, shapes.body, '#f9f0d9');
    paint(context, shapes.plumage, '#d9dfce');
    paint(context, shapes.wing, '#adc1b7');
    path(context, [[438, 262], [483, 277], [517, 289], [548, 285]], '#e1e5d5', 3);
    path(context, [[484, 275], [516, 293], [555, 290]], '#788f88', 2.5);
    path(context, [[562, 268], [608, 292], [687, 278]], '#b0bdb0', 10);
    paint(context, shapes.pouch, '#d99567');
    paint(context, shapes.bill, '#f1c185');
    path(context, [[631, 152], [704, 169], [785, 183]], '#9e5f46', 2.2);
    ellipse(context, 608, 137, 12, 12, '#decf9d');
    const blink = !motion.matches && Math.floor(rotation) % 39 === 31;
    ellipse(context, 611, 138, 7, blink ? 1.8 : 7, ink);
    if (!blink) ellipse(context, 613, 135, 2.5, 2.5, '#fffdf2');
    context.restore();
  }

  function resizeCoast() {
    const { naturalWidth, naturalHeight } = coast;
    if (!sceneSize || !naturalWidth || !naturalHeight) return;
    const { width, height } = sceneSize;
    const scale = Math.max(width * 1.21 / naturalWidth, height * 1.08 / naturalHeight);
    const widthPx = naturalWidth * scale, heightPx = naturalHeight * scale;
    coast.style.width = widthPx + 'px';
    coast.style.height = heightPx + 'px';
    coastRange = width - widthPx;
    coastTop = (height - heightPx) * .73;
  }

  function paintScene() {
    if (!sceneSize) return;
    const { context, width, height } = sceneSize;
    const x = coastRange * (.11 + camera * .83);
    coast.style.transform = 'translate3d(' + x + 'px,' + coastTop + 'px,0)';
    const scale = Math.min(width * .76 / 790, height * .65 / 560);
    const rotation = distance * 45 * Math.PI;
    context.clearRect(0, 0, width, height);
    context.save();
    context.translate(width * (.44 + .12 * camera) - 510 * scale, height * .805 - 646 * scale);
    context.scale(scale, scale);
    bicycle(context, rotation);
    pelican(context, rotation);
    context.restore();
  }

  function paintMap() {
    if (!mapSize) return;
    const { context, width, height } = mapSize;
    const routeColor = '#0b57d0';
    context.clearRect(0, 0, width, height);
    context.fillStyle = '#c7dce0';
    context.fillRect(0, 0, width, height);
    context.beginPath();
    context.moveTo(0, height * .62);
    context.bezierCurveTo(width * .2, height * .51, width * .36, height * .24, width * .58, height * .47);
    context.bezierCurveTo(width * .77, height * .63, width * .8, height * .15, width, height * .18);
    context.lineTo(width, height);
    context.lineTo(0, height);
    context.closePath();
    context.fillStyle = '#e4e7ce';
    context.fill();
    context.lineWidth = 1.5;
    context.strokeStyle = '#a0bdb6';
    context.stroke();

    const positions = stops.map(stop => [width * stop.x, height * stop.y]);
    context.beginPath();
    context.moveTo(...positions[0]);
    context.bezierCurveTo(width * .27, height * .62, width * .37, height * .54, ...positions[1]);
    context.bezierCurveTo(width * .64, height * .73, width * .73, height * .65, ...positions[2]);
    context.quadraticCurveTo(width * .85, height * .30, width * .93, height * .30);
    context.lineCap = 'round';
    context.lineWidth = 9;
    context.strokeStyle = '#fffdf2';
    context.stroke();
    context.lineWidth = 3.5;
    context.strokeStyle = routeColor;
    context.stroke();
    for (let index = 0; index < stops.length; index++) {
      const [x, y] = positions[index];
      const selected = stops[index] === activeStop;
      ellipse(context, x, y, selected ? 10 : 7, selected ? 10 : 7, '#fffdf2');
      ellipse(context, x, y, selected ? 6 : 4, selected ? 6 : 4, selected ? routeColor : '#516477');
    }
  }

  function updateReadouts() {
    const stop = distance >= stops[2].at ? stops[2] : distance >= stops[1].at ? stops[1] : stops[0];
    if (activeStop !== stop) {
      activeStop = stop;
      setLabel(locationLabel, stop.name);
      for (const button of stopButtons) {
        if (button.dataset.stop === stop.id) button.setAttribute('aria-current', 'location');
        else button.removeAttribute('aria-current');
      }
      if (activeView === 'route') paintMap();
    }
    const position = Math.round(distance * 1000);
    const kilometers = (distance * totalKm).toFixed(2) + ' km';
    if (progress.valueAsNumber !== position) progress.value = String(position);
    setLabel(distanceLabel, kilometers);
    if (progress.getAttribute('aria-valuetext') !== kilometers) progress.setAttribute('aria-valuetext', kilometers);
    const pace = speed.valueAsNumber.toFixed(1) + '×';
    setLabel(paceLabel, pace);
    if (speed.getAttribute('aria-valuetext') !== pace) speed.setAttribute('aria-valuetext', pace);
  }

  function updateTransport() {
    const inMotion = playing && activeView === 'ride';
    toggle.setAttribute('aria-pressed', String(inMotion));
    setLabel(toggleLabel, inMotion ? 'Pause' : distance >= 1 ? 'Restart' : distance > 0 ? 'Resume' : 'Start');
    for (const control of [toggle, reset, speed, progress, ...stopButtons]) control.disabled = !editable;
  }

  function resize() {
    if (activeView === 'ride') { sceneSize = prepare(scene); resizeCoast(); paintScene(); }
    else { mapSize = prepare(map); paintMap(); }
  }

  function queueFrame() {
    if (!frameId && activeView === 'ride' && document.visibilityState !== 'hidden') frameId = requestAnimationFrame(tick);
  }

  function tick(now) {
    frameId = 0;
    if (playing && previousFrame) {
      const elapsed = Math.min(now - previousFrame, 60);
      distance = Math.min(1, distance + elapsed * speed.valueAsNumber / duration);
      if (distance >= 1) { playing = false; updateTransport(); }
    }
    previousFrame = playing ? now : 0;
    camera += (distance - camera) * .19;
    if (motion.matches || Math.abs(distance - camera) < .0006) camera = distance;
    updateReadouts();
    paintScene();
    if (playing || camera !== distance) queueFrame();
  }

  function setPlaying(value) {
    playing = value;
    previousFrame = 0;
    updateTransport();
    if (value) queueFrame();
  }

  function seek(position, snap = false) {
    distance = Math.max(0, Math.min(1, position));
    if (snap || motion.matches || activeView !== 'ride') camera = distance;
    updateReadouts();
    updateTransport();
    if (activeView === 'ride') { paintScene(); queueFrame(); }
  }

  function showView(view) {
    if (view === activeView) return;
    activeView = view;
    previousFrame = 0;
    stage.hidden = view !== 'ride';
    routeView.hidden = view !== 'route';
    (view === 'ride' ? stage : routeView).classList.add('view-enter');
    for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.view === view));
    updateTransport();
    resize();
    if (view === 'ride' && playing) queueFrame();
    else { cancelAnimationFrame(frameId); frameId = 0; }
  }

  function snapshot() {
    return { screen: activeView, stop: activeStop.id, progress: Number(distance.toFixed(3)), speed: speed.valueAsNumber };
  }

  function record(type) {
    if (!bridge || !editable) return;
    const data = snapshot();
    lastDraft = JSON.stringify(data);
    const sequence = ++saveSequence;
    feedback.hidden = true;
    bridge.saveDraft(data).catch(() => {
      if (sequence !== saveSequence) return;
      setLabel(feedback, 'Changes not saved. Check the connection.');
      feedback.hidden = false;
    });
    bridge.emit('ride.' + type, data).catch(() => {});
  }

  for (const button of views) button.onclick = () => {
    if (button.dataset.view === activeView) return;
    showView(button.dataset.view);
    record('view');
  };
  for (const button of stopButtons) button.onclick = () => {
    setPlaying(false);
    seek(stops.find(stop => stop.id === button.dataset.stop).at);
    record('station');
  };
  toggle.onclick = () => {
    if (activeView !== 'ride') showView('ride');
    else if (playing) { setPlaying(false); record('pause'); return; }
    if (distance >= 1) seek(0, true);
    setPlaying(true);
    record('play');
  };
  reset.onclick = () => { setPlaying(false); seek(0); record('reset'); };
  progress.oninput = () => { setPlaying(false); seek(progress.valueAsNumber / 1000); };
  progress.onchange = () => record('seek');
  speed.oninput = updateReadouts;
  speed.onchange = () => record('speed');
  coast.addEventListener('load', () => { resizeCoast(); paintScene(); });
  window.addEventListener('resize', resize);
  if ('ResizeObserver' in window) new ResizeObserver(resize).observe($('.ride-workspace'));
  document.addEventListener('visibilitychange', () => {
    previousFrame = 0;
    if (document.visibilityState === 'hidden') { cancelAnimationFrame(frameId); frameId = 0; }
    else if (playing || camera !== distance) queueFrame();
  });

  showView('ride');
  updateReadouts();
  if (bridge) {
    $('.ride-app').classList.add('embedded');
    setLabel($('#ride-title'), 'Pelican Ride');
    bridge.onSubmit?.(snapshot);
    bridge.onState((state, { draft, session }) => {
      editable = session?.status === 'open';
      if (!editable) setPlaying(false);
      if (draft && JSON.stringify(draft) !== lastDraft) {
        lastDraft = JSON.stringify(draft);
        if (Number.isFinite(draft.speed)) speed.value = String(draft.speed);
        if (Number.isFinite(draft.progress)) seek(draft.progress, true);
        if (draft.screen === 'ride' || draft.screen === 'route') showView(draft.screen);
      }
      const config = state || {};
      setLabel($('#ride-title'), typeof config.title === 'string' && config.title.trim() ? config.title.slice(0, 90) : 'Pelican Ride');
      const message = typeof config.caption === 'string' ? config.caption.slice(0, 150).trim() : '';
      setLabel(caption, message);
      caption.hidden = !message;
      const stop = stops.find(item => item.id === config.stop);
      if (stop && configuredStop !== stop.id) {
        setPlaying(false);
        seek(stop.at);
      }
      configuredStop = stop?.id || '';
      if (config.screen === 'ride' || config.screen === 'route') showView(config.screen);
      if (!receivedState && editable && !draft && config.autoplay === true && !motion.matches) setPlaying(true);
      receivedState = true;
      updateTransport();
    });
    bridge.ready.catch(() => { setLabel(feedback, 'Could not connect to Side Input.'); feedback.hidden = false; });
  } else if (!motion.matches) setPlaying(true);
})();
