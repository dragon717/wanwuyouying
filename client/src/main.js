import { InkScene } from './scene.js';
import { LETTERING } from './ink-landing.js';
import { clamp, inWater, projectOnInk } from './terrain.js';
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
const dimensions = element('dimensions');
const dimensionButtons = [...dimensions.querySelectorAll('button')];
const chapter = element('chapter');
const valleyNote = element('valley-note');
const wake = element('wake');
const studyToggle = element('study-toggle');
const studyItems = element('study-items');
const toolButtons = [...studyItems.querySelectorAll('[data-tool]')];
const canvasControl = element('canvas-control');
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
let dimensionPress, skipToggleClick = false;
const selectedTool = { line: '', scroll: 'brush' };
const tools = {
  line: {
    brush: ['落字', '点纸面落字。'],
    ink: ['试墨', '轻点宣纸，试一色墨。'],
    paperweight: ['拨弦', '用镇纸轻拨墨线，沿线划过可以连弹。'],
    inkstone: ['登阶', '点墨阶让行者走过去，或按左右方向键。'],
  },
  scroll: {
    brush: ['题字', '点空白处题字，点意象改字。'],
    ink: ['唤景', '点风、水或雨，唤它们再动起来。'],
    paperweight: ['移卷', '横拖画面或按左右方向键移卷。'],
    inkstone: ['拂风', '拖动拂风，轻点溪水或落叶。'],
  },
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
  for (const button of [toggle, studyToggle, canvasControl, ...toolButtons, ...dimensionButtons]) {
    button.disabled = busy || editing || !state;
  }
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
  valleyNote.textContent = message;
  valleyNote.hidden = false;
  announce(message);
  noteTimer = setTimeout(() => { valleyNote.hidden = true; }, 3500);
}

chapter.addEventListener('animationend', () => { chapter.hidden = true; });

function update(next, landing) {
  const previous = state;
  state = next;
  scene.setState(next, landing);
  const scroll = next.dimension === 'scroll';
  if (previous?.dimension !== next.dimension) {
    world.dataset.view = next.dimension;
    setStudyOpen(false);
    setDimensionsOpen(false);
    element('intro').hidden = scroll;
    chapter.hidden = !scroll;
    valleyNote.hidden = true;
    toggle.textContent = scroll ? '归弦' : '展卷';
    for (const button of dimensionButtons) button.setAttribute('aria-current', String(button.dataset.dimension === next.dimension));
    hideLineWord();
    if (previous) closeComposer();
    syncTools();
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
  if (scroll && previous?.dimension === 'scroll' && previous.valley && next.valley) {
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
  setStudyOpen(false);
  setDimensionsOpen(false);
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
    const fallback = canvasControl.hidden ? studyToggle : canvasControl;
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

function positionOverlays() {
  if (!canvasControl.hidden) {
    const y = state.dimension === 'line' ? scene.lineY(scene.width / 2) : scene.height * .70;
    canvasControl.style.top = `${y}px`;
  }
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
  if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229 || event.key !== 'Escape' || busy) return;
  if (!composer.hidden) {
    event.preventDefault();
    closeComposer(true);
  } else if (!dimensions.hidden) {
    event.preventDefault();
    setDimensionsOpen(false);
    toggle.focus();
  } else if (!studyItems.hidden) {
    event.preventDefault();
    setStudyOpen(false);
    studyToggle.focus();
  }
});
window.visualViewport?.addEventListener('resize', positionComposer);
window.visualViewport?.addEventListener('scroll', positionComposer);
document.fonts.addEventListener('loadingdone', positionComposer);

function setStudyOpen(open) {
  if (studyItems.hidden === !open) return;
  studyToggle.setAttribute('aria-expanded', String(open));
  studyToggle.querySelector('span').textContent = open ? '收起四宝' : '文房四宝';
  studyItems.hidden = !open;
}

function syncTools() {
  const { dimension } = state;
  const activeTool = selectedTool[dimension];
  world.dataset.tool = activeTool;
  for (const button of toolButtons) {
    const tool = button.dataset.tool;
    button.querySelector('small').textContent = tools[dimension][tool][0];
    button.setAttribute('aria-pressed', String(tool === activeTool));
  }
  const line = dimension === 'line';
  targets.hidden = line || activeTool !== 'brush';
  const [label, hint] = tools[dimension][activeTool] ?? [];
  canvasControl.hidden = !label;
  canvasControl.setAttribute('aria-label', label ?? '');
  const arrows = line ? activeTool === 'inkstone' : activeTool === 'paperweight';
  canvasControl.setAttribute('aria-keyshortcuts', arrows ? 'ArrowLeft ArrowRight Enter Space' : 'Enter Space');
  if (line && hint) element('line-hint').textContent = hint;
  scene.selectClimb(line && activeTool === 'inkstone');
  positionOverlays();
}

studyToggle.addEventListener('click', () => {
  setDimensionsOpen(false);
  setStudyOpen(studyItems.hidden);
});
for (const button of toolButtons) {
  button.addEventListener('click', (event) => {
    const { dimension } = state;
    const tool = button.dataset.tool;
    selectedTool[dimension] = tool;
    syncTools();
    positionTargets();
    setStudyOpen(false);
    const hint = tools[dimension][tool][1];
    if (dimension === 'scroll') note(hint);
    else announce(hint);
    (event.detail === 0 ? canvasControl : studyToggle).focus({ preventScroll: true });
  });
}

canvasControl.addEventListener('click', () => {
  if (busy || !composer.hidden) return;
  const x = scene.width / 2;
  const line = state.dimension === 'line';
  const tool = selectedTool[state.dimension];
  if (tool === 'brush') openComposer(x, line ? scene.lineY(x) : scene.height * .70);
  else if (line && tool === 'paperweight') scene.pluck(.5);
  else if (line && tool === 'inkstone') scene.walkBy(1);
  else if (!line && tool === 'paperweight') scene.pan(-scene.width * .22);
  else if (line) scene.stampInk(x, scene.lineY(x) + 34);
  else if (tool === 'ink') wakeScenery(state.marks.find((mark) => wakeable.includes(mark.motif)));
  else {
    const at = scene.normalized(x, scene.height * .70);
    if (canTouchScenery(at)) touchScenery(at);
  }
});

world.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || !state || !dimensions.hidden || !studyItems.hidden || !composer.hidden || busy
    || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const direction = event.key === 'ArrowLeft' ? -1 : 1;
  if (state.dimension === 'line' && selectedTool.line === 'inkstone') {
    event.preventDefault();
    scene.walkBy(direction);
  } else if (state.dimension === 'scroll' && selectedTool.scroll === 'paperweight') {
    event.preventDefault();
    scene.pan(-direction * scene.width * .22);
  }
});

