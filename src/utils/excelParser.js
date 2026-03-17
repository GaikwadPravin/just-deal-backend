/**
 * Excel / CSV parser utility using SheetJS (xlsx)
 * Handles .xlsx, .xls, and .csv from a Buffer
 */
const XLSX = require('xlsx');

/**
 * Parse file buffer → { headers, rows, preview }
 * @param {Buffer} buffer
 * @param {string} originalname
 * @returns {{ headers: string[], rows: object[], preview: any[][], rowCount: number }}
 */
function parseRentRollFile(buffer, originalname = '') {
  const ext = originalname.split('.').pop()?.toLowerCase();

  const workbook = XLSX.read(buffer, {
    type: 'buffer',
    cellDates: true,
    cellNF: false,
    cellText: false,
    raw: false,
    dateNF: 'yyyy-mm-dd',
  });

  // Use first non-empty sheet
  const sheetName = workbook.SheetNames.find((n) => {
    const ws = workbook.Sheets[n];
    return ws && Object.keys(ws).length > 1;
  }) || workbook.SheetNames[0];

  const sheet = workbook.Sheets[sheetName];
  if (!sheet) throw new Error('No readable sheet found in the uploaded file');

  // Convert to array-of-arrays first to get raw headers
  const aoA = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
    blankrows: false,
    raw: false,
    dateNF: 'yyyy-mm-dd',
  });

  if (!aoA || aoA.length < 2) {
    throw new Error('File appears to be empty or has no data rows');
  }

  // Find header row — skip fully-empty leading rows
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(10, aoA.length); i++) {
    const row = aoA[i];
    const nonEmpty = row.filter((c) => c !== null && c !== undefined && String(c).trim() !== '');
    if (nonEmpty.length >= 3) { headerRowIdx = i; break; }
  }

  const rawHeaders = aoA[headerRowIdx].map((h) =>
    String(h ?? '').trim().replace(/\s+/g, ' ')
  );

  // Remove completely empty header columns
  const validColIndices = rawHeaders
    .map((h, i) => (h ? i : -1))
    .filter((i) => i >= 0);

  const headers = validColIndices.map((i) => rawHeaders[i]);

  // Build rows as objects
  const dataRows = aoA.slice(headerRowIdx + 1);
  const rows = dataRows
    .filter((row) => {
      // Skip fully empty rows
      const vals = validColIndices.map((i) => row[i]);
      return vals.some((v) => v !== null && v !== undefined && String(v).trim() !== '');
    })
    .filter((row) => {
      // Skip garbage rows: property group headers, summary rows, total rows
      // These appear in many exported rent rolls and must not be treated as units
      const firstCell = String(row[validColIndices[0]] ?? '').trim();
      if (!firstCell) return false;
      // "52 Units" or "Total 52 Units" style summary/total rows
      if (/^\d+\s+units?$/i.test(firstCell)) return false;
      if (/^total\s+\d+\s+units?/i.test(firstCell)) return false;
      // Property group header: very long text with almost all other cells empty
      const nonNull = validColIndices.filter((i) => {
        const v = row[i];
        return v !== null && v !== undefined && String(v).trim() !== '';
      });
      if (firstCell.length > 20 && nonNull.length <= 2) return false;
      return true;
    })
    .map((row) => {
      const obj = {};
      validColIndices.forEach((colIdx, j) => {
        obj[headers[j]] = row[colIdx] ?? '';
      });
      return obj;
    });

  // Preview: first 5 rows as array-of-arrays (for UI display)
  const preview = rows.slice(0, 5).map((row) => headers.map((h) => row[h] ?? ''));

  return {
    headers,
    rows,
    rowCount: rows.length,
    preview,
  };
}

/**
 * Apply column mapping to raw rows → array of normalised unit objects
 * @param {object[]} rawRows
 * @param {Record<string,string>} mapping  { db_field: excel_header }
 * @returns {object[]}
 */
function applyMapping(rawRows, mapping) {
  return rawRows.map((row) => {
    const unit = {};
    for (const [dbField, excelHeader] of Object.entries(mapping)) {
      if (!excelHeader) continue;
      const rawVal = row[excelHeader];
      unit[dbField] = parseFieldValue(dbField, rawVal);
    }
    return unit;
  });
}

function parseFieldValue(field, raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const v = String(raw).trim();

  // Numeric fields
  const numericFields = [
    'net_sqft', 'bedrooms', 'lease_term_months',
    'market_rent', 'contractual_rent', 'recurring_concessions', 'net_effective_rent',
  ];
  if (numericFields.includes(field)) {
    const n = parseFloat(v.replace(/[$,\s]/g, ''));
    return isNaN(n) ? null : n;
  }

  // Integer fields
  if (['net_sqft', 'bedrooms', 'lease_term_months'].includes(field)) {
    const n = parseInt(v, 10);
    return isNaN(n) ? null : n;
  }

  // Bathroom can be decimal (1.5)
  if (field === 'bathrooms') {
    const n = parseFloat(v.replace(/[$,\s]/g, ''));
    return isNaN(n) ? null : n;
  }

  // Date fields
  const dateFields = ['lease_start_date', 'lease_end_date', 'move_in_date', 'move_out_date'];
  if (dateFields.includes(field)) {
    return parseDateValue(v);
  }

  return v;
}

function parseDateValue(v) {
  if (!v) return null;
  // Already ISO format
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  // Excel serial number
  if (/^\d{5}$/.test(v)) {
    const d = XLSX.SSF.parse_date_code(parseInt(v));
    if (d) return `${d.y}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`;
  }
  const d = new Date(v);
  if (!isNaN(d.getTime())) {
    return d.toISOString().slice(0, 10);
  }
  return null;
}

module.exports = { parseRentRollFile, applyMapping };
