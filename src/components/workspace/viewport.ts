export const grid = { padding: 12, gap: 8, minWidth: 112, pitch: 128 };

export function gridColumns(width: number) {
  return Math.max(1, Math.floor((width - 2 * grid.padding + grid.gap) / (grid.minWidth + grid.gap)));
}

// Update in blocks so a trackpad gesture doesn't reconcile the pane for every pixel.
export function viewportRange(count: number, columns: number, pitch: number, height: number, scrollTop: number) {
  const rows = Math.ceil(count / columns);
  const buffer = Math.ceil(240 / pitch);
  const first = Math.max(0, Math.min(Math.floor(scrollTop / pitch), rows - Math.ceil(height / pitch)));
  const start = Math.max(0, first - buffer);
  const end = Math.min(rows, first + Math.ceil(height / pitch) + buffer * 2);
  return { from: start * columns, to: Math.min(count, end * columns),
    before: start * pitch, after: (rows - end) * pitch };
}

export function gridHits(count: number, columns: number, width: number,
  rect: { top: number; bottom: number; left: number; right: number }) {
  const { padding, gap, pitch } = grid;
  const stride = (width - 2 * padding + gap) / columns;
  const first = Math.max(0, Math.floor((rect.top - padding) / pitch));
  const hits: number[] = [];
  for (let row = first; row * columns < count; row++) {
    const y = padding + row * pitch;
    if (y >= rect.bottom) break;
    if (y + pitch - gap <= rect.top) continue;
    for (let col = 0; col < columns && row * columns + col < count; col++) {
      const x = padding + col * stride;
      if (x < rect.right && x + stride - gap > rect.left) hits.push(row * columns + col);
    }
  }
  return hits;
}
