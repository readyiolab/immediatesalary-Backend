/**
 * Shared CSV / XLSX sheet builder. Reports pass rows that are already calculated.
 */
const XLSX = require('xlsx');
const { columnValue } = require('../config/loanBookColumns');

const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);
const DAY_MS = 24 * 60 * 60 * 1000;

const XLSX_FORMATS = {
  date: 'dd-mm-yyyy',
  month: 'mmm-yyyy',
  amount: '#,##0.00',
  percent: '0.00%',
  cePercent: '0.0%',
};

function escapeCsv(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** YYYY-MM-DD (or YYYY-MM) to an Excel serial date, timezone independent. */
function toExcelSerial(value, type) {
  if (!value) return null;
  const parts = String(value).split('-').map(Number);
  const [y, m] = parts;
  const d = type === 'month' ? 1 : parts[2];
  if (!y || !m || !d) return null;
  return (Date.UTC(y, m - 1, d) - EXCEL_EPOCH_UTC) / DAY_MS;
}

function buildCsv(columns, rows) {
  const lines = [columns.map((c) => escapeCsv(c.header)).join(',')];
  for (const row of rows) {
    lines.push(columns.map((c) => escapeCsv(columnValue(c, row))).join(','));
  }
  return lines.join('\r\n');
}

/** CSV with titled sections separated by a blank line. `sections` is [{ title, columns, rows }]. */
function buildSectionCsv(sections) {
  const blocks = [];
  for (const section of sections) {
    const lines = [section.title, section.columns.map((c) => escapeCsv(c.header)).join(',')];
    for (const row of section.rows) {
      lines.push(section.columns.map((c) => {
        const value = columnValue(c, row);
        const shown = c.type === 'cePercent' && value != null && value !== '' ? `${value}%` : value;
        return escapeCsv(shown);
      }).join(','));
    }
    blocks.push(lines.join('\r\n'));
  }
  return blocks.join('\r\n\r\n');
}

function formatNumericCell(sheet, ref, column, cell) {
  const fmt = XLSX_FORMATS[column.type];
  if (!fmt || !cell || cell.t !== 'n') return;
  if (column.type === 'cePercent') {
    sheet[ref] = { t: 'n', v: cell.v / 100, z: fmt };
    return;
  }
  cell.z = fmt;
}

function applyCellFormats(sheet, columns, rows) {
  rows.forEach((row, rIdx) => {
    columns.forEach((column, cIdx) => {
      const fmt = XLSX_FORMATS[column.type];
      if (!fmt) return;
      const ref = XLSX.utils.encode_cell({ r: rIdx + 1, c: cIdx });
      const cell = sheet[ref];
      if (!cell) return;
      if (column.type === 'date' || column.type === 'month') {
        const serial = toExcelSerial(columnValue(column, row), column.type);
        if (serial === null) return;
        sheet[ref] = { t: 'n', v: serial, z: fmt };
      } else {
        formatNumericCell(sheet, ref, column, cell);
      }
    });
  });
}

function buildSheet(columns, rows) {
  const aoa = [columns.map((c) => c.header)];
  for (const row of rows) aoa.push(columns.map((c) => columnValue(c, row)));
  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  applyCellFormats(sheet, columns, rows);
  sheet['!cols'] = columns.map((c) => ({ wch: Math.max(10, Math.min(28, c.header.length + 4)) }));
  if (rows.length || columns.length) {
    sheet['!autofilter'] = {
      ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: columns.length - 1 } }),
    };
  }
  return sheet;
}

/**
 * One worksheet with several titled tables stacked vertically.
 * Formatting is applied per section; there is no autofilter (the sheet is not one table).
 */
function buildStackedSheet(sections, lead = []) {
  const aoa = [];
  const placements = [];
  for (const line of lead) aoa.push(line);
  if (lead.length) aoa.push([]);
  for (const section of sections) {
    if (aoa.length) aoa.push([]);
    const titleRow = aoa.length;
    aoa.push([section.title]);
    const headerRow = aoa.length;
    aoa.push(section.columns.map((c) => c.header));
    const firstData = aoa.length;
    for (const row of section.rows) aoa.push(section.columns.map((c) => columnValue(c, row)));
    if (section.footer) aoa.push([section.footer]);
    placements.push({ columns: section.columns, rows: section.rows, headerRow, firstData, titleRow });
  }
  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  for (const place of placements) {
    place.rows.forEach((row, rIdx) => {
      place.columns.forEach((column, cIdx) => {
        const fmt = XLSX_FORMATS[column.type];
        if (!fmt) return;
        const ref = XLSX.utils.encode_cell({ r: place.firstData + rIdx, c: cIdx });
        const cell = sheet[ref];
        if (!cell) return;
        if (column.type === 'date' || column.type === 'month') {
          const serial = toExcelSerial(columnValue(column, row), column.type);
          if (serial === null) return;
          sheet[ref] = { t: 'n', v: serial, z: fmt };
        } else {
          formatNumericCell(sheet, ref, column, cell);
        }
      });
    });
  }
  return sheet;
}

function writeWorkbook(sheets) {
  const workbook = XLSX.utils.book_new();
  for (const entry of sheets) {
    const sheet = entry.sheet || (entry.stacked ? buildStackedSheet(entry.stacked, entry.lead) : XLSX.utils.aoa_to_sheet(entry.aoa || []));
    XLSX.utils.book_append_sheet(workbook, sheet, entry.name.slice(0, 31));
  }
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

const CSV_TYPE = 'text/csv; charset=utf-8';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

module.exports = {
  escapeCsv,
  toExcelSerial,
  buildCsv,
  buildSectionCsv,
  buildSheet,
  buildStackedSheet,
  writeWorkbook,
  CSV_TYPE,
  XLSX_TYPE,
};
