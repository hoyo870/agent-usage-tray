const rabbitPlaybackRate = 1.5;
const rabbitMotion = {
  idle: { loop: true, frames: [
    [2300, {}], [120, { blink: true }], [150, { ear: 1 }], [180, { ear: -1 }], [850, {}],
  ] },
  working: { loop: true, frames: [
    [130, { paw: -1, cursor: 2 }], [110, { cursor: 3 }], [130, { paw: 1, cursor: 4 }], [110, { cursor: 3 }],
  ] },
  waiting: { loop: true, frames: [
    [900, { rise: 1 }], [120, { rise: 2, question: 1 }], [180, { rise: 2, question: 2 }],
    [880, { rise: 2, question: 1 }], [140, { rise: 1, blink: true }],
  ] },
  done: { frames: [
    [150, { sparkle: 1 }], [110, { lift: -1, sparkle: 1 }], [110, { lift: 2, sparkle: 2 }],
    [160, { lift: 3, sparkle: 3 }], [130, { lift: 1, sparkle: 2 }], [190, { blink: true, sparkle: 1 }],
    [0, { sparkle: 1 }],
  ] },
  charging: { frames: [
    [170, { charge: 1 }], [160, { charge: 2 }], [160, { charge: 3 }], [140, { charge: 3, lift: 1 }],
    [160, { charge: 3, lift: 2, blink: true }], [0, { charge: 3 }],
  ] },
};

function createPixelRabbit(canvas) {
  const context = canvas.getContext('2d');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let state;
  let santa = false;
  let since = 0;
  let cycle = 0;
  let painted;

  function draw({ blink, ear = 0, rise = 0, lift = 0, paw = 0, cursor = 2, question = 0, sparkle = 0, charge = 0 }) {
    const working = state === 'working';
    const waiting = state === 'waiting';
    const done = state === 'done';
    const ink = '#111820';
    const white = '#dcebe7';
    const shadow = '#a0b9b6';
    const teal = '#74ded1';
    const pink = '#db9ca6';
    const amber = '#f0cb7e';
    const box = (color, x, y, width, height) => {
      context.fillStyle = color;
      context.fillRect(x, y, width, height);
    };

    context.clearRect(0, 0, 22, 22);
    box('#283a46', 4, 20, 14, 1);
    context.save();
    context.translate(0, -lift);

    // Two ears with offset silhouettes, a metal chassis and a dark visor.
    box(ink, 5 + ear, 3, 5, 8);
    box(white, 6 + ear, 3, 3, 7);
    box(pink, 7 + ear, 4, 1, 5);
    box(ink, 12, 2 - rise, 5, 9 + rise);
    box(white, 13, 2 - rise, 3, 8 + rise);
    box(pink, 14, 3 - rise, 1, 6 + rise);
    box(ink, 6, 8, 10, 11);
    box(ink, 4, 9, 14, 8);
    box(white, 6, 9, 10, 8);
    box(white, 5, 10, 12, 5);
    box(shadow, 6, 15, 10, 2);
    box(ink, 6, 10, 10, 4);
    box('#344855', 7, 10, 8, 1);
    box(teal, 8, blink ? 12 : 11, 2, blink ? 1 : 2);
    box(teal, 12, blink ? 12 : 11, 2, blink ? 1 : 2);
    box(pink, 6, 14, 2, 1);
    box(pink, 14, 14, 2, 1);
    box(ink, 10, done || charge ? 15 : 14, 2, 1);
    box(shadow, 6, 17, 4, 2);
    box(shadow, 12, 17, 4, 2);

    if (santa) {
      box(ink, 9, 7, 11, 3);
      box('#c84352', 10, 6, 8, 2);
      box('#e45d60', 11, 4, 7, 2);
      box('#f07573', 13, 2, 5, 2);
      box('#e45d60', 17, 3, 3, 2);
      box('#fff7ed', 10, 8, 9, 1);
      box('#b9d2e1', 11, 9, 7, 1);
      box('#fff7ed', 19, 4, 2, 2);
    }

    if (working) {
      box(ink, 8, 15, 11, 5);
      box('#49606f', 9, 15, 9, 4);
      box(teal, 12, 16, cursor, 1);
      box('#718b97', 8, 19, 12, 1);
      box(white, 6, paw < 0 ? 17 : 16, 2, 1);
      box(white, 18, paw > 0 ? 17 : 16, 2, 1);
    }
    context.restore();

    if (waiting) {
      box('#463824', 17, 3 - question, 5, 7);
      box(amber, 18, 4 - question, 3, 1);
      box(amber, 20, 5 - question, 1, 1);
      box(amber, 19, 6 - question, 1, 1);
      box(amber, 19, 8 - question, 1, 1);
    } else if (done) {
      box(amber, 18 + sparkle, 6 - sparkle, 1, 3);
      box(amber, 17 + sparkle, 7 - sparkle, 3, 1);
      box(teal, 3, 7, 1, 1);
    } else if (charge) {
      box('#214841', 16, 3, 6, 6);
      box(teal, 17, 4, 4, 4);
      box(ink, 18, 5, 3, 2);
      box(charge === 3 ? '#cbfff0' : teal, 18, 5, charge, 2);
      box(teal, 21, 5, 1, 2);
      box('#598a86', 16, 18, 3, 1);
      box(teal, 18, 17, 2, 1);
    }
  }

  let timer;

  function clearSchedule() {
    clearTimeout(timer);
    timer = undefined;
  }

  function update(elapsed) {
    const motion = rabbitMotion[state];
    let offset = motion.loop ? elapsed % cycle : elapsed;
    let frame = motion.frames.at(-1)[1];
    let remaining = 0;
    for (const [duration, pose] of motion.frames) {
      if (offset < duration) {
        frame = pose;
        remaining = duration - offset;
        break;
      }
      offset -= duration;
    }
    if (frame !== painted) {
      draw(frame);
      painted = frame;
    }
    clearSchedule();
    if (!document.hidden && !reducedMotion.matches && remaining > 0) {
      timer = setTimeout(() => {
        if (state && !document.hidden && !reducedMotion.matches) {
          update((performance.now() - since) * rabbitPlaybackRate);
        }
      }, Math.max(16, Math.ceil(remaining / rabbitPlaybackRate)));
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!state) return;
    if (document.hidden) clearSchedule();
    else update((performance.now() - since) * rabbitPlaybackRate);
  });
  reducedMotion.addEventListener('change', () => {
    if (state) update(0);
  });
  return (next, wearsHat = false) => {
    if (next === state && wearsHat === santa) return;
    state = next;
    santa = wearsHat;
    since = performance.now();
    cycle = rabbitMotion[state].frames.reduce((total, [duration]) => total + duration, 0);
    painted = undefined;
    update(0);
  };
}
