// Downloads a report as a real .xlsx instead of raw CSV.
//
// A CSV has no column widths, so Excel shows dates in its narrow default column as "########". Here the CSV the server
// streams is read as text, numbers are stored as numbers (so they sum and sort), everything else stays exactly as the
// server wrote it, and every column is sized to its content.

type XlsxModule = typeof import('xlsx');

const NUMBER = /^-?\d+(\.\d+)?$/;
const MIN_WIDTH = 8;
const MAX_WIDTH = 60;

/** Build a workbook from CSV text. Takes the xlsx module so it loads only when someone exports. */
export function csvToWorkbook(XLSX: XlsxModule, csv: string, sheetName = 'Report') {
  // raw: keep every cell as the text the server wrote (no date/time guessing, no "1e5"-style surprises).
  const ws = XLSX.read(csv.replace(/^﻿/, ''), { type: 'string', raw: true }).Sheets.Sheet1;
  const range = XLSX.utils.decode_range(ws['!ref'] ?? 'A1');
  const widths: number[] = [];

  for (let r = range.s.r; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (!cell) continue;
      const text = String(cell.v ?? '');
      // Plain numbers become real numbers below the header row, so totals and sorting work.
      if (r > range.s.r && cell.t === 's' && NUMBER.test(text)) {
        ws[addr] = { t: 'n', v: Number(text) };
      }
      widths[c] = Math.max(widths[c] ?? 0, text.length);
    }
  }

  ws['!cols'] = Array.from({ length: range.e.c - range.s.c + 1 }, (_, i) => ({
    wch: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, (widths[i] ?? 0) + 2)),
  }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  return wb;
}

/** Turn the CSV blob the server returned into an .xlsx file and save it. `filename` should end in .xlsx. */
export async function downloadCsvBlobAsXlsx(csvBlob: Blob, filename: string, sheetName?: string): Promise<void> {
  const [XLSX, csv] = await Promise.all([import('xlsx'), csvBlob.text()]);
  const wb = csvToWorkbook(XLSX, csv, sheetName);
  const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const url = URL.createObjectURL(
    new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
