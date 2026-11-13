import { EXAMPLE_WORDS, InkScene, LINE_Y } from './scene.js';
import './style.css';

const element = (id) => document.getElementById(id);
const world = element('world');
const stage = element('stage');
const labels = element('mark-labels');
const composer = element('composer');
const form = element('inscription');
const word = element('word');
const formError = element('form-error');
const submit = element('submit');
const cancel = element('cancel');
const write = element('write');
const toggle = element('toggle');
const care = element('care');
const feedback = element('feedback');
const leafButtons = [...document.querySelectorAll('[data-leaf]')];
const examples = [...document.querySelectorAll('[data-word]')];
const nextLabel = element('toggle-label');
let scene;
let state;
let busy = false;
let anchor;
let pendingWrite;
let windTimer;
let feedbackTimer;
let pointer;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const motifNames = {
  wind: '风', water: '水', flower: '花', leaf: '叶', bird: '鸟',
  moon: '月', rain: '雨', mountain: '山', fish: '鱼', ink: '墨韵',
};

async function request(event) {
  const response = await fetch(event ? '/api/event' : '/api/state', {
    ...(event && { method: 'POST', body: JSON.stringify(event) }),
    headers: event ? { 'Content-Type': 'application/json' } : {},
    cache: 'no-store',
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error ?? '暂时连不上山水，请再试一次。');
  }
  return response.json();
}

function setBusy(value) {
  busy = value;
  const canInteract = Boolean(state && scene);
  toggle.disabled = value || !canInteract;
  write.disabled = value || !canInteract;
  care.disabled = value;
  cancel.disabled = value;
  submit.disabled = value;
  examples.forEach((button) => { button.disabled = value || !canInteract; });
  // Keep in-flight leaf targets focusable. The event guard prevents duplicate requests.
  leafButtons.forEach((button) => button.setAttribute('aria-disabled', String(value)));
}

function positionLeaves() {
  leafButtons.forEach((button, index) => {
    const [x, y] = scene.leafPosition(index);
    button.style.left = `${x}px`;
    button.style.top = `${y}px`;
  });
}

function update(next) {
  const marksChanged = state?.dimension !== next.dimension || state?.marks.length !== next.marks.length;
  const wasFocused = leafButtons.includes(document.activeElement);
  const scroll = next.dimension === 'scroll';
  state = next;
  scene.setState(next);
  if (marksChanged) updateInscriptions(next);
  world.dataset.view = next.dimension;
  element('dimension').textContent = scroll ? '二维 · 一卷' : '一维 · 一线';
  ['intro', 'examples', 'gesture'].forEach((id) => { element(id).hidden = scroll; });
  ['chapter', 'leaf-controls'].forEach((id) => { element(id).hidden = !scroll; });
  nextLabel.textContent = scroll ? '归弦' : '展卷';
  toggle.lastElementChild.textContent = scroll ? '←' : '→';
  positionLeaves();
  leafButtons.forEach((button, index) => { button.hidden = next.gathered[index]; });
  const gathered = next.gathered.filter(Boolean).length;
  care.hidden = gathered !== leafButtons.length || Boolean(next.wind);
  const focusNext = wasFocused && !leafButtons.includes(document.activeElement);

  const count = element('chapter-progress');
  const note = element('chapter-note');
  if (!next.wind) {
    note.textContent = gathered === 3 ? '叶已归根，看看古树会怎样回应。' : '拾起三片银杏叶，送到古树根旁。';
    count.textContent = `拾叶 ${gathered} / 3`;
  } else if (next.wind.returned < 3) {
    note.textContent = '枝梢轻动，风正把远处的叶送回来。';
    count.textContent = `风拢叶 ${next.wind.returned} / 3`;
  } else {
    note.textContent = '风送回了最后一片叶。';
    count.textContent = '三片远叶已归根';
  }

  clearTimeout(windTimer);
  if (next.wind?.next_in_ms != null) {
    windTimer = setTimeout(() => refreshWind(), next.wind.next_in_ms + 45);
  }
  return focusNext;
}

function updateInscriptions(next) {
  const list = element('inscriptions');
  element('inscriptions-panel').hidden = !next.marks.length;
  list.replaceChildren(...next.marks.map((mark) => {
    const item = document.createElement('li');
    const shape = next.dimension === 'line' ? '墨点' : motifNames[mark.motif];
    item.textContent = `${mark.text} · ${shape}`;
    return item;
  }));
}

