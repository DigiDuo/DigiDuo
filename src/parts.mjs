// Each vector panel uses the animation coordinate system.
export function machineParts(images, greenImages, finalPanel) {
  const parts = [];
  function surface() {
    const c = document.createElement('canvas');
    c.width = 808;
    c.height = 660;
    return c.getContext('2d');
  }
  images.forEach((image, side) => {
    const face = surface();
    face.drawImage(image, 0, 0, 808, 660);
    const shell = surface();
    shell.drawImage(face.canvas, 0, 0);
    const greenFace = surface();
    greenFace.drawImage(greenImages[side], 0, 0, 808, 660);
    const greenShell = surface();
    greenShell.drawImage(greenFace.canvas, 0, 0);
    const add = (kind, x, y, w, h, depth, keep, step = -1) => {
      const shape = new Path2D();
      const material = { knob: 1, trig: 2, screen: 3, screw: 4 }[kind] || 0;
      const radius = material === 1 || material === 4 ? w / 2 : 8;
      shape.roundRect(-w / 2, -h / 2, w, h, radius);
      const index = parts.length;
      parts.push({
        face: face.canvas,
        greenFace: greenFace.canvas,
        radius,
        material,
        kind,
        side,
        x,
        y,
        w,
        h,
        depth,
        shape,
        keep,
        step,
        seed: (index * 0.618034) % 1,
        spin: Math.sin(index * 31.7),
      });
      if (kind === 'case' || kind === 'screw') return;
      for (const texture of [shell, greenShell]) {
        texture.save();
        texture.translate(x, y);
        texture.fillStyle = '#08090b';
        texture.fill(shape);
        texture.strokeStyle = '#55565a';
        texture.lineWidth = 2;
        texture.stroke(shape);
        if (kind === 'knob') {
          texture.fillStyle = '#969696';
          texture.fillRect(-6, -6, 12, 12);
        }
        texture.restore();
      }
    };
    // The surviving pieces comprise a single set. The second set folds into it.
    // Offset the seams on each row. Tiles use the same panel texture.
    const rows = [0, 134, 281, 445, 556, 660];
    for (let row = 0; row < rows.length - 1; row++) {
      const edges = row % 2 ? [0, 127, 305, 484, 681, 808] : [0, 179, 357, 551, 704, 808];
      for (let col = 0; col < edges.length - 1; col++) {
        const w = edges[col + 1] - edges[col];
        const h = rows[row + 1] - rows[row];
        add('case', edges[col] + w / 2, rows[row] + h / 2, w, h, 18, !side);
        parts.at(-1).face = shell.canvas;
        parts.at(-1).greenFace = greenShell.canvas;
      }
    }
    add('screen', 257.5, 171.5, 229, 125, 15, !!side);
    for (let i = 0; i < 10; i++) {
      const x = i < 2 ? 65 : 445 + ((i - 2) % 4) * 99;
      const y = 121 + (i < 2 ? i : Math.floor((i - 2) / 4)) * 95;
      add('knob', x, y, 54, 54, 43, i % 2 === side);
    }
    for (let i = 0; i < 6; i++) add('key', 444 + i * 60, 297, 42, 42, 14, i >= 3 ? !!side : !side);
    for (let i = 0; i < 16; i++) {
      const x = side ? 165 + (i % 8) * 60.5 : 176 + (i % 8) * 79.5;
      add('trig', x, 508 + Math.floor(i / 8) * 85, side ? 43 : 68, 69, 22, !side, i);
    }
    for (const [x, y, w] of [
      [75, 335, 66],
      [168, 335, 43],
      [229, 335, 43],
      [289, 335, 43],
      [350, 335, 43],
      [75, 395, 43],
      [176, 395, 66],
      [256, 395, 66],
      [335, 395, 66],
      [75, 464, 66],
      [75, 529, 66],
      [75, 594, 66],
      [444, 365, 42],
      [444, 425, 42],
      [565, 365, 42],
      [505, 425, 42],
      [565, 425, 42],
      [625, 425, 42],
      [734, 425, 66],
    ]) {
      add('key', x, y, w, 42, 15, side === (x === 565 ? 1 : 0));
    }
    if (side) for (const x of [667, 746]) for (const y of [508, 593]) add('key', x, y, 44, 44, 16, false);
    // Hidden fasteners become visible only in the exploded view.
    for (let i = 0; i < 48; i++) {
      const d = 9 + (i % 4) * 2;
      add('screw', 38 + (i % 8) * 104, 42 + Math.floor(i / 8) * 110, d, d, 9 + (i % 5) * 3, false);
    }
  });

  // Only the assembled instrument gets the alternate markings.
  const dock = surface();
  dock.drawImage(finalPanel ?? images[0], 0, 0, 808, 660);
  for (const part of parts) part.dockFace = dock.canvas;
  return { parts, dockFace: dock.canvas };
}
