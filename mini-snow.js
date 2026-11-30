function createChristmasSnow(canvas) {
  const context = canvas.getContext('2d');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const snowDepth = 8;
  const surface = [3, 2, 2, 1, 2, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 2, 1, 2, 2, 3];
  const flakes = Array.from({ length: 80 }, (_, index) => ({
    position: ((index * 0.618 + 0.13) % 1),
    height: ((index * index * 0.271828 + index * 0.1732 + 0.04) % 1),
    speed: 8 + (index * 7) % 15,
    large: index % 4 === 0,
  }));
  const compactFlakes = flakes.slice(0, 35);
  let enabled = false;
  let compact = false;
  let paused = false;
  let elapsed = 0;
  let previous;
  let frame;

  function paint() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.clearRect(0, 0, width, height);
    const still = reducedMotion.matches;
    if (!still) {
      const seconds = elapsed / 1000;
      for (const flake of compact ? compactFlakes : flakes) {
        const x = Math.round(4 + (width - 8) * flake.position + Math.sin(seconds * 0.5 + flake.height * 8) * 3);
        const y = Math.round((flake.height * height + seconds * flake.speed) % (height + 12)) - 6;
        context.fillStyle = flake.large ? '#d7ecf8b3' : '#c4e0ef85';
        context.fillRect(x, y, 3, 3);
        if (flake.large) {
          context.fillRect(x + 1, y - 1, 2, 5);
          context.fillRect(x - 1, y + 1, 5, 2);
        }
      }
    }

    const depth = still ? snowDepth : Math.min(snowDepth, 2 + Math.floor(elapsed / 3000));
    for (const [index, rise] of surface.entries()) {
      const x = Math.floor(width * index / surface.length);
      const end = Math.floor(width * (index + 1) / surface.length);
      const top = height - Math.max(1, depth - 3 + rise);
      context.fillStyle = '#b9d2e1';
      context.fillRect(x, top, end - x, height - top);
      context.fillStyle = '#eef8ff';
      context.fillRect(x, top, end - x, 1);
    }
  }

  function tick(now) {
    previous ??= now;
    if (now - previous >= 32) {
      elapsed += Math.min(now - previous, 100);
      previous = now;
      paint();
    }
    frame = requestAnimationFrame(tick);
  }

  function sync() {
    cancelAnimationFrame(frame);
    previous = undefined;
    if (!enabled || document.hidden || paused) return;
    paint();
    if (!reducedMotion.matches) frame = requestAnimationFrame(tick);
  }

  new ResizeObserver(() => { if (enabled && !document.hidden && !paused) paint(); }).observe(canvas);
  document.addEventListener('visibilitychange', sync);
  reducedMotion.addEventListener('change', sync);
  return (show, small, hold = false) => {
    if (show === enabled && small === compact && hold === paused) return;
    enabled = show;
    compact = small;
    paused = hold;
    canvas.hidden = !enabled;
    if (!enabled) elapsed = 0;
    sync();
  };
}