function setDimensionsOpen(open) {
  if (dimensions.hidden === !open) return;
  dimensions.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (!open) for (const button of dimensionButtons) delete button.dataset.preview;
}

function switchDimension(dimension, focus = false) {
  setDimensionsOpen(false);
  if (dimension === state.dimension) {
    if (focus) toggle.focus({ preventScroll: true });
    return;
  }
  const unrolling = dimension === 'scroll';
  const focusToggle = () => { if (focus) toggle.focus({ preventScroll: true }); };
  dispatch({ type: unrolling ? 'unroll' : 'roll_up' }, () => {
    announce(unrolling ? '画卷已展开。' : '画卷收成了一线。');
    focusToggle();
  }, (error) => {
    showFeedback(error.message);
    focusToggle();
  });
}

toggle.addEventListener('click', (event) => {
  if (skipToggleClick) {
    skipToggleClick = false;
    if (event.detail || event.pointerType) return;
  }
  setStudyOpen(false);
  switchDimension(state.dimension === 'line' ? 'scroll' : 'line', event.detail === 0);
});

function previewDimension(clientX) {
  const dx = clientX - dimensionPress.x;
  const choice = dx < -28 ? 'line' : dx > 28 ? 'scroll' : '';
  for (const button of dimensionButtons) button.dataset.preview = String(button.dataset.dimension === choice);
  return choice;
}

