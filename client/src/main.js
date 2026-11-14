import { InkScene } from './scene.js';
import { LETTERING } from './ink-landing.js';
import { clamp, inWater, projectOnInk, terrain } from './terrain.js';
import motifTerms from './motifs.json';
import './lettering-fonts.css';
import './style.css';

const element = (id) => document.getElementById(id);
const world = element('world');
const stage = element('stage');
const targets = element('mark-targets');
const lineWord = element('line-word');
const composer = element('composer');
const word = element('word');
const wordMeasure = document.createElement('canvas').getContext('2d');
const formError = element('form-error');
const submit = element('submit');
const cancel = element('cancel');
const toggle = element('toggle');
const write = element('write');
const wake = element('wake');
const studyTools = element('study-tools');
const toolButtons = [...studyTools.querySelectorAll('[data-tool]')];
const inkPathControl = element('ink-path-control');
const markButtons = new Map();
const wakeable = ['wind', 'water', 'rain'];
const motifNames = {
  wind: '风', water: '水', flower: '花', leaf: '叶', bird: '燕',
  moon: '月', rain: '雨', mountain: '山', fish: '鱼', ink: '墨韵',
};
let scene, state, anchor, pointer, pendingWrite, reading;
let busy = false;
let poll, feedbackTimer, noteTimer;
let selectedMark, returnFocus;
let lineMark, lineTimer;
let composing = false;
let activeTool = '';
const toolHint = {
  brush: '点纸面落字，字会留在墨线上。',
  paperweight: '轻拨或划过墨线，听它回响。',
  inkstone: '点墨阶让行者走过去，或按左右方向键。',
};

function motifFor(text) {
  for (let index = 0; index < text.length; index++) {
    const match = motifTerms.chinese.find(([term]) => text.startsWith(term, index));
    if (match) return match[1];
  }
  for (const token of text.split(/[^A-Za-z]+/)) {
    const match = motifTerms.english.find(([term]) => token.toLowerCase() === term);
    if (match) return match[1];
  }
  return 'ink';
}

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
  const editing = !composer.hidden;
  for (const button of [toggle, write, inkPathControl, ...toolButtons]) button.disabled = busy || editing || !state;
  cancel.disabled = busy;
  submit.disabled = busy;
  wake.disabled = busy;
  for (const button of markButtons.values()) button.disabled = busy || editing;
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

function update(next, landing) {
  const previous = state;
  state = next;
  scene.setState(next, landing);
  const scroll = next.dimension === 'scroll';
  if (previous?.dimension !== next.dimension) {
    world.dataset.view = next.dimension;
    write.hidden = !scroll;
    studyTools.hidden = scroll;
    element('intro').hidden = scroll;
    syncLineTools();
    element('chapter').hidden = !scroll;
    element('toggle-label').textContent = scroll ? '归弦' : '展卷';
    targets.hidden = !scroll;
    hideLineWord();
    if (previous) closeComposer();
  }
  if (scroll) {
    next.marks.forEach((mark, index) => {
      if (!markButtons.has(mark.id)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mark-target';
        button.disabled = busy || !composer.hidden;
        button.addEventListener('click', () => {
          const current = state.marks.find(({ id }) => id === mark.id);
          if (current) openComposer(...scene.markScreen(current), current);
        });
        markButtons.set(mark.id, button);
        targets.append(button);
      }
      markButtons.get(mark.id).setAttribute('aria-label', `编辑第 ${index + 1} 笔 · ${motifNames[mark.motif]}`);
    });
    positionTargets();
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
    const landing = event.type === 'revise' ? { id: event.id, point: anchor.point } : null;
    update(await request(event), landing);
    setBusy(false);
    onSuccess?.();
  } catch (error) {
    setBusy(false);
    onError(error);
    schedule();
  }
}

function openComposer(x, y, mark = null) {
  if (!state || busy || !composer.hidden) return;
  const [u, v] = scene.normalized(x, y);
  anchor = { lineX: x / scene.width, point: [u, v] };
  pendingWrite = null;
  returnFocus = document.activeElement;
  selectedMark = mark;
  composing = false;
  if (mark && wakeable.includes(mark.motif)) wake.textContent = '唤' + motifNames[mark.motif];
  submit.textContent = mark ? '改字' : '落墨';
  word.value = mark?.text ?? '';
  formError.hidden = true;
  composer.hidden = false;
  setBusy(false);
  hideLineWord();
  updateLettering();
  word.focus({ preventScroll: true });
}

