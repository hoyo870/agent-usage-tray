function createChristmasSnow(canvas) {
  const context = canvas.getContext('2d');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const snowDepth = 9;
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

  // Dynamic snowdrift offsets (negative = shoveled/carved, slowly refills as snow falls)
  const driftOffset = surface.map(() => 0);
  const puffs = [];
  let snowman = null; // { x, bornAt, duration }
  let event = null; // { kind: 'shovel'|'snowman', dir, x, targetX, phase, phaseAt, step, ballR }
  let nextEventAt = 7500;
  let lastEventKind = 'snowman';

  function resetScene() {
    elapsed = 0;
    for (let i = 0; i < driftOffset.length; i++) driftOffset[i] = 0;
    puffs.length = 0;
    snowman = null;
    event = null;
    nextEventAt = 7500;
  }

  function spawnPuffs(x, y, dir, count = 5) {
    for (let i = 0; i < count; i++) {
      puffs.push({
        x: x + (Math.random() - 0.5) * 4,
        y: y - 2,
        vx: dir * (16 + Math.random() * 22) + (Math.random() - 0.5) * 14,
        vy: -(28 + Math.random() * 26),
        life: 0,
        maxLife: 0.55 + Math.random() * 0.25,
      });
    }
  }

  function scoopDrift(width, px, amount) {
    const col = Math.max(0, Math.min(surface.length - 1, Math.floor((px / width) * surface.length)));
    driftOffset[col] = Math.max(-5, driftOffset[col] - amount);
    if (col > 0) driftOffset[col - 1] = Math.max(-4, driftOffset[col - 1] - amount * 0.45);
    if (col < surface.length - 1) driftOffset[col + 1] = Math.max(-4, driftOffset[col + 1] - amount * 0.45);
  }

  function startCameo(width) {
    const kind = lastEventKind === 'shovel' ? 'snowman' : 'shovel';
    lastEventKind = kind;
    const dir = Math.random() < 0.5 ? 1 : -1;
    const startX = dir > 0 ? -18 : width + 18;
    const targetX = kind === 'snowman'
      ? Math.round(width * (0.34 + Math.random() * 0.32))
      : Math.round(width * (dir > 0 ? 0.26 : 0.74));
    event = {
      kind,
      dir,
      x: startX,
      targetX,
      phase: 'enter',
      phaseAt: elapsed,
      step: 0,
      ballR: 2,
    };
  }

  function drawRabbitBot(x, groundY, dir, pose, happy = false) {
    const px = Math.round(x);
    const py = Math.round(groundY);
    const bob = pose === 'walk' ? (Math.floor(elapsed / 140) % 2 ? -1 : 0) : 0;

    context.save();
    context.translate(px, py + bob);
    if (dir < 0) context.scale(-1, 1);

    // Subtle feet
    context.fillStyle = '#5c7188';
    const stride = pose === 'walk' ? (Math.floor(elapsed / 140) % 2 ? 1 : -1) : 0;
    context.fillRect(-4 + stride, -2, 3, 2);
    context.fillRect(1 - stride, -2, 3, 2);

    // Body
    context.fillStyle = '#cfdce8';
    context.fillRect(-5, -8, 10, 6);
    context.fillStyle = '#92a8be';
    context.fillRect(-4, -7, 8, 1);
    // Tiny red scarf
    context.fillStyle = '#d94b56';
    context.fillRect(-5, -8, 10, 2);
    context.fillRect(3, -6, 2, 3);

    // Head
    context.fillStyle = '#e7f0f8';
    context.fillRect(-6, -16, 12, 8);
    context.fillStyle = '#202b38';
    context.fillRect(-4, -14, 9, 5);

    // Cyan eyes (happy ^ ^ when admiring snowman)
    context.fillStyle = '#73e6ff';
    if (happy) {
      context.fillRect(-3, -12, 2, 1);
      context.fillRect(-2, -13, 1, 1);
      context.fillRect(2, -12, 2, 1);
      context.fillRect(3, -13, 1, 1);
    } else {
      context.fillRect(-3, -13, 2, 2);
      context.fillRect(2, -13, 2, 2);
    }

    // Rabbit ears
    context.fillStyle = '#e7f0f8';
    context.fillRect(-5, -21, 3, 5);
    context.fillRect(2, -21, 3, 5);
    context.fillStyle = '#f5a9bc';
    context.fillRect(-4, -20, 1, 3);
    context.fillRect(3, -20, 1, 3);

    // Tiny Santa hat tilted between ears
    context.fillStyle = '#d9434f';
    context.fillRect(-2, -19, 5, 3);
    context.fillRect(0, -21, 3, 2);
    context.fillStyle = '#ffffff';
    context.fillRect(-3, -17, 7, 1);
    context.fillRect(2, -21, 2, 2);

    // Shovel prop
    if (pose === 'shovel-walk' || pose === 'shovel-scoop') {
      const lift = pose === 'shovel-scoop' ? -3 : 0;
      context.fillStyle = '#8b6546';
      context.fillRect(4, -7 + lift, 6, 1);
      context.fillRect(9, -6 + lift, 1, 3);
      context.fillStyle = '#d8e4ef';
      context.fillRect(9, -4 + lift, 4, 3);
      if (pose === 'shovel-scoop') {
        context.fillStyle = '#ffffff';
        context.fillRect(10, -5 + lift, 3, 2);
      }
    }

    context.restore();
  }

  function drawSnowman(x, groundY, alpha) {
    context.save();
    context.globalAlpha = alpha;
    const px = Math.round(x);
    const py = Math.round(groundY);
    // Bottom snowball
    context.fillStyle = '#e8f4fc';
    context.fillRect(px - 5, py - 7, 10, 7);
    context.fillStyle = '#ffffff';
    context.fillRect(px - 4, py - 8, 8, 7);
    // Head snowball
    context.fillStyle = '#e8f4fc';
    context.fillRect(px - 4, py - 14, 8, 6);
    context.fillStyle = '#ffffff';
    context.fillRect(px - 3, py - 15, 6, 6);
    // Red scarf
    context.fillStyle = '#d9434f';
    context.fillRect(px - 4, py - 9, 8, 2);
    context.fillRect(px + 2, py - 7, 2, 3);
    // Eyes & carrot nose
    context.fillStyle = '#1b2430';
    context.fillRect(px - 2, py - 13, 1, 1);
    context.fillRect(px + 1, py - 13, 1, 1);
    context.fillStyle = '#f28b30';
    context.fillRect(px, py - 12, 3, 1);
    // Tiny bucket hat
    context.fillStyle = '#334559';
    context.fillRect(px - 3, py - 18, 6, 3);
    context.fillRect(px - 4, py - 16, 8, 1);
    context.restore();
  }

  function updateCameo(dt, width, height) {
    // Slowly refill carved snowdrift as snow falls
    for (let i = 0; i < driftOffset.length; i++) {
      if (driftOffset[i] < 0) driftOffset[i] = Math.min(0, driftOffset[i] + dt * 0.25);
    }

    // Update snow puffs
    for (let i = puffs.length - 1; i >= 0; i--) {
      const p = puffs[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        puffs.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 95 * dt;
    }

    // Expire snowman after duration
    if (snowman && elapsed - snowman.bornAt >= snowman.duration) {
      snowman = null;
    }

    if (!event) {
      if (elapsed >= nextEventAt && width >= 180) {
        startCameo(width);
      }
      return;
    }

    const groundY = height - 4;
    if (event.kind === 'shovel') {
      if (event.phase === 'enter') {
        event.x += event.dir * 26 * dt;
        const arrived = event.dir > 0 ? event.x >= event.targetX : event.x <= event.targetX;
        if (arrived) {
          event.phase = 'scoop';
          event.phaseAt = elapsed;
          scoopDrift(width, event.x + event.dir * 10, 2.2);
          spawnPuffs(event.x + event.dir * 11, groundY - 2, event.dir, 6);
        }
      } else if (event.phase === 'scoop') {
        if (elapsed - event.phaseAt >= 520) {
          event.step += 1;
          if (event.step >= 3) {
            event.phase = 'exit';
            event.phaseAt = elapsed;
          } else {
            event.phase = 'advance';
            event.targetX = event.x + event.dir * 26;
            event.phaseAt = elapsed;
          }
        }
      } else if (event.phase === 'advance') {
        event.x += event.dir * 24 * dt;
        const arrived = event.dir > 0 ? event.x >= event.targetX : event.x <= event.targetX;
        if (arrived || event.x < 24 || event.x > width - 24) {
          event.phase = 'scoop';
          event.phaseAt = elapsed;
          scoopDrift(width, event.x + event.dir * 10, 2.2);
          spawnPuffs(event.x + event.dir * 11, groundY - 2, event.dir, 6);
        }
      } else if (event.phase === 'exit') {
        event.x += event.dir * 30 * dt;
        if (event.x < -24 || event.x > width + 24) {
          event = null;
          nextEventAt = elapsed + 22000 + Math.floor(Math.random() * 14000);
        }
      }
      return;
    }

    // Snowman rolling cameo
    if (event.phase === 'enter') {
      event.x += event.dir * 22 * dt;
      event.ballR = Math.min(5.2, event.ballR + dt * 0.95);
      if (Math.random() < dt * 4) scoopDrift(width, event.x + event.dir * 10, 0.7);
      const arrived = event.dir > 0 ? event.x >= event.targetX : event.x <= event.targetX;
      if (arrived) {
        event.phase = 'build';
        event.phaseAt = elapsed;
        snowman = { x: event.x + event.dir * 13, bornAt: elapsed, duration: 20000 };
        spawnPuffs(snowman.x, groundY - 10, 0, 5);
      }
    } else if (event.phase === 'build') {
      if (elapsed - event.phaseAt >= 1500) {
        event.dir = -event.dir;
        event.phase = 'exit';
        event.phaseAt = elapsed;
      }
    } else if (event.phase === 'exit') {
      event.x += event.dir * 28 * dt;
      if (event.x < -24 || event.x > width + 24) {
        event = null;
        nextEventAt = elapsed + 24000 + Math.floor(Math.random() * 14000);
      }
    }
  }

  function paint(dt = 0) {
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
      if (dt > 0) updateCameo(dt, width, height);
    }

    const depth = still ? snowDepth : Math.min(snowDepth, 3 + Math.floor(elapsed / 2600));
    for (const [index, rise] of surface.entries()) {
      const x = Math.floor(width * index / surface.length);
      const end = Math.floor(width * (index + 1) / surface.length);
      const localDepth = Math.max(1, Math.round(depth - 3 + rise + driftOffset[index]));
      const top = height - localDepth;
      context.fillStyle = '#b9d2e1';
      context.fillRect(x, top, end - x, height - top);
      context.fillStyle = '#eef8ff';
      context.fillRect(x, top, end - x, 1);
    }

    if (!still) {
      const groundY = height - 3;
      if (snowman) {
        const age = elapsed - snowman.bornAt;
        const fadeOut = Math.max(0, Math.min(1, (snowman.duration - age) / 2200));
        drawSnowman(snowman.x, groundY, fadeOut);
      }
      if (event) {
        if (event.kind === 'shovel') {
          const pose = event.phase === 'scoop' ? 'shovel-scoop' : 'shovel-walk';
          drawRabbitBot(event.x, groundY, event.dir, pose);
        } else {
          const happy = event.phase === 'build';
          const pose = event.phase === 'build' ? 'idle' : 'walk';
          drawRabbitBot(event.x, groundY, event.dir, pose, happy);
          if (event.phase === 'enter') {
            const bx = Math.round(event.x + event.dir * (9 + event.ballR * 0.6));
            const r = Math.round(event.ballR);
            context.fillStyle = '#e5f3fc';
            context.fillRect(bx - r, groundY - r * 2, r * 2, r * 2);
            context.fillStyle = '#ffffff';
            context.fillRect(bx - r + 1, groundY - r * 2 + 1, Math.max(2, r * 2 - 2), Math.max(2, r * 2 - 2));
          }
        }
      }
      for (const p of puffs) {
        const alpha = Math.max(0, 1 - p.life / p.maxLife);
        context.fillStyle = `rgba(240, 249, 255, ${alpha.toFixed(2)})`;
        context.fillRect(Math.round(p.x), Math.round(p.y), 2, 2);
      }
    }
  }

  function tick(now) {
    previous ??= now;
    if (now - previous >= 32) {
      const stepMs = Math.min(now - previous, 100);
      elapsed += stepMs;
      previous = now;
      paint(stepMs / 1000);
    }
    frame = requestAnimationFrame(tick);
  }

  function sync() {
    cancelAnimationFrame(frame);
    previous = undefined;
    if (!enabled || document.hidden || paused) return;
    paint(0);
    if (!reducedMotion.matches) frame = requestAnimationFrame(tick);
  }

  new ResizeObserver(() => { if (enabled && !document.hidden && !paused) paint(0); }).observe(canvas);
  document.addEventListener('visibilitychange', sync);
  reducedMotion.addEventListener('change', sync);
  return (show, small, hold = false) => {
    if (show === enabled && small === compact && hold === paused) return;
    enabled = show;
    compact = small;
    paused = hold;
    canvas.hidden = !enabled;
    if (!enabled) resetScene();
    sync();
  };
}
