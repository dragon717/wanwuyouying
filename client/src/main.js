import { InkScene } from './scene.js';
import { LINE_Y, clamp, inWater, terrain } from './terrain.js';
import './style.css';

const element = (id) => document.getElementById(id);
const world = element('world');
const stage = element('stage');
const labels = element('mark-labels');
const composer = element('composer');
const word = element('word');
const formError = element('form-error');
const toggle = element('toggle');
const wake = element('wake');
const examples = [...document.querySelectorAll('[data-word]')];
const motifNames = {
  wind: '风', water: '水', flower: '花', leaf: '叶', bird: '燕',
  moon: '月', rain: '雨', mountain: '山', fish: '鱼', ink: '墨韵',
};
let scene, state, anchor, pointer, pendingWrite, reading;
let busy = false;
let poll, feedbackTimer, noteTimer;
let selectedMark;

async function request(event, signal) {
  const response = await fetch(event ? '/api/event' : '/api/state', {
    ...(event && { method: 'POST', body: JSON.stringify(event), headers: { 'Content-Type': 'application/json' } }),
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(7000)]) : AbortSignal.timeout(7000),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error ?? '暂时连不上山水，请再试一次。');
  }
  return response.json();
}

function setBusy(value) {
  busy = value;
  for (const button of [toggle, element('write'), ...examples]) button.disabled = busy || !state;
  element('cancel').disabled = busy;
  element('submit').disabled = busy;
  wake.disabled = busy;
}

function announce(message) {
  element('announcement').textContent = message;
}

function note(message) {
  clearTimeout(noteTimer);
  element('chapter-note').textContent = message;
  announce(message);
  noteTimer = setTimeout(() => { element('chapter-note').textContent = '轻点落字，拖动拂风。'; }, 6800);
}

function update(next) {
  const previous = state;
  state = next;
  scene.setState(next);
  const scroll = next.dimension === 'scroll';
  if (previous?.dimension !== next.dimension) {
    world.dataset.view = next.dimension;
    element('dimension').textContent = scroll ? '二维 · 山谷' : '一维 · 墨线';
    for (const id of ['intro', 'examples', 'gesture']) element(id).hidden = scroll;
    element('chapter').hidden = !scroll;
    element('toggle-label').textContent = scroll ? '归弦' : '展卷';
  }
  if (previous?.dimension !== next.dimension || previous?.marks.length !== next.marks.length) {
    element('inscriptions-panel').hidden = next.marks.length === 0;
    element('inscriptions').replaceChildren(...next.marks.map((mark) => {
      const item = document.createElement('li');
      item.textContent = mark.text + ' · ' + (scroll ? motifNames[mark.motif] : '墨点');
      return item;
    }));
  }
  if (scroll && previous?.valley && next.valley) {
    if (!previous.valley.breeze_since && next.valley.breeze_since) note('枝梢舒展开了。风也开始替树拢叶。');
    else if (next.valley.flights.some((flight) => !previous.valley.flights.some((old) => old.starts === flight.starts))) {
      note('燕子衔起了花籽。');
    } else if (next.valley.plants.length > previous.valley.plants.length && previous.valley.flights.length) {
      note('花籽落在了溪岸。');
    }
  }
  schedule();
}

function schedule(delay) {
  clearTimeout(poll);
  if (state?.valley?.next_change == null) return;
  poll = setTimeout(refresh, delay ?? Math.max(85, state.valley.next_change - scene.now() + 35));
}

async function refresh() {
  if (busy) {
    schedule(100);
    return;
  }
  const read = new AbortController();
  reading = read;
  try {
    const next = await request(null, read.signal);
    if (!read.signal.aborted) update(next);
  } catch {
    if (!read.signal.aborted) schedule(1000);
  } finally {
    if (reading === read) reading = null;
  }
}

function showFeedback(message) {
  clearTimeout(feedbackTimer);
  const feedback = element('feedback');
  feedback.textContent = message;
  feedback.hidden = false;
  feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 3200);
}

async function dispatch(event, onSuccess, onError = (error) => showFeedback(error.message)) {
  if (busy) return;
  reading?.abort();
  setBusy(true);
  try {
    update(await request(event));
    setBusy(false);
    onSuccess?.();
  } catch (error) {
    setBusy(false);
    onError(error);
    schedule();
  }
}

function openComposer(x, y, text = '') {
  if (!state || busy || composer.open) return;
  const [u, v] = scene.normalized(x, y);
  anchor = { x: x / scene.width, y: y / scene.height, u, v };
  pendingWrite = null;
  selectedMark = state.dimension === 'scroll' ? scene.wakeAt(x, y) : null;
  wake.hidden = !selectedMark;
  if (selectedMark) wake.textContent = '唤' + motifNames[selectedMark.motif];
  word.value = text;
  formError.hidden = true;
  const place = inWater([u, v], state.valley?.rocks) ? '溪面' : v < .48 ? '山间' : '岸边';
  element('ground-note').textContent = state.dimension === 'line' ? '这一笔会先留在线上。' : place;
  composer.showModal();
  positionComposer();
  word.focus({ preventScroll: true });
  if (text) word.select();
}

function positionComposer() {
  if (!composer.open) return;
  const { x, y } = anchor;
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const left = viewport?.offsetLeft ?? 0;
  const width = viewport?.width ?? window.innerWidth;
  const height = viewport?.height ?? window.innerHeight;
  composer.style.maxHeight = `${height - 24}px`;
  const bounds = composer.getBoundingClientRect();
  const roomBelow = top + height - y * scene.height;
  const targetTop = roomBelow > bounds.height + 35
    ? y * scene.height + 23 : y * scene.height - bounds.height - 23;
  composer.style.left = `${clamp(x * scene.width - bounds.width / 2, left + 12, left + width - bounds.width - 12)}px`;
  composer.style.top = `${clamp(targetTop, top + 12, top + height - bounds.height - 12)}px`;
}