async function refreshWind() {
  if (busy) {
    windTimer = setTimeout(refreshWind, 120);
    return;
  }
  setBusy(true);
  try {
    const next = await request();
    const returned = state.wind?.returned ?? 0;
    update(next);
    if (next.wind?.returned > returned) {
      announce(next.wind.returned === 3 ? '三片远叶已归根。' : `风送回了 ${next.wind.returned} 片叶。`);
    }
  } catch {
    windTimer = setTimeout(refreshWind, 1400);
  } finally {
    setBusy(false);
  }
}

function announce(message) {
  element('announcement').textContent = message;
}

function showFeedback(message) {
  clearTimeout(feedbackTimer);
  feedback.textContent = message;
  feedback.hidden = false;
  feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 3200);
}

async function dispatch(event, onSuccess, onError = (error) => showFeedback(error.message)) {
  if (busy) return;
  setBusy(true);
  try {
    const focusNext = update(await request(event));
    setBusy(false);
    if (focusNext) {
      const target = leafButtons.find((button) => !button.hidden) ?? (care.hidden ? write : care);
      target.focus({ preventScroll: true });
    }
    onSuccess?.();
  } catch (error) {
    setBusy(false);
    onError(error);
  }
}

function openComposer(x, y, text = '') {
  if (!state || busy || composer.open) return;
  anchor = { x, y };
  pendingWrite = null;
  word.value = text;
  formError.hidden = true;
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
  const label = document.createElement('span');
  label.className = 'mark-label';
  label.textContent = mark.text;
  label.style.left = `${clamp(mark.x * 100, 6, 94)}%`;
  label.style.top = `${(state.dimension === 'line' ? LINE_Y : mark.y) * 100}%`;
  labels.append(label);
  setTimeout(() => { label.style.opacity = '0'; }, mark.motif === 'ink' ? 1700 : 500);
  setTimeout(() => label.remove(), 2400);
  let response = '已化为画中意象';
  if (state.dimension === 'line') response = '已凝成墨点';
  else if (mark.motif === 'ink') response = '已化为墨韵';
  announce(`「${mark.text}」${response}`);
}

form.addEventListener('submit', (event) => {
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
    pendingWrite = { type: 'write', id: crypto.randomUUID(), text, ...anchor };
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

cancel.addEventListener('click', () => composer.close());
composer.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
window.visualViewport?.addEventListener('resize', positionComposer);
write.addEventListener('click', () => openComposer(.5, state.dimension === 'line' ? LINE_Y : .48));
examples.forEach((button, index) => {
  button.addEventListener('click', () => openComposer(.32 + index * .12, LINE_Y, EXAMPLE_WORDS[index]));
});
toggle.addEventListener('click', () => {
  const unrolling = state.dimension === 'line';
  dispatch({ type: unrolling ? 'unroll' : 'roll_up' }, () => {
    announce(unrolling ? '画卷已展开。' : '画卷已收成一线。');
  });
});
care.addEventListener('click', () => {
  dispatch({ type: 'care' }, () => {
    showFeedback('古树发了新芽，起风了。');
    write.focus({ preventScroll: true });
  });
});
leafButtons.forEach((button, leaf) => {
  button.addEventListener('click', () => dispatch({ type: 'gather', leaf }, () => {
    const count = state.gathered.filter(Boolean).length;
    announce(`已拾起 ${count} 片银杏叶。`);
  }));
});

stage.addEventListener('pointerdown', (event) => {
  if (!state || busy || event.button !== 0 || !event.isPrimary) return;
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, played: false };
  stage.setPointerCapture(event.pointerId);
});
stage.addEventListener('pointermove', (event) => {
  if (pointer?.id !== event.pointerId || pointer.played || state.dimension !== 'line') return;
  if (Math.abs(pointer.y - LINE_Y * scene.height) > 32) return;
  if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 11) return;
  pointer.played = true;
  scene.pluck(clamp(event.clientX / scene.width, 0, 1));
});
stage.addEventListener('pointerup', (event) => {
  if (pointer?.id !== event.pointerId) return;
  const { x, y, played } = pointer;
  pointer = null;
  if (played || Math.hypot(event.clientX - x, event.clientY - y) > 13) return;
  openComposer(clamp(x / scene.width, 0, 1), clamp(y / scene.height, 0, 1));
});
stage.addEventListener('pointercancel', () => { pointer = null; });

async function start() {
  setBusy(true);
  element('reload').hidden = true;
  try {
    const next = await request();
    scene ??= await InkScene.mount(stage);
    scene.onResize = positionLeaves;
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