function closeComposer(restoreFocus = false) {
  if (composer.hidden) return;
  composer.hidden = true;
  word.value = '';
  composing = false;
  setBusy(busy);
  if (restoreFocus) {
    const fallback = state.dimension === 'line' ? inkPathControl : write;
    const target = returnFocus instanceof HTMLButtonElement && !returnFocus.disabled && !returnFocus.closest('[hidden]')
      ? returnFocus : markButtons.get(selectedMark?.id) ?? fallback;
    target.focus({ preventScroll: true });
  }
  returnFocus = null;
  selectedMark = null;
}

function updateLettering() {
  if (word.value.includes('\n')) {
    const start = word.value.slice(0, word.selectionStart).replaceAll('\n', '').length;
    const end = word.value.slice(0, word.selectionEnd).replaceAll('\n', '').length;
    word.value = word.value.replaceAll('\n', '');
    word.setSelectionRange(start, end);
  }
  const text = word.value.trim();
  const original = text === selectedMark?.text;
  const motif = original ? selectedMark.motif : motifFor(text);
  const [family, color] = LETTERING[motif] ?? LETTERING.ink;
  composer.style.setProperty('--letter-face', `"${family}"`);
  composer.style.setProperty('--letter-ink', color);
  wake.hidden = !original || !wakeable.includes(selectedMark.motif);
  formError.hidden = true;
  positionComposer();
}

function showFormError(message) {
  formError.textContent = message;
  formError.hidden = false;
  positionComposer();
  word.focus({ preventScroll: true });
}

function positionComposer() {
  if (composer.hidden) return;
  const line = state.dimension === 'line';
  const [x, y] = line ? [anchor.lineX * scene.width, scene.lineY(anchor.lineX * scene.width)]
    : scene.screen(anchor.point);
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft ?? 0) + 12;
  const widthAvailable = Math.max(1, (viewport?.width ?? scene.width) - 24);
  const top = (viewport?.offsetTop ?? 0) + 12;
  const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? scene.height) - 12;
  word.style.removeProperty('font-size');
  const style = getComputedStyle(word);
  const naturalSize = parseFloat(style.fontSize);
  wordMeasure.font = `${style.fontWeight} ${naturalSize}px ${style.fontFamily}`;
  const glyphs = wordMeasure.measureText(word.value || word.placeholder);
  const paddingX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const textWidth = Math.max(glyphs.width, glyphs.actualBoundingBoxLeft + glyphs.actualBoundingBoxRight);
  const needed = textWidth + paddingX + 4;
  const width = Math.min(widthAvailable, clamp(Math.ceil(needed), line ? 150 : 170, line ? 360 : 520));
  composer.style.width = `${width}px`;
  const boxLeft = clamp(x - width / 2, left, left + widthAvailable - width);
  composer.style.left = `${boxLeft}px`;
  const paddingY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const lineHeight = parseFloat(style.lineHeight);
  const controls = composer.offsetHeight - word.offsetHeight;
  const lineCeiling = line ? Math.min(bottom - controls, scene.lineClearance(boxLeft, boxLeft + width)) : bottom - controls;
  const availableHeight = Math.max(44, lineCeiling - top);
  const rows = Math.max(1, Math.min(3, Math.floor((availableHeight - paddingY) / lineHeight)));
  if (word.value && !line) {
    word.style.fontSize = `${clamp(naturalSize * (width - paddingX - 4) * rows / Math.max(1, textWidth), 18, naturalSize)}px`;
  }
  const scrollTop = word.scrollTop;
  word.style.height = '44px';
  word.style.overflowY = 'hidden';
  const visibleHeight = Math.min(word.scrollHeight + 1, availableHeight);
  word.style.height = `${visibleHeight}px`;
  word.style.overflowY = 'auto';
  word.scrollTop = visibleHeight < word.scrollHeight && word.selectionEnd === word.value.length
    ? word.scrollHeight : scrollTop;
  const preferred = line ? lineCeiling - visibleHeight : y - visibleHeight / 2;
  composer.style.top = `${clamp(preferred, top, Math.max(top, bottom - visibleHeight - controls))}px`;
}

