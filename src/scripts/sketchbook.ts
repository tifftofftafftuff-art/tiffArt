/**
 * The page-turning sketchbook.
 *
 * At rest the book is flat: the two visible pages plus the boards and page
 * stacks beneath them. While a leaf turns it is swapped for a "sheet": the
 * same leaf cut into narrow vertical strips that are laid along a curve every
 * frame, which is what makes the paper bend. Boards (the covers) are a single
 * strip, so they stay stiff.
 *
 * Every moving value is a spring chasing a goal, so turns can be dragged,
 * interrupted, reversed or overlapped without a jump.
 */

const STRIPS = 18;
/** Leaves kept in the layout either side of the open page, so images preload. */
const NEARBY = 4;
/** Outer fraction of a page that turns it; the rest zooms in. */
const EDGE = 0.2;
/** How strongly paper bends, in radians across the sheet. */
const BEND = 1.9;
/** Most sheets animated at once when flicking through the whole book. */
const RIFFLE = 6;

interface Strip {
  el: HTMLElement;
  /** [front, back]. */
  sides: HTMLElement[];
  /** Shading overlays on [front, back], each as [spine side, outer side]. */
  shade: [HTMLElement, HTMLElement][];
}

interface Sheet {
  leaf: number;
  el: HTMLElement;
  strips: Strip[];
  width: number;
  /** Width of one strip. */
  step: number;
  /** Viewing distance, in page widths. */
  eye: number;
  /** 0 = lying on the right, 1 = lying on the left. */
  p: number;
  v: number;
  goal: number;
  end: 0 | 1;
  held: boolean;
  delay: number;
  /** Smoothed direction of travel, so the paper trails its own motion. */
  drift: number;
  /** Free edge, in page widths from the spine, and its height. */
  edgeX: number;
  edgeZ: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function initSketchbook(root: HTMLElement) {
  const get = <T extends Element>(selector: string) => root.querySelector<T>(selector)!;
  const stage = get<HTMLElement>('.book-stage');
  const book = get<HTMLElement>('.book');
  const sheetLayer = get<HTMLElement>('.book-sheets');
  const captions = get<HTMLElement>('.book-captions');
  const status = get<HTMLElement>('.book-status');
  const prev = get<HTMLButtonElement>('[data-turn="-1"]');
  const next = get<HTMLButtonElement>('[data-turn="1"]');
  const pair = (name: string) =>
    [get<HTMLElement>(`.${name}--left`), get<HTMLElement>(`.${name}--right`)] as const;
  const [groundLeft, groundRight] = pair('book-ground');
  const [stackLeft, stackRight] = pair('book-stack');
  const [castLeft, castRight] = pair('book-cast');
  const leaves = [...root.querySelectorAll<HTMLElement>('.book-leaf')];
  const faces = [...root.querySelectorAll<HTMLElement>('.book-face')];
  const onePage = window.matchMedia('(max-width: 40rem)');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const count = leaves.length;
  const last = faces.length - 1;

  // `current` is the face being looked at. Even faces are leaf fronts (right
  // page), odd faces are leaf backs (left page).
  let current = 0;
  const turnedAt = (face: number) => Math.ceil(face / 2);
  const isBoard = (leaf: number) => leaf === 0 || leaf === count - 1;
  const isEmpty = (face: number) => /^(blank|inside-back)$/.test(faces[face]!.dataset.kind!);

  /* ---------------------------------------------------------------- sheets */

  let peeking: Sheet | undefined;
  const active = new Map<number, Sheet>();
  const ready = new Map<number, Sheet>();

  function buildSheet(leaf: number): Sheet {
    const board = isBoard(leaf);
    const el = document.createElement('div');
    el.className = `book-sheet${board ? ' book-sheet--board' : ''}`;
    sheetLayer.append(el);
    const width = board ? book.offsetWidth / 2 : castRight.offsetWidth;
    const eye = parseFloat(getComputedStyle(sheetLayer).perspective) / width;
    // Whole-pixel strips: fractional edges are antialiased into visible seams.
    const step = board ? width : Math.ceil(width / STRIPS);
    const n = Math.ceil(width / step);

    const strips = Array.from({ length: n }, (_, i): Strip => {
      const strip = document.createElement('div');
      strip.className = 'book-strip';
      // Enough overlap that the page below never shows through a seam.
      const right = Math.min(width, (i + 1) * step + 2);
      strip.style.width = `${right - i * step}px`;
      const sides: HTMLElement[] = [];
      const shade = [0, 1].map((side) => {
        const half = document.createElement('div');
        half.className = `book-strip-side book-strip-side--${side ? 'back' : 'front'}`;
        const slice = document.createElement('div');
        slice.className = 'book-slice';
        slice.style.width = `${width}px`;
        slice.style.left = `${side ? right - width : -i * step}px`;
        slice.append(copyFace(faces[leaf * 2 + side]!));
        const near = document.createElement('i');
        const far = document.createElement('i');
        // Backs are mirrored, so their spine side is on the right.
        near.className = side ? 'to-left' : 'to-right';
        far.className = side ? 'to-right' : 'to-left';
        half.append(slice, near, far);
        strip.append(half);
        sides.push(half);
        return [near, far] as [HTMLElement, HTMLElement];
      });
      el.append(strip);
      return { el: strip, sides, shade };
    });

    return {
      leaf, el, strips, width, step, eye,
      p: 0, v: 0, goal: 0, end: 0, held: false, delay: 0, drift: 0, edgeX: 1, edgeZ: 0,
    };
  }

  function copyFace(face: HTMLElement): HTMLElement {
    const copy = face.cloneNode(true) as HTMLElement;
    copy.inert = true;
    copy.dataset.shown = 'top';
    // Point straight at the file the page already loaded: no refetch, no flash.
    const loaded = face.querySelectorAll('img');
    copy.querySelectorAll('img').forEach((img, i) => {
      const source = loaded[i]!;
      img.closest('picture')?.querySelectorAll('source').forEach((s) => s.remove());
      img.removeAttribute('srcset');
      img.removeAttribute('src');
      img.loading = 'eager';
      img.decoding = 'sync';
      const use = () => (img.src = source.currentSrc);
      if (source.complete && source.currentSrc) use();
      else source.addEventListener('load', use, { once: true });
    });
    return copy;
  }

  function lift(leaf: number): Sheet {
    let sheet = active.get(leaf);
    if (sheet) return sheet;
    sheet = ready.get(leaf) ?? buildSheet(leaf);
    ready.delete(leaf);
    const at = leaf < turnedAt(current) ? 1 : 0;
    Object.assign(sheet, { p: at, v: 0, goal: at, end: at, held: false, delay: 0, drift: 0 });
    active.set(leaf, sheet);
    return sheet;
  }

  function dropReady(keep: (leaf: number) => boolean = () => false) {
    for (const [leaf, sheet] of ready) {
      if (keep(leaf)) continue;
      sheet.el.remove();
      ready.delete(leaf);
    }
  }

  // Cut the neighbouring sheets ahead of time so a turn starts instantly.
  let prepareTimer = 0;
  function prepare() {
    clearTimeout(prepareTimer);
    if (calm.matches) return;
    prepareTimer = window.setTimeout(() => {
      if (active.size) return;
      const turned = turnedAt(current);
      const wanted = [turned - 1, turned].filter((leaf) => leaf >= 0 && leaf < count);
      dropReady((leaf) => wanted.includes(leaf));
      wanted.forEach((leaf) => {
        const imagesLoaded = [...leaves[leaf]!.querySelectorAll('img')].every((i) => i.complete);
        if (!ready.has(leaf) && imagesLoaded) ready.set(leaf, buildSheet(leaf));
      });
    }, 120);
  }

  /** Lay the strips of a sheet along its curve and light them. */
  function pose(sheet: Sheet) {
    const { p, strips, width, step, eye } = sheet;
    const theta = Math.PI * p;
    const n = strips.length;
    // Early in a turn the free edge leads; past the top it trails and flops.
    const bend = n === 1 ? 0 : BEND * Math.sin(theta) * Math.cos(theta + 0.4 * sheet.drift);
    const angleAt = (s: number) => clamp(theta + bend * (s - 0.42), 0, Math.PI);

    let x = 0;
    let z = 0;
    strips.forEach(({ el, sides, shade }, i) => {
      const angle = angleAt((i + 0.5) / n);
      el.style.transform = `translate3d(${x.toFixed(2)}px,0,${z.toFixed(2)}px) rotateY(${(-angle).toFixed(4)}rad)`;
      // Pick the visible side here rather than trusting backface-visibility,
      // which some browsers get wrong for nested content.
      const facing = (x / width) * Math.sin(angle) + (eye - z / width) * Math.cos(angle) > 0;
      sides[0]!.style.visibility = facing ? 'visible' : 'hidden';
      sides[1]!.style.visibility = facing ? 'hidden' : 'visible';
      x += step * Math.cos(angle);
      z += step * Math.sin(angle);
      // Paper darkens as it stands up; the underside sits further from the light.
      const from = Math.sin(angleAt(i / n)) ** 1.6;
      const to = Math.sin(angleAt((i + 1) / n)) ** 1.6;
      shade.forEach(([near, far], side) => {
        const depth = side ? 0.22 : 0.3;
        near.style.opacity = (from * depth).toFixed(3);
        far.style.opacity = (to * depth).toFixed(3);
      });
    });
    sheet.edgeX = x / width;
    sheet.edgeZ = z / width;
    // Stacking: earlier leaves are on top on the right, later ones on the left.
    sheet.el.style.zIndex = String(x > 0 ? count - sheet.leaf : sheet.leaf + 1);
  }

  /* ---------------------------------------------------------------- layout */

  /** Show the flat pages either side of whatever is in the air. */
  function layFlat() {
    const turned = turnedAt(current);
    const flying = [...active.keys()];
    const lo = flying.length ? Math.min(...flying) : turned;
    const hi = flying.length ? Math.max(...flying) : turned - 1;

    // Keep the pages under every sheet in the air, plus a few to preload.
    leaves.forEach((leaf, i) => {
      const near = i >= Math.min(lo - 1, turned - NEARBY) && i <= Math.max(hi + 1, turned + NEARBY - 1);
      leaf.hidden = !near && !isBoard(i);
      if (near) leaf.querySelectorAll('img').forEach((img) => (img.loading = 'eager'));
    });

    const shown = new Map<HTMLElement, string>();
    if (hi < count - 1) shown.set(faces[last - 1]!, 'board');
    if (lo > 0) shown.set(faces[1]!, 'board');
    if (lo > 1) shown.set(faces[lo * 2 - 1]!, 'top');
    if (hi < count - 2) shown.set(faces[(hi + 1) * 2]!, 'top');
    faces.forEach((face) => {
      const role = shown.get(face);
      if (role) face.dataset.shown = role;
      else delete face.dataset.shown;
    });

    // Page edges: the read side grows as the unread side thins out.
    const inner = count - 2;
    const read = clamp(lo - 1, 0, inner);
    const unread = clamp(count - 2 - hi, 0, inner);
    stackLeft.style.setProperty('--thickness', String(read ? 0.25 + (0.75 * read) / inner : 0));
    stackRight.style.setProperty('--thickness', String(unread ? 0.25 + (0.75 * unread) / inner : 0));
    stackLeft.hidden = !read;
    stackRight.hidden = !unread;

    // Parked sheets are hidden by CSS unless marked as flying.
    for (const { el } of ready.values()) el.classList.remove('is-flying');
    for (const { el } of active.values()) el.classList.add('is-flying');
  }

  /* ---------------------------------------------------------------- motion */

  // Which half of the book is centred: -0.5 right page, 0.5 left page, 0 both.
  const cameraFor = (face: number) => {
    const turned = turnedAt(face);
    if (!onePage.matches && turned > 0 && turned < count) return 0;
    return face % 2 ? 0.5 : -0.5;
  };
  const camera = { x: -0.5, v: 0, goal: -0.5, held: false };
  let sway = 0;
  let frame = 0;
  let before = 0;

  function paint() {
    for (const sheet of active.values()) pose(sheet);
    const first = active.get(0)?.p ?? (turnedAt(current) > 0 ? 1 : 0);
    const final = active.get(count - 1)?.p ?? (turnedAt(current) === count ? 1 : 0);
    // A closed book rests at a slight angle and straightens as it opens.
    const tilt = -1.6 * (1 - first) + 1.4 * final;
    book.style.transform = `translateX(${(camera.x * 50).toFixed(3)}%) rotate(${tilt.toFixed(3)}deg)`;
    groundLeft.style.transform = `scaleX(${Math.max(0, -Math.cos(Math.PI * first)).toFixed(3)})`;
    groundRight.style.transform = `scaleX(${Math.max(0, Math.cos(Math.PI * final)).toFixed(3)})`;
    // The elastic goes back on once the cover is nearly down.
    book.classList.toggle('is-closed', current === 0 && first < 0.12);
    book.style.setProperty('--finished', final.toFixed(3));
    book.style.setProperty('--sway', `${sway.toFixed(2)}deg`);

    // Shadow thrown on the pages below by the highest sheet on each side.
    let left = 0;
    let right = 0;
    for (const { edgeX, edgeZ } of active.values()) {
      if (edgeZ < 0.004) continue;
      right = Math.max(right, edgeX + edgeZ * 0.4);
      left = Math.max(left, -edgeX + edgeZ * 0.16);
    }
    // Under a moving cover there is only table, which has its own shadow.
    if (active.has(0)) left = 0;
    if (active.has(count - 1)) right = 0;
    castRight.style.setProperty('--reach', clamp(right, 0, 1.1).toFixed(3));
    castLeft.style.setProperty('--reach', clamp(left, 0, 1.1).toFixed(3));
  }

  function tick(now: number) {
    const dt = clamp((now - before) / 1000, 0.001, 0.034);
    before = now;
    let moving = false;
    let push = 0;

    for (const sheet of active.values()) {
      if (sheet.delay > 0) {
        sheet.delay -= dt;
        moving = true;
        continue;
      }
      if (!sheet.held) {
        // The goal glides to the end and the sheet chases it: soft start, soft landing.
        const pace = dt * (isBoard(sheet.leaf) ? 1.7 : 2);
        sheet.goal += clamp(sheet.end - sheet.goal, -pace, pace);
      }
      const stiffness = sheet.held ? 26 : 10.5;
      for (let i = 0; i < 2; i++) {
        const h = dt / 2;
        sheet.v += (stiffness * stiffness * (sheet.goal - sheet.p) - 2 * stiffness * sheet.v) * h;
        sheet.p = clamp(sheet.p + sheet.v * h, 0, 1);
      }
      sheet.drift += (clamp(sheet.v * 0.8, -1, 1) - sheet.drift) * Math.min(1, dt * 9);
      push += sheet.v;
      moving = true;
    }

    const pull = camera.held ? 26 : 7.5;
    camera.v += (pull * pull * (camera.goal - camera.x) - 2 * pull * camera.v) * dt;
    camera.x += camera.v * dt;
    if (Math.abs(camera.goal - camera.x) + Math.abs(camera.v) > 0.0008) moving = true;
    else Object.assign(camera, { x: camera.goal, v: 0 });

    sway += (clamp(push * 7, -16, 16) - sway) * Math.min(1, dt * 6);
    if (Math.abs(sway) > 0.05) moving = true;
    else sway = 0;

    paint();
    if (settle()) layFlat();
    if (moving) frame = requestAnimationFrame(tick);
    else {
      frame = 0;
      prepare();
    }
  }

  /** Put landed sheets away, outermost first so nothing pokes through. */
  function settle(): boolean {
    let changed = false;
    for (;;) {
      const flying = [...active.keys()];
      if (!flying.length) return changed;
      const lo = active.get(Math.min(...flying))!;
      const hi = active.get(Math.max(...flying))!;
      const landed = (s: Sheet, side: 0 | 1) =>
        !s.held && s.delay <= 0 && s.end === side && Math.abs(s.p - side) < 0.0015 && Math.abs(s.v) < 0.03;
      const done = landed(lo, 1) ? lo : landed(hi, 0) ? hi : undefined;
      if (!done) return changed;
      active.delete(done.leaf);
      ready.get(done.leaf)?.el.remove();
      ready.set(done.leaf, done);
      changed = true;
    }
  }

  function run() {
    if (frame) return;
    before = performance.now();
    frame = requestAnimationFrame(tick);
  }

  /* ------------------------------------------------------------ navigation */

  function target(step: 1 | -1): number {
    if (onePage.matches) {
      let face = current + step;
      while (face > 0 && face < last && isEmpty(face)) face += step;
      return clamp(face, 0, last);
    }
    return Math.max(0, clamp(turnedAt(current) + step, 0, count) * 2 - 1);
  }

  function show(face: number) {
    const from = turnedAt(current);
    const to = turnedAt(face);

    // Let go of any page that was only being lifted.
    active.forEach((sheet) => (sheet.held = false));
    peeking = undefined;

    if (calm.matches) {
      active.forEach((sheet) => sheet.el.remove());
      active.clear();
    } else if (from !== to) {
      const end = to > from ? 1 : 0;
      const path = Array.from({ length: Math.abs(to - from) }, (_, i) =>
        end ? from + i : from - 1 - i,
      );
      // A long way: flick through a handful of sheets, ending on the last ones.
      const flicked = path.length > RIFFLE ? [path[0]!, ...path.slice(1 - RIFFLE)] : path;
      flicked.forEach((leaf, i) => {
        const sheet = lift(leaf);
        sheet.held = false;
        sheet.end = end;
        sheet.delay = flicked.length > 1 ? i * 0.085 : 0;
      });
    }

    current = face;
    camera.goal = cameraFor(face);
    camera.held = false;
    if (calm.matches) Object.assign(camera, { x: camera.goal, v: 0 });
    describe();
    layFlat();
    paint();
    if (calm.matches) return;
    run();
  }

  const visibleFaces = () => {
    const turned = turnedAt(current);
    return onePage.matches ? [current] : [turned * 2 - 1, turned * 2];
  };

  function describe() {
    const visible = visibleFaces();
    faces.forEach((el, i) => (el.inert = !visible.includes(i)));

    // A spread covers two faces but is a single sketch.
    const sketches = [
      ...new Map(
        visible
          .map((i) => faces[i])
          .filter((el) => el?.dataset.number)
          .map((el) => [el!.dataset.number!, el!.dataset.caption ?? '']),
      ),
    ];
    captions.replaceChildren(
      ...(sketches.some(([, caption]) => caption) ? sketches : []).map(([, caption]) => {
        const p = document.createElement('p');
        p.textContent = caption;
        return p;
      }),
    );
    const numbers = sketches.map(([number]) => number).join(' & ');
    status.textContent = numbers
      ? `${numbers} of ${root.dataset.total}`
      : current === 0
        ? 'tap to open'
        : current === last
          ? 'the end ☆'
          : '';
    prev.disabled = current === 0;
    next.classList.toggle('is-restart', current === last);
    next.setAttribute('aria-label', current === last ? 'Start over' : 'Next page');
  }

  const turn = (step: 1 | -1) => show(step === 1 && current === last ? 0 : target(step));

  prev.addEventListener('click', () => turn(-1));
  next.addEventListener('click', () => turn(1));

  window.addEventListener('keydown', (event) => {
    if (dialog.open || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowRight' && current !== last) turn(1);
    else if (event.key === 'ArrowLeft') turn(-1);
    else return;
    event.preventDefault();
  });

  /* --------------------------------------------------------------- pointer */

  /** Pointer position in page widths from the spine, or undefined off the book. */
  function locate(event: MouseEvent): number | undefined {
    const box = stage.getBoundingClientRect();
    const half = book.offsetWidth / 2;
    const x = (event.clientX - (box.left + box.width / 2)) / half - camera.x;
    const y = event.clientY - box.top - book.offsetTop;
    const right = turnedAt(current) < count;
    const left = turnedAt(current) > 0;
    if (y < 0 || y > book.offsetHeight || x > (right ? 1 : 0) || x < (left ? -1 : 0)) return;
    return x;
  }

  /** Which way a pointer over the outer edge of a page would turn it. */
  function edgeAt(event: MouseEvent): 1 | -1 | 0 {
    const x = locate(event);
    if (x === undefined) return 0;
    if (current === 0) return 1;
    if (current === last) return -1;
    if (x > 1 - EDGE) return 1;
    if (x < EDGE - 1) return -1;
    // One page at a time, the fold is that page's other edge.
    if (onePage.matches && Math.abs(x) < EDGE) return current % 2 ? 1 : -1;
    return 0;
  }

  const sketchAt = (event: MouseEvent) => {
    const x = locate(event);
    if (x === undefined) return null;
    const turned = turnedAt(current);
    return faces[x < 0 ? turned * 2 - 1 : turned * 2]?.querySelector<HTMLElement>('.book-sketch');
  };

  // Hovering the outer edge lifts it, as if a finger were under the paper.
  function peek(edge: 1 | -1 | 0) {
    const turned = turnedAt(current);
    const leaf = edge === 1 ? turned : edge === -1 ? turned - 1 : -1;
    if (peeking && peeking.leaf !== leaf) {
      if (peeking.held && !drag) peeking.held = false;
      peeking = undefined;
    }
    if (leaf < 0 || leaf >= count || peeking || calm.matches || drag) return;
    if (active.size) return;
    peeking = lift(leaf);
    peeking.held = true;
    const by = isBoard(leaf) ? 0.045 : 0.075;
    peeking.goal = edge === 1 ? by : 1 - by;
    layFlat();
    run();
  }

  interface Drag {
    id: number;
    x: number;
    y: number;
    step?: 1 | -1;
    to: number;
    sheet?: Sheet | undefined;
    from: number;
    lastX: number;
    lastTime: number;
    speed: number;
  }
  let press: Drag | undefined;
  let drag: Drag | undefined;
  let dragged = false;

  stage.addEventListener('pointerdown', (event) => {
    dragged = false;
    if (!event.isPrimary || event.button) return;
    press = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      to: current, from: 0, lastX: event.clientX, lastTime: event.timeStamp, speed: 0,
    };
  });

  stage.addEventListener('pointermove', (event) => {
    if (press && !drag) {
      const dx = event.clientX - press.x;
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(event.clientY - press.y)) startDrag(dx);
    }
    if (drag) return moveDrag(event);
    if (event.pointerType !== 'mouse') return;
    const edge = edgeAt(event);
    stage.dataset.cursor = edge ? 'turn' : sketchAt(event) ? 'zoom' : '';
    peek(edge);
  });

