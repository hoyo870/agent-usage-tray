const hit = document.querySelector('#pet-hit');
const stage = document.querySelector('#pet-stage');
const imgA = document.querySelector('#pet-img-a');
const imgB = document.querySelector('#pet-img-b');
const frozen = document.querySelector('#pet-frozen');
const frozenCtx = frozen.getContext('2d');
const bubble = document.querySelector('#pet-bubble');

const ACTIONS = ['idle', 'walk', 'look', 'groom', 'play', 'sleep'];
const AGENT_TO_ACTION = {
  working: 'idle',
  waiting: 'look',
  done: 'play',
  charging: 'groom',
};

const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
const preloadedKinds = new Set();

const params = new URLSearchParams(location.hash.slice(1));
let petState = {
  kind: params.get('kind') === 'cat' ? 'cat' : 'rabbit',
  state: 'idle',
  facing: 1,
  paused: false,
  title: 'AI Usage Pet',
  bubble: '',
  bubbleTone: '',
};

let activeSlot = 0; // 0 => imgA, 1 => imgB
let currentSrc = '';
let currentAction = 'idle';
let settleTimer;

function activeImg() {
  return activeSlot === 0 ? imgA : imgB;
}

function inactiveImg() {
  return activeSlot === 0 ? imgB : imgA;
}

function preloadKind(kind) {
  if (preloadedKinds.has(kind)) return;
  preloadedKinds.add(kind);
  for (const action of ACTIONS) {
    const loader = new Image();
    loader.src = `/pets/${kind}-${action}.webp`;
  }
}

function resolveAction(state) {
  if (ACTIONS.includes(state)) return state;
  return AGENT_TO_ACTION[state] || 'idle';
}

function drawFrozenFrame() {
  const srcImg = activeImg();
  if (!srcImg.complete || srcImg.naturalWidth === 0) return;
  frozenCtx.clearRect(0, 0, frozen.width, frozen.height);
  frozenCtx.drawImage(srcImg, 0, 0, frozen.width, frozen.height);
}

function applyFacing(facingLeft) {
  imgA.classList.toggle('facing-left', facingLeft);
  imgB.classList.toggle('facing-left', facingLeft);
  frozen.classList.toggle('facing-left', facingLeft);
}

function crossfadeTo(nextSrc, nextAction) {
  const isSleepEdge = currentAction === 'sleep' || nextAction === 'sleep';
  const fadeMs = isSleepEdge ? 300 : 150;
  stage.style.setProperty('--xfade-ms', `${fadeMs}ms`);

  if (isSleepEdge) {
    stage.classList.add('is-settling');
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => stage.classList.remove('is-settling'), 260);
  }

  if (!currentSrc) {
    currentSrc = nextSrc;
    currentAction = nextAction;
    activeImg().src = nextSrc;
    activeImg().classList.add('is-active');
    inactiveImg().classList.remove('is-active');
    return;
  }

  const incoming = inactiveImg();
  const outgoing = activeImg();
  currentSrc = nextSrc;
  currentAction = nextAction;

  const swap = () => {
    if (currentSrc !== nextSrc) return;
    activeSlot = activeSlot === 0 ? 1 : 0;
    incoming.classList.add('is-active');
    outgoing.classList.remove('is-active');
    if (petState.paused || reducedMotion?.matches) drawFrozenFrame();
  };

  if (incoming.getAttribute('src') === nextSrc && incoming.complete) {
    swap();
  } else {
    incoming.onload = swap;
    incoming.src = nextSrc;
  }
}

function sync() {
  const kind = petState.kind === 'cat' ? 'cat' : 'rabbit';
  preloadKind(kind);

  hit.title = petState.title;
  hit.setAttribute('aria-label', petState.title);
  applyFacing(petState.facing < 0);

  const action = resolveAction(petState.state);
  const nextSrc = `/pets/${kind}-${action}.webp`;
  if (nextSrc !== currentSrc) {
    crossfadeTo(nextSrc, action);
  }

  const shouldFreeze = Boolean(petState.paused || reducedMotion?.matches);
  if (shouldFreeze) {
    drawFrozenFrame();
    imgA.hidden = true;
    imgB.hidden = true;
    frozen.hidden = false;
  } else {
    frozen.hidden = true;
    imgA.hidden = false;
    imgB.hidden = false;
  }

  const text = typeof petState.bubble === 'string' ? petState.bubble.trim() : '';
  if (text) {
    if (bubble.textContent !== text) bubble.textContent = text;
    if (petState.bubbleTone) bubble.dataset.tone = petState.bubbleTone;
    else delete bubble.dataset.tone;
    bubble.hidden = false;
  } else {
    bubble.hidden = true;
    bubble.textContent = '';
    delete bubble.dataset.tone;
  }
}

imgA.addEventListener('load', () => {
  if (activeSlot === 0 && (petState.paused || reducedMotion?.matches)) drawFrozenFrame();
});
imgB.addEventListener('load', () => {
  if (activeSlot === 1 && (petState.paused || reducedMotion?.matches)) drawFrozenFrame();
});
reducedMotion?.addEventListener?.('change', sync);

let dragging = false;
let moved = false;
let lastScreenX = 0;
let lastScreenY = 0;

hit.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  dragging = true;
  moved = false;
  lastScreenX = event.screenX;
  lastScreenY = event.screenY;
  hit.setPointerCapture(event.pointerId);
  window.usagePet?.dragStart?.();
});

hit.addEventListener('pointermove', event => {
  if (!dragging) return;
  const dx = Math.round(event.screenX - lastScreenX);
  const dy = Math.round(event.screenY - lastScreenY);
  if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
  moved = true;
  lastScreenX = event.screenX;
  lastScreenY = event.screenY;
  if (dx || dy) window.usagePet?.dragMove?.(dx, dy);
});

function finishPointer(event) {
  if (!dragging) return;
  dragging = false;
  if (hit.hasPointerCapture(event.pointerId)) hit.releasePointerCapture(event.pointerId);
  if (moved) {
    window.usagePet?.dragEnd?.();
  } else {
    window.usagePet?.activate?.();
  }
}

hit.addEventListener('pointerup', finishPointer);
hit.addEventListener('pointercancel', finishPointer);

window.usagePet?.onState?.(next => {
  if (!next || typeof next !== 'object') return;
  petState = { ...petState, ...next };
  sync();
});

sync();
