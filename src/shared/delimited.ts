import type { SheetPreview } from './office';

// Keep quoted newlines, escaped quotes and leading zeroes in the sample.
export function delimited(text: string, separator: string, name: string): SheetPreview {
  const rows: string[][] = [];
  let row: string[] = [];
  let quoted = false;
  let field = '';
  let truncated = false;
  let width = 0;
  function cell() {
    if (row.length < 100) row.push(field);
    else truncated = true;
    field = '';
  }
  function line() {
    cell();
    width = Math.max(width, row.length);
    rows.push(row);
    row = [];
  }
  const input = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    if (rows.length === 1000) { truncated = true; break; }
    const c = input[i];
    if (c === '"' && (quoted || !field)) {
      if (quoted && input[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === separator) cell();
    else if (!quoted && (c === '\n' || c === '\r')) {
      line();
      if (c === '\r' && input[i + 1] === '\n') i++;
    } else if (field.length < 4096) field += c;
    else truncated = true;
  }
  if (row.length || field || input.endsWith('"')) line();
  return { name, rows, columns: Array.from({ length: width }, (_, i) => String(i + 1)), truncated: truncated || quoted };
}