  function startDrag(dx: number) {
    const step = dx < 0 ? 1 : -1;
    const to = target(step);
    if (to === current || calm.matches) return;
    drag = press!;
    dragged = true;
    drag.x += dx; // start from here so the page doesn't jump
    drag.step = step;
    drag.to = to;
    if (turnedAt(to) !== turnedAt(current)) {
      peeking = undefined;
      const leaf = step === 1 ? turnedAt(current) : turnedAt(current) - 1;
      // Any other sheet still in the air carries on to where it was going.
      active.forEach((sheet) => (sheet.held = false));
      drag.sheet = lift(leaf);
      drag.sheet.held = true;
      drag.sheet.delay = 0;
      drag.from = drag.sheet.p;
      layFlat();
    }
    stage.setPointerCapture(drag.id);
    stage.dataset.cursor = 'drag';
    run();
  }

  function moveDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.id) return;
    const step = drag.step!;
    const travel = (book.offsetWidth / 2) * (onePage.matches ? 1 : 1.7);
    const amount = clamp(((drag.x - event.clientX) * step) / travel, 0, 1);
    const elapsed = Math.max(1, event.timeStamp - drag.lastTime);
    const speed = ((drag.lastX - event.clientX) * step) / elapsed;
    drag.speed += (speed - drag.speed) * 0.5;
    drag.lastX = event.clientX;
    drag.lastTime = event.timeStamp;
    if (drag.sheet) {
      // Follow the finger: its horizontal position maps to the page's angle.
      const along = Math.acos(1 - 2 * amount) / Math.PI;
      drag.sheet.goal = step === 1 ? drag.from + (1 - drag.from) * along : drag.from * (1 - along);
    }
    camera.held = true;
    camera.goal = cameraFor(current) + (cameraFor(drag.to) - cameraFor(current)) * amount;
    run();
  }

  function endDrag(event: PointerEvent, cancelled = false) {
    press = undefined;
    if (!drag || event.pointerId !== drag.id) return;
    const { sheet, step, to, x } = drag;
    const moved = ((x - event.clientX) * step!) / (book.offsetWidth / 2);
    const idle = event.timeStamp - drag.lastTime > 90;
    const flick = idle ? 0 : drag.speed;
    drag = undefined;
    delete stage.dataset.cursor;
    if (sheet) {
      sheet.held = false;
      sheet.goal = clamp(sheet.p + sheet.v * 0.08, 0, 1);
    }
    const commit = !cancelled && flick > -0.15 && (flick > 0.25 || moved > (onePage.matches ? 0.35 : 0.7));
    show(commit ? to : current);
  }
  stage.addEventListener('pointerup', (event) => endDrag(event));
  stage.addEventListener('pointercancel', (event) => endDrag(event, true));
  window.addEventListener('pointerup', () => (press = undefined));
  stage.addEventListener('pointerleave', () => {
    if (drag) return;
    delete stage.dataset.cursor;
    peek(0);
  });

  stage.addEventListener('click', (event) => {
    if (dragged) {
      dragged = false;
      return;
    }
    // detail is 0 when a button is activated from the keyboard.
    if (event.detail === 0) {
      const sketch = (event.target as Element).closest<HTMLElement>('.book-sketch');
      if (sketch) zoom(sketch);
      else turn(1);
      return;
    }
    const edge = edgeAt(event);
    const sketch = sketchAt(event);
    if (edge) {
      peeking = undefined;
      turn(edge);
    } else if (sketch) zoom(sketch);
  });

  /* ------------------------------------------------------------------ zoom */

  const dialog = get<HTMLDialogElement>('.book-zoom');
  const zoomScroll = get<HTMLElement>('.book-zoom-scroll');
  const zoomImage = get<HTMLImageElement>('.book-zoom img');
  const zoomCaption = get<HTMLElement>('.book-zoom-caption');
  let zoomedFrom: HTMLElement | undefined;

  /** Transform that puts the enlarged image back over the sketch in the book. */
  function overSketch(sketch: HTMLElement): string {
    const page = sketch.getBoundingClientRect();
    const spread = !sketch.classList.contains('book-sketch--whole');
    const width = page.width * (spread ? 2 : 1);
    const left = sketch.classList.contains('book-sketch--right') ? page.left - page.width : page.left;
    const box = zoomImage.getBoundingClientRect();
    const scale = Math.min(width / box.width, page.height / box.height);
    const x = left + width / 2 - (box.left + box.width / 2);
    const y = page.top + page.height / 2 - (box.top + box.height / 2);
    return `translate(${x}px, ${y}px) scale(${scale})`;
  }

  function zoom(sketch: HTMLElement) {
    zoomedFrom = sketch;
    const { zoom: full, alt, width, height } = sketch.dataset;
    // Start with the copy already on screen, then swap in the sharp one.
    zoomImage.src = sketch.querySelector('img')!.currentSrc || full!;
    zoomImage.alt = alt!;
    zoomScroll.style.setProperty('--width', width!);
    zoomScroll.style.setProperty('--height', height!);
    zoomCaption.textContent = sketch.closest<HTMLElement>('.book-face')!.dataset.caption ?? '';
    zoomScroll.classList.remove('is-full-size');
    dialog.showModal();
    const sharp = new Image();
    sharp.src = full!;
    sharp.decode().then(
      () => zoomedFrom === sketch && (zoomImage.src = full!),
      () => {},
    );
    if (calm.matches) return;
    dialog.animate([{ backgroundColor: 'transparent' }, {}], { duration: 260 });
    zoomImage.animate(
      [{ transform: overSketch(sketch), boxShadow: '0 0 0 #191919' }, { transform: 'rotate(0)' }],
      { duration: 460, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)' },
    );
  }

  let closing = false;
  async function closeZoom() {
    if (closing) return;
    if (zoomedFrom && !calm.matches && !zoomScroll.classList.contains('is-full-size')) {
      closing = true;
      dialog.animate([{}, { backgroundColor: 'transparent' }], { duration: 280, fill: 'forwards' });
      await zoomImage
        .animate([{ transform: 'rotate(0)' }, { transform: overSketch(zoomedFrom) }], {
          duration: 280,
          easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
          fill: 'forwards',
        })
        .finished.catch(() => {});
      closing = false;
    }
    dialog.close();
    [dialog, zoomImage].forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
    zoomedFrom = undefined;
  }

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeZoom();
  });
  // Click the enlarged sketch for full size; click anywhere else to close.
  dialog.addEventListener('click', (event) => {
    if (event.target !== zoomImage) return closeZoom();
    const box = zoomImage.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    const y = (event.clientY - box.top) / box.height;
    if (zoomScroll.classList.toggle('is-full-size')) {
      zoomScroll.scrollTo({
        left: x * zoomImage.offsetWidth - zoomScroll.clientWidth / 2,
        top: y * zoomImage.offsetHeight - zoomScroll.clientHeight / 2,
        behavior: 'instant',
      });
    }
  });

  /* ----------------------------------------------------------------- start */

  // Sheets are cut to the current page size, so start afresh when it changes.
  let size = book.offsetWidth;
  new ResizeObserver(() => {
    if (book.offsetWidth === size) return;
    size = book.offsetWidth;
    active.forEach((sheet) => sheet.el.remove());
    active.clear();
    drag = peeking = undefined;
    dropReady();
    show(current);
    Object.assign(camera, { x: camera.goal, v: 0 });
  }).observe(book);

  show(0);

  // Once, when the book first comes into view, the cover lifts to invite a tap.
  const greeter = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      greeter.disconnect();
      if (calm.matches) return;
      window.setTimeout(() => {
        if (current !== 0 || active.size || press) return;
        const cover = lift(0);
        cover.held = true;
        cover.goal = 0.07;
        layFlat();
        run();
        window.setTimeout(() => {
          if (!drag && peeking !== cover) cover.held = false;
        }, 420);
      }, 700);
    },
    { threshold: 0.6 },
  );
  greeter.observe(book);
}
