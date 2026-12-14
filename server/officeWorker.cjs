const { parentPort, workerData } = require('node:worker_threads');

function workbook(bytes) {
  const XLSX = require('@e965/xlsx');
  const maxRows = 2000;
  const maxCols = 100;
  const book = XLSX.read(bytes, {
    type: 'buffer', sheetRows: maxRows, cellHTML: false, cellFormula: true,
    bookVBA: false, cellStyles: false,
  });
  const names = book.SheetNames.filter((_, i) => !book.Workbook?.Sheets?.[i]?.Hidden);
  if (!names.length || names.length > 100) throw new Error('Unsupported sheet count');
  let remaining = 500000;
  let characters = 0;
  const sheets = names.map(name => {
    const sheet = book.Sheets[name];
    if (!sheet?.['!ref']) return { name, columns: [], rows: [], truncated: false };
    const { e } = XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref']);
    const width = Math.min(maxCols, e.c + 1);
    const height = Math.min(maxRows, e.r + 1, Math.floor(remaining / width));
    remaining -= width * height;
    const columns = Array.from({ length: width }, (_, c) => XLSX.utils.encode_col(c));
    let truncated = height <= e.r || width <= e.c;
    const rows = Array.from({ length: height }, (_, row) => columns.map(column => {
      const cell = sheet[column + (row + 1)];
      if (!cell) return '';
      const value = cell.v == null && cell.f ? '=' + cell.f : XLSX.utils.format_cell(cell);
      if (value.length > 4096) truncated = true;
      characters += Math.min(4096, value.length);
      if (characters > 8000000) throw new Error('Too much text');
      return value.slice(0, 4096);
    }));
    return { name, columns, rows, truncated };
  });
  return { type: 'excel', sheets };
}

async function parse() {
  const { extension, bytes } = workerData;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = buffer.readUInt32LE(0);
  if (signature !== 0x04034b50 && signature !== 0xe011cfd0) throw new Error('Invalid document');
  if (extension.startsWith('xls')) return workbook(buffer);
  if (extension === 'doc') {
    const WordExtractor = require('word-extractor');
    const doc = await new WordExtractor().extract(buffer);
    return { type: 'text', text: doc.getBody() };
  }
  const mammoth = require('mammoth');
  const result = await mammoth.convertToHtml({ buffer }, {
    externalFileAccess: false, includeEmbeddedStyleMap: false,
  });
  return { type: 'word', html: result.value };
}

parse().then(result => {
  if (Buffer.byteLength(JSON.stringify(result)) > 24 * 1024 * 1024) throw new Error('Preview too large');
  parentPort.postMessage(result);
}).catch(() => parentPort.postMessage(null));
