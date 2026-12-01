import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { writingSampleColors } from '../public/palette.js';
import { SideInputClient, qrPng } from '../sdk/node.mjs';
import { temporaryRun } from '../src/temporary.mjs';
import { pelicanRideTask } from './pelican-ride/bundle.mjs';

const clips = [
  { id: 'headland', title: 'Headland', note: 'Wide shot of the coast.', seconds: 5, palette: 'blue' },
  { id: 'bay', title: 'Follow shot', note: 'Follow the rider along the bay.', seconds: 7, palette: 'dusk' },
  { id: 'lighthouse', title: 'Lighthouse close', note: 'End on a single sweep.', seconds: 4, palette: 'night' },
];
const pickup = { id: 'pickup', title: 'Pickup shot', note: 'A low shot over the water.', seconds: 3, palette: 'blue' };
const acceptedPalettes = new Set(['blue', 'dusk', 'night']);

function motionUI(clip) {
  const actions = [{ id: 'motion-restart', label: 'Restart' }];
  if (clip) actions.push({ id: 'motion-pause', label: 'Pause' });
  return {
    toolbar: { primary: actions },
    panel: {
      title: 'Preview notes',
      text: clip ? 'Shot ' + clip.title : '',
      fields: [
        { id: 'lighting', type: 'select', label: 'Light', options: [
          { value: 'keep', label: 'Keep' }, { value: 'soften', label: 'Soften' }, { value: 'strengthen', label: 'Brighten' },
        ] },
        { id: 'note', type: 'text', label: 'Change' },
      ],
    },
  };
}

function writingTask(title = 'Writing pad') {
  return {
    kind: 'sketch', title,
    instructions: 'Write or sketch. Pinch to zoom.',
    config: {
      width: 1080, height: 1480, background: '#fcfbf7', pressure: true,
      colors: writingSampleColors,
    },
    ui: {
      toolbar: {
        primary: ['pen', 'marker', 'eraser', 'arrow', 'undo', 'pan', 'colors', 'width'],
        more: ['finger', 'rectangle', 'redo', 'fit', 'clear'],
      },
    },
  };
}

export function openWritingExperience(pad, owner, { title, activate = false, ...options } = {}) {
  return pad.create({ ...writingTask(title), owner, requestId: 'writing', activate }, options);
}

export async function openRideExperience(pad, owner) {
  return pad.create({ ...await pelicanRideTask(), owner, requestId: 'ride', activate: false });
}

const tasks = {
  writing: writingTask,
  annotation: () => ({
    kind: 'annotate', title: 'Dashboard markup',
    imagePath: fileURLToPath(new URL('./sample-dashboard.png', import.meta.url)),
    instructions: 'Mark areas to change.',
    ui: { toolbar: {
      primary: ['pen', 'marker', 'eraser', 'arrow', 'undo', 'pan', 'colors', 'width'],
      more: ['finger', 'rectangle', 'redo', 'fit', 'clear'],
    } },
  }),
  choice: () => ({
    kind: 'choice', title: 'Choose a layout',
    config: { options: [
      { id: 'compact', label: 'Compact', description: 'Fit more on screen.' },
      { id: 'roomy', label: 'Spacious', description: 'Leave more room around each item.' },
    ] },
  }),
  controls: () => ({
    kind: 'controls', title: 'Playback settings',
    config: { fields: [
      { id: 'speed', label: 'Speed', type: 'range', min: 0.5, max: 2, step: 0.25, value: 1 },
      { id: 'loop', label: 'Loop', type: 'toggle', value: true },
      { id: 'view', label: 'View', type: 'select', value: 'overview',
        options: [{ value: 'overview', label: 'Overview' }, { value: 'detail', label: 'Detail' }] },
      { id: 'step', label: 'Step forward', type: 'button' },
    ] },
  }),
  ride: pelicanRideTask,
  workbench: async () => {
    const [page, coast] = await Promise.all([
      readFile(new URL('./experience/workbench.html', import.meta.url), 'utf8'),
      readFile(new URL('./pelican-ride/coast.webp', import.meta.url)),
    ]);
    const html = page.replace('/* shot-art */', () => ':root { --photo:url("data:image/webp;base64,' + coast.toString('base64') + '"); }');
    return {
      kind: 'custom', title: 'Shot board', outputName: 'Shot board',
      config: { html, initialState: { clips, brief: 'Reorder the shots with the handle or the arrow buttons.' } },
      ui: { panel: { title: 'Shot notes', fields: [{ id: 'focus', type: 'text', label: 'Change' }] } },
    };
  },
  motion: async () => ({
    kind: 'custom', title: 'Lighthouse preview', outputName: 'Lighthouse preview',
    config: {
      html: await readFile(new URL('./experience/motion.html', import.meta.url), 'utf8'),
      initialState: { seconds: 6, palette: 'night', autoplay: true, caption: 'Scrub the timeline to inspect a frame.' },
    },
    ui: motionUI(),
  }),
};

const sampleGroups = new Map([
  ['writing', ['writing']], ['annotation', ['annotation']], ['choice', ['choice']], ['controls', ['controls']],
  ['ride', ['ride']], ['preview', ['workbench', 'motion']], ['all', Object.keys(tasks)],
]);