toggle.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button !== 0 || toggle.disabled) return;
  skipToggleClick = false;
  setStudyOpen(false);
  toggle.setPointerCapture(event.pointerId);
  const press = { id: event.pointerId, x: event.clientX, y: event.clientY, held: false };
  dimensionPress = press;
  press.timer = setTimeout(() => {
    press.held = true;
    setDimensionsOpen(true);
    previewDimension(press.x);
  }, 390);
});
toggle.addEventListener('pointermove', (event) => {
  if (dimensionPress?.id !== event.pointerId) return;
  if (dimensionPress.held) previewDimension(event.clientX);
  else if (Math.hypot(event.clientX - dimensionPress.x, event.clientY - dimensionPress.y) > 14) {
    clearTimeout(dimensionPress.timer);
    skipToggleClick = true;
  }
});
toggle.addEventListener('pointerup', (event) => {
  if (dimensionPress?.id !== event.pointerId) return;
  clearTimeout(dimensionPress.timer);
  if (dimensionPress.held) {
    skipToggleClick = true;
    const choice = previewDimension(event.clientX);
    if (choice) switchDimension(choice);
  }
  dimensionPress = null;
});
toggle.addEventListener('lostpointercapture', () => {
  if (!dimensionPress) return;
  clearTimeout(dimensionPress.timer);
  if (dimensionPress.held) setDimensionsOpen(false);
  dimensionPress = null;
});
toggle.addEventListener('contextmenu', (event) => event.preventDefault());

for (const button of dimensionButtons) {
  button.addEventListener('click', (event) => switchDimension(button.dataset.dimension, event.detail === 0));
}
element('actions').addEventListener('keydown', (event) => {
  const index = event.key === 'ArrowLeft' ? 0 : event.key === 'ArrowRight' ? 1 : -1;
  if (index === -1 || toggle.disabled || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  setStudyOpen(false);
  setDimensionsOpen(true);
  dimensionButtons[index].focus({ preventScroll: true });
});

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

function wakeScenery(mark) {
  if (mark && wakeable.includes(mark.motif)) {
    dispatch({ type: 'wake', id: mark.id }, () => announce(`已唤${motifNames[mark.motif]}`));
  }
}

function canTouchScenery(at) {
  return inWater(at, state.valley?.rocks) || scene.leafAt(at);
}

function touchScenery([x, y]) {
  dispatch({ type: 'touch', x, y }, null, () => {});
}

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
  if (dimensionPress) return;
  setStudyOpen(false);
  setDimensionsOpen(false);
  const [x, y] = local(event);
  pointer = { id: event.pointerId, x, y, at: scene.normalized(x, y), lastPluck: -1, lastX: x, moved: false };
  stage.setPointerCapture(event.pointerId);
  if (state.dimension === 'line' && selectedTool.line === 'paperweight') pointer.lastPluck = pluckAt(x, y, -1);
});
stage.addEventListener('pointermove', (event) => {
  if (pointer?.id !== event.pointerId || busy) return;
  const [x, y] = local(event);
  if (Math.hypot(x - pointer.x, y - pointer.y) > 13) pointer.moved = true;
  if (state.dimension === 'line') {
    if (selectedTool.line === 'inkstone') scene.walkTo(x, y);
    else if (selectedTool.line === 'paperweight') pointer.lastPluck = pluckAt(x, y, pointer.lastPluck);
  } else if (selectedTool.scroll === 'paperweight' && pointer.moved && composer.hidden) {
    scene.pan(x - pointer.lastX);
    pointer.lastX = x;
  }
});
stage.addEventListener('pointerup', (event) => {
  if (pointer?.id !== event.pointerId) return;
  const down = pointer;
  pointer = null;
  const [x, y] = local(event);
  const moved = down.moved || Math.hypot(x - down.x, y - down.y) > 13;
  if (state.dimension === 'line') {
    if (selectedTool.line === 'brush' && !moved) openComposer(down.x, down.y);
    else if (selectedTool.line === 'ink' && !moved) scene.stampInk(x, y);
    else if (selectedTool.line === 'inkstone') scene.walkTo(x, y);
    return;
  }
  const [u, v] = down.at;
  if (moved) {
    if (selectedTool.scroll === 'brush' || selectedTool.scroll === 'inkstone') {
      dispatch({ type: 'stir', x: u, y: v, to: scene.normalized(x, y) });
    }
    return;
  }
  if (!composer.hidden) return;
  if (selectedTool.scroll === 'paperweight') return;
  if (selectedTool.scroll === 'inkstone') {
    if (canTouchScenery(down.at)) touchScenery(down.at);
    return;
  }
  const mark = scene.markAt(down.x, down.y);
  if (selectedTool.scroll === 'ink') {
    wakeScenery(mark);
    return;
  }
  const [atX, atY] = mark ? scene.markScreen(mark) : [down.x, down.y];
  openComposer(atX, atY, mark);
  if (!mark && canTouchScenery(down.at)) touchScenery(down.at);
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
      positionTargets();
      positionOverlays();
    };
    scene.onResize = resize;
    scene.onLineChange = positionOverlays;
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