function positionTargets() {
  if (!state || targets.hidden) return;
  for (const mark of state.marks) {
    const [x, y] = scene.markScreen(mark);
    const button = markButtons.get(mark.id);
    button.hidden = x < 0 || x > scene.width || y < 0 || y > scene.height;
    button.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
  }
}

function hideLineWord() {
  clearTimeout(lineTimer);
  lineMark = null;
  lineWord.hidden = true;
  lineWord.textContent = '';
}

function positionLineWord() {
  if (!lineMark) return;
  const x = (lineMark.line_x ?? lineMark.x) * scene.width;
  const width = lineWord.offsetWidth;
  const left = clamp(x - width / 2, 12, scene.width - width - 12);
  lineWord.style.left = `${left}px`;
  lineWord.style.top = `${scene.lineClearance(left, left + width)}px`;
}

function positionLineOverlays() {
  if (!inkPathControl.hidden) inkPathControl.style.top = `${scene.lineY(scene.width / 2)}px`;
  positionComposer();
  positionLineWord();
}

function showLineWord(mark) {
  hideLineWord();
  lineMark = mark;
  lineWord.textContent = mark.text;
  lineWord.hidden = false;
  positionLineWord();
  document.fonts.ready.then(positionLineWord);
  lineTimer = setTimeout(hideLineWord, 1600);
}

word.addEventListener('input', (event) => {
  if (!composing && !event.isComposing) updateLettering();
});
word.addEventListener('compositionstart', () => { composing = true; });
word.addEventListener('compositionend', () => {
  composing = false;
  updateLettering();
});
word.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || composing || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  composer.requestSubmit();
});
word.addEventListener('beforeinput', (event) => {
  if (event.inputType !== 'insertLineBreak' && event.inputType !== 'insertParagraph') return;
  event.preventDefault();
  if (!composing && !event.isComposing) composer.requestSubmit();
});
composer.addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy || composing || composer.hidden) return;
  const text = word.value.trim();
  if (!text || [...text].length > 32) {
    showFormError('请写 1 至 32 个字。');
    return;
  }
  if (selectedMark?.text === text) {
    closeComposer(true);
    return;
  }
  formError.hidden = true;
  if (pendingWrite?.text !== text) {
    const [x, y] = anchor.point;
    pendingWrite = selectedMark ? { type: 'revise', id: selectedMark.id, previous: selectedMark.text, text }
      : { type: 'write', id: crypto.randomUUID(), text, x, y };
    if (state.dimension === 'line') pendingWrite.line_x = clamp(anchor.lineX);
  }
  const eventToSend = pendingWrite;
  word.readOnly = true;
  dispatch(eventToSend, () => {
    word.readOnly = false;
    closeComposer(true);
    const mark = state.marks.find(({ id }) => id === eventToSend.id);
    if (mark && state.dimension === 'line') {
      showLineWord(mark);
      announce(`「${mark.text}」已落在墨线上`);
    } else {
      announce(eventToSend.type === 'revise' ? '已改写这一笔' : '已题在画卷里');
    }
  }, (error) => {
    word.readOnly = false;
    showFormError(error.message);
    if (eventToSend.type === 'revise') refresh();
  });
});

cancel.addEventListener('click', () => closeComposer(true));
world.addEventListener('keydown', (event) => {
  if (composing || event.isComposing || event.keyCode === 229 || event.key !== 'Escape' || busy || composer.hidden) return;
  event.preventDefault();
  closeComposer(true);
});
window.visualViewport?.addEventListener('resize', positionComposer);
window.visualViewport?.addEventListener('scroll', positionComposer);
document.fonts.addEventListener('loadingdone', positionComposer);
write.addEventListener('click', () => openComposer(scene.width * .51, scene.height * .70));

function syncLineTools() {
  const line = state.dimension === 'line';
  world.dataset.tool = line ? activeTool : '';
  for (const button of toolButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.tool === activeTool && line));
  }
  inkPathControl.hidden = !line || !activeTool;
  inkPathControl.setAttribute('aria-label', activeTool === 'brush' ? '在墨线上落字' : activeTool === 'paperweight' ? '拨响墨弦' : '沿墨阶行走');
  inkPathControl.setAttribute('aria-keyshortcuts', activeTool === 'inkstone' ? 'ArrowLeft ArrowRight' : 'Enter Space');
  element('dimension').textContent = !line ? '二维 · 山谷' : activeTool === 'inkstone' ? '一维 · 墨阶' : '一维 · 墨线';
  if (activeTool) element('line-hint').textContent = toolHint[activeTool];
  scene.selectClimb(line && activeTool === 'inkstone');
  if (line) positionLineOverlays();
}