export async function openExperience(pad, { owner, sample = 'all' } = {}) {
  const names = sampleGroups.get(sample);
  if (!names) throw new Error('Choose one of ' + [...sampleGroups.keys()].join(', ') + '.');
  const taskOwner = owner ?? 'side-input-experience-' + randomUUID();
  const definitions = await Promise.all(names.map(async name => [name, await tasks[name]()]));
  const sessions = new Map();
  try {
    // The newest task appears first. Create the sessions in reverse viewing order.
    for (const [name, task] of definitions.toReversed()) {
      sessions.set(name, await pad.create({ ...task, owner: taskOwner, requestId: name, activate: false }));
    }
    return Object.fromEntries(names.map(name => [name, sessions.get(name)]));
  } catch (error) {
    // A caller-supplied owner may refer to a previously opened review.
    if (owner == null) {
      await Promise.allSettled([...sessions.values()].map(async ({ id }) => {
        await pad.update(id, { status: 'cancelled' });
        await pad.finish(id);
      }));
    }
    throw error;
  }
}

export async function followExperience(pad, sessions, { report = () => {}, signal } = {}) {
  const bench = sessions.workbench?.id;
  const motion = sessions.motion?.id;
  const motionTitle = sessions.motion?.title || 'Lighthouse preview';
  const remaining = new Map(Object.entries(sessions).map(([name, session]) => [session.id, name]));
  const received = new Set();
  let cursor = 0;

  async function changeWorkbench(state) {
    if (!remaining.has(bench)) return;
    try { await pad.updateState(bench, state, { signal }); }
    catch (error) { if (error.code !== 'SESSION_CLOSED') throw error; }
  }

  async function handleWorkbenchEvent(event) {
    const legacyPickup = event.type === 'workspace.action' && event.data?.id === 'add-pickup';
    if (event.type === 'experience.pickup' || legacyPickup) {
      const { state } = await pad.getState(bench, { signal });
      const shots = state.clips ?? clips;
      if (shots.some(clip => clip.id === pickup.id)) return;
      await changeWorkbench({ ...state, clips: [...shots, pickup], ...(legacyPickup ? { notice: 'Pickup shot added.' } : {}) });
      report({ type: 'updated', session: 'workbench', change: 'pickup' });
    } else if (event.type === 'experience.preview') {
      const { state } = await pad.getState(bench, { signal });
      const clip = (state.clips ?? clips).find(item => item.id === event.data?.clip);
      if (!clip || !Number.isFinite(event.data?.seconds)) return;
      const seconds = Math.max(2, Math.min(15, event.data.seconds));
      if (remaining.has(motion)) {
        try {
          const { state: current } = await pad.getState(motion, { signal });
          await pad.updateState(motion, {
            ...current, title: clip.title + ' preview',
            palette: acceptedPalettes.has(clip.palette) ? clip.palette : 'night',
            seconds, caption: 'Adjust the sweep.',
          }, { signal });
          await pad.update(motion, { ui: motionUI(clip) }, { signal });
          await changeWorkbench({ ...state, notice: `Open ${motionTitle} to see the update.` });
          report({ type: 'updated', session: 'motion', clip: clip.id, seconds });
          return;
        } catch (error) { if (error.code !== 'SESSION_CLOSED') throw error; }
      }
      await changeWorkbench({ ...state, notice: 'The preview task has ended.' });
    }
  }

  async function readWorkbenchEvents() {
    let batch;
    do {
      batch = await pad.events(bench, { after: cursor, signal });
      for (const event of batch.events) {
        await handleWorkbenchEvent(event);
        cursor = event.id;
      }
    } while (cursor < batch.latestCursor);
  }

  async function collect(id) {
    if (!received.has(id)) {
      const result = await pad.result(id, { signal });
      if (result.status === 'open') return;
      const data = result.result?.data;
      const input = data?.strokes ? { width: data.width, height: data.height, strokeCount: data.strokes.length } : data;
      report({ type: 'received', session: remaining.get(id), status: result.status, data: input, notes: result.notes });
      received.add(id);
    }
    await pad.finish(id, { signal });
    remaining.delete(id);
  }

  let retries = 0;
  while (remaining.size) {
    try {
      for await (const change of pad.changes({ signal })) {
        if (change.type === 'sync') {
          if (remaining.has(bench)) await readWorkbenchEvents();
          for (const id of remaining.keys()) await collect(id);
        } else if (remaining.has(change.sessionId)) {
          if (change.sessionId === bench && change.type === 'input.event') await readWorkbenchEvents();
          if (change.type === 'session.completed' || change.type === 'session.updated') await collect(change.sessionId);
        }
        retries = 0;
        if (!remaining.size) return;
      }
      throw new Error('The example lost its connection to Side Input.');
    } catch (error) {
      if (signal?.aborted || (error.status && error.status < 500) || ++retries >= 3) throw error;
      await delay(250 * retries, undefined, { signal });
    }
  }
}

async function main() {
  const argument = process.argv[2];
  if (argument === '--help') {
    process.stdout.write('node examples/experience.mjs [' + [...sampleGroups.keys()].join('|') + ']\n');
    return;
  }
  if (process.argv.length > 3) throw new Error('Choose one example group.');
  const pad = new SideInputClient({ temporary: true });
  const sessions = await openExperience(pad, { sample: argument });
  const connection = pad.connection;
  const [first, ...other] = Object.values(sessions);
  const url = new URL(other.length ? first.launch.baseUrl : first.launch.url);
  url.searchParams.set('open', '1');
  const qrPath = path.join(temporaryRun(connection.dataDir), 'side-input-' + first.id + '.png');
  await writeFile(qrPath, qrPng(url.href));
  const report = data => process.stdout.write(JSON.stringify(data) + '\n');
  report({
    type: 'ready', url: url.href, qrPath,
    ip: first.launch.ip, port: first.launch.port,
    networkHint: first.launch.networkHint,
    sessions: Object.fromEntries(Object.entries(sessions).map(([name, task]) => [name, { id: task.id, title: task.title, url: task.launch.url }])),
  });
  const current = new SideInputClient({ url: connection.url, token: connection.token, dataDir: connection.dataDir });
  await followExperience(current, sessions, { report });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
}