function showWritten(mark) {
  const line = state.dimension === 'line';
  const [x, y] = line ? [(mark.line_x ?? mark.x) * scene.width, LINE_Y * scene.height]
    : scene.screen([mark.x, mark.y]);
  const label = document.createElement('span');
  label.className = 'mark-label';
  label.textContent = mark.text;
  label.style.left = clamp(x, 25, scene.width - 25) + 'px';
  label.style.top = clamp(y, 45, scene.height - 5) + 'px';
  labels.append(label);
  setTimeout(() => { label.style.opacity = '0'; }, 620);
  setTimeout(() => label.remove(), 1350);
  announce('「' + mark.text + '」' + (line ? '凝成了墨点' : '入了画卷'));
}

element('inscription').addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy) return;
  const text = word.value.trim();
  if (!text || [...text].length > 32) {
    formError.textContent = '请写 1 至 32 个字。';
    formError.hidden = false;
    return;
  }
  formError.hidden = true;
  if (pendingWrite?.text !== text) {
    pendingWrite = { type: 'write', id: crypto.randomUUID(), text, x: anchor.u, y: anchor.v };
    if (state.dimension === 'line') pendingWrite.line_x = clamp(anchor.x);
  }
  const eventToSend = pendingWrite;
  dispatch(eventToSend, () => {
    composer.close();
    const mark = state.marks.find(({ id }) => id === eventToSend.id);
    if (mark) showWritten(mark);
  }, (error) => {
    formError.textContent = error.message;
    formError.hidden = false;
    word.focus();
  });
});

element('cancel').addEventListener('click', () => composer.close());
composer.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
window.visualViewport?.addEventListener('resize', positionComposer);
element('write').addEventListener('click', () => {
  openComposer(scene.width * .51, scene.height * (state.dimension === 'line' ? LINE_Y : .70));
});
examples.forEach((button, index) => {
  button.addEventListener('click', () => openComposer(scene.width * (.32 + index * .12), scene.height * LINE_Y, button.dataset.word));
});
toggle.addEventListener('click', () => {
  const unrolling = state.dimension === 'line';
  dispatch({ type: unrolling ? 'unroll' : 'roll_up' }, () => announce(unrolling ? '画卷已展开。' : '画卷收成了一线。'));
});

function view(u) {
  scene.pan(scene.width * .5 - scene.screen([u, .5])[0]);
}

wake.addEventListener('click', () => {
  if (!selectedMark) return;
  const id = selectedMark.id;
  dispatch({ type: 'wake', id }, () => composer.close(), (error) => {
    formError.textContent = error.message;
    formError.hidden = false;
  });
});

element('view-stream').addEventListener('click', () => view(.38));
element('view-tree').addEventListener('click', () => view(terrain.root[0]));

function local(event) {
  const rect = stage.getBoundingClientRect();
  return [event.clientX - rect.left, event.clientY - rect.top];
}

stage.addEventListener('pointerdown', (event) => {
  if (!state || busy || event.button !== 0 || !event.isPrimary) return;
  const [x, y] = local(event);
  pointer = { id: event.pointerId, x, y, at: scene.normalized(x, y), played: false };
  stage.setPointerCapture(event.pointerId);
});
stage.addEventListener('pointermove', (event) => {
  if (pointer?.id !== event.pointerId || pointer.played || state.dimension !== 'line') return;
  const [x, y] = local(event);
  if (Math.abs(pointer.y - LINE_Y * scene.height) > 32 || Math.hypot(x - pointer.x, y - pointer.y) < 11) return;
  pointer.played = true;
  scene.pluck(clamp(x / scene.width));
});
stage.addEventListener('pointerup', (event) => {
  if (pointer?.id !== event.pointerId) return;
  const down = pointer;
  pointer = null;
  const [x, y] = local(event);
  if (down.played) return;
  const scroll = state.dimension === 'scroll';
  if (Math.hypot(x - down.x, y - down.y) > 13) {
    if (scroll) {
      const [u, v] = down.at;
      dispatch({ type: 'stir', x: u, y: v, to: scene.normalized(x, y) });
    }
    return;
  }
  openComposer(down.x, down.y);
  if (scroll && (inWater(down.at, state.valley?.rocks) || scene.leafAt(down.at))) {
    const [u, v] = down.at;
    dispatch({ type: 'touch', x: u, y: v }, null, () => {});
  }
});
stage.addEventListener('pointercancel', () => { pointer = null; });
stage.addEventListener('wheel', (event) => {
  if (state?.dimension !== 'scroll' || scene.cover.min === 0 || event.ctrlKey) return;
  event.preventDefault();
  scene.pan(-(event.deltaX || event.deltaY));
}, { passive: false });

async function start() {
  setBusy(true);
  element('reload').hidden = true;
  try {
    const next = await request();
    scene ??= await InkScene.mount(stage);
    const resize = () => {
      element('view-controls').hidden = scene.cover.min > -24;
    };
    scene.onResize = resize;
    resize();
    update(next);
  } catch {
    showFeedback('画卷暂时打不开，请重新连接。');
    element('reload').hidden = false;
  } finally {
    setBusy(false);
  }
}

element('reload').addEventListener('click', start);
start();