for (const button of toolButtons) {
  button.addEventListener('click', () => {
    if (!state || busy || !composer.hidden || state.dimension !== 'line') return;
    activeTool = button.dataset.tool;
    syncLineTools();
    announce(toolHint[activeTool]);
  });
}

inkPathControl.addEventListener('click', () => {
  if (busy || !composer.hidden || state.dimension !== 'line') return;
  const x = scene.width / 2;
  if (activeTool === 'brush') openComposer(x, scene.lineY(x));
  if (activeTool === 'paperweight') scene.pluck(.5);
  if (activeTool === 'inkstone') scene.walkBy(1);
});

world.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || state?.dimension !== 'line' || activeTool !== 'inkstone' || !composer.hidden || busy
    || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  scene.walkBy(event.key === 'ArrowLeft' ? -1 : 1);
});
toggle.addEventListener('click', () => {
  const unrolling = state.dimension === 'line';
  dispatch({ type: unrolling ? 'unroll' : 'roll_up' }, () => announce(unrolling ? '画卷已展开。' : '画卷收成了一线。'));
});

function view(u) {
  scene.pan(scene.width * .5 - scene.screen([u, .5])[0]);
}

wake.addEventListener('click', () => {
  if (busy || !selectedMark) return;
  const id = selectedMark.id;
  word.readOnly = true;
  dispatch({ type: 'wake', id }, () => {
    word.readOnly = false;
    closeComposer(true);
  }, (error) => {
    word.readOnly = false;
    showFormError(error.message);
  });
});

element('view-stream').addEventListener('click', () => view(.38));
element('view-tree').addEventListener('click', () => view(terrain.root[0]));

function local(event) {
  const rect = stage.getBoundingClientRect();
  return [event.clientX - rect.left, event.clientY - rect.top];
}

function pluckAt(x, y, lastNote) {
  const hit = projectOnInk(scene.path, x, y);
  if (hit.gap > 27) return lastNote;
  const position = clamp(hit.x / scene.width);
  const note = Math.min(8, Math.floor(position * 9));
  if (note !== lastNote) scene.pluck(position);
  return note;
}

stage.addEventListener('pointerdown', (event) => {
  if (!state || busy || event.button !== 0 || !event.isPrimary) return;
  const [x, y] = local(event);
  pointer = { id: event.pointerId, x, y, at: scene.normalized(x, y), lastPluck: -1 };
  stage.setPointerCapture(event.pointerId);
  if (state.dimension === 'line' && activeTool === 'paperweight') pointer.lastPluck = pluckAt(x, y, -1);
});
stage.addEventListener('pointermove', (event) => {
  if (pointer?.id !== event.pointerId || state.dimension !== 'line' || busy) return;
  const [x, y] = local(event);
  if (activeTool === 'inkstone') {
    scene.walkTo(x, y);
    return;
  }
  if (activeTool === 'paperweight') pointer.lastPluck = pluckAt(x, y, pointer.lastPluck);
});
stage.addEventListener('pointerup', (event) => {
  if (pointer?.id !== event.pointerId) return;
  const down = pointer;
  pointer = null;
  const [x, y] = local(event);
  const moved = Math.hypot(x - down.x, y - down.y) > 13;
  if (state.dimension === 'line') {
    if (activeTool === 'brush' && !moved) openComposer(down.x, down.y);
    if (activeTool === 'inkstone') scene.walkTo(x, y);
    return;
  }
  const [u, v] = down.at;
  if (moved) {
    dispatch({ type: 'stir', x: u, y: v, to: scene.normalized(x, y) });
    return;
  }
  if (!composer.hidden) return;
  const mark = scene.markAt(down.x, down.y);
  const [atX, atY] = mark ? scene.markScreen(mark) : [down.x, down.y];
  openComposer(atX, atY, mark);
  if (!mark && (inWater(down.at, state.valley?.rocks) || scene.leafAt(down.at))) {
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
      positionTargets();
      positionLineOverlays();
    };
    scene.onResize = resize;
    scene.onLineChange = positionLineOverlays;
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
