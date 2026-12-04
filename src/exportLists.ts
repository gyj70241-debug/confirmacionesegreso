import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  UnderlineType,
  VerticalAlign,
  WidthType,
} from 'docx';
import { jsPDF } from 'jspdf';
import autoTable, { type RowInput } from 'jspdf-autotable';

export type ExportListType = 'attending' | 'spouses' | 'absent';
export type ExportFormat = 'word' | 'pdf';

export interface ExportGuestInput {
  id: number;
  categoryId?: number;
  name: string;
  cargo?: string;
  phone?: string;
  status?: string;
  companion?: string;
}

export interface ExportDocumentOptions {
  city?: string;
  customDate?: string;
  signerName?: string;
  signerTitle?: string;
}

interface TableColumnSpec {
  header: string;
  widthPct: number;
  widthDxa: number;
  widthMm: number;
  align: 'center' | 'left';
}

interface ListSpec {
  title: string;
  fileBase: string;
  columns: [
    TableColumnSpec,
    TableColumnSpec,
    TableColumnSpec,
    TableColumnSpec,
    TableColumnSpec,
    TableColumnSpec,
  ];
  buildRow: (
    guest: ExportGuestInput,
    index: number
  ) => [string, string, string, string, string, string];
}

const SPANISH_MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

const KNOWN_RANK_TOKENS = new Set([
  'EXCMO',
  'SR',
  'SRA',
  'DR',
  'DRA',
  'LIC',
  'ING',
  'DIP',
  'GRAL',
  'EJTO',
  'FZA',
  'AE',
  'AÉ',
  'DIV',
  'BRIG',
  'ALMTE',
  'V',
  'C',
  'CNL',
  'CNEL',
  'TCNL',
  'TC',
  'TTE',
  'CRL',
  'CORONEL',
  'MY',
  'CAP',
  'NAV',
  'SOF',
  'MTRE',
  'SGTO',
  'DAEN',
  'DEM',
  'DIM',
  'DCEM',
  'OEM',
  'OEMA',
  'MSC',
  'CAD',
  'INF',
  'COM',
  'INT',
  'EB',
  'EA',
  'EP',
  'SP',
  'RA',
]);

// LETTER SIZE: 8.5 x 11 IN (215.9 x 279.4 MM), MARGINS: TOP/BOTTOM 20MM, LEFT/RIGHT 22MM
// PRINTABLE WIDTH = 171.9MM = 9746 DXA (TWIPS)
const PAGE_WIDTH_DXA = 12240;
const PAGE_HEIGHT_DXA = 15840;
const MARGIN_TB_DXA = 1134; // ~20mm
const MARGIN_LR_DXA = 1247; // ~22mm
const CONTENT_WIDTH_DXA = PAGE_WIDTH_DXA - MARGIN_LR_DXA * 2; // 9746

const PDF_MARGIN_TOP_MM = 20;
const PDF_MARGIN_BOTTOM_MM = 20;
const PDF_MARGIN_LR_MM = 22;
const PDF_CONTENT_WIDTH_MM = 215.9 - PDF_MARGIN_LR_MM * 2; // 171.9mm

const INSTITUTIONAL_LINES = [
  'FACULTAD DE CIENCIAS Y ARTES MILITARES TERRESTRES',
  'ESCUELA DE COMANDO Y ESTADO MAYOR DEL EJÉRCITO',
  '“MCAL. ANDRÉS DE SANTA CRUZ”',
  'BOLIVIA',
] as const;

const DEFAULT_CITY = 'Cochabamba';
const DEFAULT_COMMANDER_NAME = 'Gral. Brig. José Jhonny Pardo Pardo';
const DEFAULT_COMMANDER_TITLE = 'COMANDANTE DE LA ECEME.';

function padTwo(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDocumentDate(options?: ExportDocumentOptions, date: Date = new Date()): string {
  const customDate = (options?.customDate || '').trim();
  if (customDate) {
    return customDate;
  }
  const city = (options?.city || '').trim() || DEFAULT_CITY;
  const day = padTwo(date.getDate());
  const month = SPANISH_MONTHS[date.getMonth()] || 'enero';
  const year = date.getFullYear();
  return `${city}, ${day} de ${month} de ${year}.`;
}

function resolveSignerName(options?: ExportDocumentOptions): string {
  return (options?.signerName || '').trim() || DEFAULT_COMMANDER_NAME;
}

function resolveSignerTitle(options?: ExportDocumentOptions): string {
  return (options?.signerTitle || '').trim().toUpperCase() || DEFAULT_COMMANDER_TITLE;
}

export function splitRankAndName(rawName: string): { grade: string; fullName: string } {
  const normalized = String(rawName || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!normalized) {
    return { grade: '', fullName: '' };
  }

  const tokens = normalized.split(' ');
  const rankTokens: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const clean = token.replace(/[().]/g, '').toUpperCase();
    const isRankOrHonorific =
      token.endsWith('.') ||
      /^\([A-Z]{1,4}\.?\)?$/.test(token.toUpperCase()) ||
      KNOWN_RANK_TOKENS.has(clean);

    // ENSURE WE ALWAYS LEAVE AT LEAST ONE TOKEN FOR THE PERSON NAME
    if (isRankOrHonorific && i < tokens.length - 1) {
      rankTokens.push(token);
    } else {
      break;
    }
  }

  if (rankTokens.length === 0) {
    return { grade: '', fullName: normalized.toUpperCase() };
  }

  return {
    grade: rankTokens.join(' ').toUpperCase(),
    fullName: tokens.slice(rankTokens.length).join(' ').toUpperCase(),
  };
}

function buildColumns(
  col4Header: string,
  col4Align: 'center' | 'left',
  col5Header: string,
  col5Align: 'center' | 'left',
  widthsPct: [number, number, number, number, number, number]
): [
  TableColumnSpec,
  TableColumnSpec,
  TableColumnSpec,
  TableColumnSpec,
  TableColumnSpec,
  TableColumnSpec,
] {
  const specs: Array<{ header: string; align: 'center' | 'left'; pct: number }> = [
    { header: 'Nº', align: 'center', pct: widthsPct[0] },
    { header: 'GRADO', align: 'left', pct: widthsPct[1] },
    { header: 'NOMBRES Y APELLIDOS', align: 'left', pct: widthsPct[2] },
    { header: col4Header, align: col4Align, pct: widthsPct[3] },
    { header: col5Header, align: col5Align, pct: widthsPct[4] },
    { header: 'CELULAR / CONTACTO', align: 'left', pct: widthsPct[5] },
  ];

  let usedDxa = 0;
  let usedMm = 0;

  const result = specs.map((item, idx) => {
    const isLast = idx === specs.length - 1;
    const widthDxa = isLast
      ? CONTENT_WIDTH_DXA - usedDxa
      : Math.round((CONTENT_WIDTH_DXA * item.pct) / 100);
    const widthMm = isLast
      ? Number((PDF_CONTENT_WIDTH_MM - usedMm).toFixed(2))
      : Number(((PDF_CONTENT_WIDTH_MM * item.pct) / 100).toFixed(2));
    usedDxa += widthDxa;
    usedMm += widthMm;

    return {
      header: item.header,
      widthPct: item.pct,
      widthDxa,
      widthMm,
      align: item.align,
    };
  });

  return result as [
    TableColumnSpec,
    TableColumnSpec,
    TableColumnSpec,
    TableColumnSpec,
    TableColumnSpec,
    TableColumnSpec,
  ];
}

function getListSpec(listType: ExportListType): ListSpec {
  if (listType === 'spouses') {
    return {
      title: 'RELACIÓN NOMINAL DE INVITADOS QUE ASISTEN CON ESPOSA.',
      fileBase: 'RELACION_NOMINAL_CON_ESPOSA_ECEME_2026',
      columns: buildColumns('ASISTE', 'center', 'ESPOSA', 'left', [6, 15, 31, 11, 20, 17]),
      buildRow: (guest, index) => {
        const { grade, fullName } = splitRankAndName(guest.name);
        const spouseName = (guest.companion || '').trim().toUpperCase();
        const phone = (guest.phone || '').trim().toUpperCase();
        return [
          `${index + 1}.`,
          grade,
          fullName,
          'SÍ',
          spouseName || 'SIN REGISTRAR',
          phone || '—',
        ];
      },
    };
  }

  if (listType === 'absent') {
    return {
      title: 'RELACIÓN NOMINAL DE INVITADOS QUE NO ASISTEN.',
      fileBase: 'RELACION_NOMINAL_NO_ASISTEN_ECEME_2026',
      columns: buildColumns('CARGO', 'left', 'ASISTE', 'center', [6, 15, 30, 22, 11, 16]),
      buildRow: (guest, index) => {
        const { grade, fullName } = splitRankAndName(guest.name);
        const cargo = (guest.cargo || '').trim().toUpperCase() || '—';
        const phone = (guest.phone || '').trim().toUpperCase();
        return [`${index + 1}.`, grade, fullName, cargo, 'NO ASISTE', phone || '—'];
      },
    };
  }

  return {
    title: 'RELACIÓN NOMINAL DE INVITADOS QUE ASISTEN.',
    fileBase: 'RELACION_NOMINAL_ASISTEN_ECEME_2026',
    columns: buildColumns('ASISTE', 'center', 'ESPOSA', 'left', [6, 15, 31, 12, 19, 17]),
    buildRow: (guest, index) => {
      const { grade, fullName } = splitRankAndName(guest.name);
      const isCouple = guest.status === 'PAREJA';
      const spouseName = (guest.companion || '').trim().toUpperCase();
      const phone = (guest.phone || '').trim().toUpperCase();
      return [
        `${index + 1}.`,
        grade,
        fullName,
        isCouple ? 'CON ESPOSA' : 'SOLO',
        isCouple ? spouseName || 'SIN REGISTRAR' : '—',
        phone || '—',
      ];
    },
  };
}

function buildRowsForExport(
  spec: ListSpec,
  guests: ExportGuestInput[]
): Array<[string, string, string, string, string, string]> {
  if (!guests || guests.length === 0) {
    const emptyRows: Array<[string, string, string, string, string, string]> = [];
    for (let i = 0; i < 24; i += 1) {
      emptyRows.push([`${i + 1}.`, '', '', '', '', '']);
    }
    return emptyRows;
  }
  return guests.map((guest, idx) => spec.buildRow(guest, idx));
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 4000);
}

const NO_BORDER = {
  style: BorderStyle.NONE,
  size: 0,
  color: 'FFFFFF',
};

const BLACK_CELL_BORDER = {
  style: BorderStyle.SINGLE,
  size: 6, // 0.75pt solid black
  color: '000000',
};

async function downloadWordDocument(
  spec: ListSpec,
  rows: Array<[string, string, string, string, string, string]>,
  options?: ExportDocumentOptions
): Promise<void> {
  const headerBlockWidthDxa = 5600; // Matches exact width of line 1 at top-left

  const headerBlockTable = new Table({
    width: { size: headerBlockWidthDxa, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    alignment: AlignmentType.LEFT,
    borders: {
      top: NO_BORDER,
      bottom: NO_BORDER,
      left: NO_BORDER,
      right: NO_BORDER,
      insideHorizontal: NO_BORDER,
      insideVertical: NO_BORDER,
    },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: headerBlockWidthDxa, type: WidthType.DXA },
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            borders: {
              top: NO_BORDER,
              bottom: NO_BORDER,
              left: NO_BORDER,
              right: NO_BORDER,
            },
            children: INSTITUTIONAL_LINES.map((line, index) => {
              const isBolivia = index === INSTITUTIONAL_LINES.length - 1;
              return new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: {
                  before: 0,
                  after: isBolivia ? 0 : 20,
                  line: 240,
                },
                children: [
                  new TextRun({
                    text: line,
                    font: 'Arial',
                    size: 19, // 9.5pt
                    bold: true,
                    color: '000000',
                    underline: isBolivia ? { type: UnderlineType.SINGLE } : undefined,
                  }),
                ],
              });
            }),
          }),
        ],
      }),
    ],
  });

  const titleParagraph = new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 260, after: 220 },
    keepNext: true,
    children: [
      new TextRun({
        text: spec.title,
        font: 'Arial',
        size: 23, // 11.5pt
        bold: true,
        color: '000000',
      }),
    ],
  });

  const tableHeaderRow = new TableRow({
    tableHeader: true,
    cantSplit: true,
    height: { value: 420, rule: 'atLeast' },
    children: spec.columns.map(
      (col) =>
        new TableCell({
          width: { size: col.widthDxa, type: WidthType.DXA },
          verticalAlign: VerticalAlign.CENTER,
          shading: {
            fill: 'D9D9D9',
            type: ShadingType.CLEAR,
            color: 'auto',
          },
            margins: { top: 75, bottom: 75, left: 70, right: 70 },
            borders: {
              top: BLACK_CELL_BORDER,
              bottom: BLACK_CELL_BORDER,
              left: BLACK_CELL_BORDER,
              right: BLACK_CELL_BORDER,
            },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 0, after: 0 },
                children: [
                  new TextRun({
                    text: col.header,
                    font: 'Arial',
                    size: 18, // 9pt
                    bold: true,
                    color: '000000',
                  }),
                ],
              }),
            ],
          })
    ),
  });

  const tableBodyRows = rows.map(
    (cells) =>
      new TableRow({
        cantSplit: true,
        height: { value: 410, rule: 'atLeast' },
        children: cells.map((cellText, colIndex) => {
          const col = spec.columns[colIndex];
          return new TableCell({
            width: { size: col.widthDxa, type: WidthType.DXA },
            verticalAlign: VerticalAlign.CENTER,
            margins: { top: 60, bottom: 60, left: 70, right: 70 },
            borders: {
              top: BLACK_CELL_BORDER,
              bottom: BLACK_CELL_BORDER,
              left: BLACK_CELL_BORDER,
              right: BLACK_CELL_BORDER,
            },
            children: [
              new Paragraph({
                alignment:
                  col.align === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT,
                spacing: { before: 0, after: 0, line: 225 },
                children: [
                  new TextRun({
                    text: cellText,
                    font: 'Arial',
                    size: colIndex === 0 ? 18 : 17, // 9pt Nº, 8.5pt text
                    bold: false,
                    color: '000000',
                  }),
                ],
              }),
            ],
          });
        }),
      })
  );

  const mainTable = new Table({
    width: { size: CONTENT_WIDTH_DXA, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: spec.columns.map((c) => c.widthDxa),
    borders: {
      top: BLACK_CELL_BORDER,
      bottom: BLACK_CELL_BORDER,
      left: BLACK_CELL_BORDER,
      right: BLACK_CELL_BORDER,
      insideHorizontal: BLACK_CELL_BORDER,
      insideVertical: BLACK_CELL_BORDER,
    },
    rows: [tableHeaderRow, ...tableBodyRows],
  });

  const dateParagraph = new Paragraph({
    alignment: AlignmentType.RIGHT,
    spacing: { before: 380, after: 700 },
    keepNext: true,
    children: [
      new TextRun({
        text: formatDocumentDate(options),
        font: 'Arial',
        size: 21, // 10.5pt
        bold: false,
        color: '000000',
      }),
    ],
  });

  const commanderNameParagraph = new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 0, after: 40 },
    keepNext: true,
    children: [
      new TextRun({
        text: resolveSignerName(options),
        font: 'Arial',
        size: 21, // 10.5pt
        bold: false,
        color: '000000',
      }),
    ],
  });

  const commanderTitleParagraph = new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 0, after: 0 },
    children: [
      new TextRun({
        text: resolveSignerTitle(options),
        font: 'Arial',
        size: 21, // 10.5pt
        bold: true,
        color: '000000',
      }),
    ],
  });

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              width: PAGE_WIDTH_DXA,
              height: PAGE_HEIGHT_DXA,
            },
            margin: {
              top: MARGIN_TB_DXA,
              bottom: MARGIN_TB_DXA,
              left: MARGIN_LR_DXA,
              right: MARGIN_LR_DXA,
            },
          },
        },
        children: [
          headerBlockTable,
          titleParagraph,
          mainTable,
          dateParagraph,
          commanderNameParagraph,
          commanderTitleParagraph,
        ],
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  triggerBlobDownload(blob, `${spec.fileBase}.docx`);
}

function downloadPdfDocument(
  spec: ListSpec,
  rows: Array<[string, string, string, string, string, string]>,
  options?: ExportDocumentOptions
): void {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'letter',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  // TOP-LEFT INSTITUTIONAL HEADER BLOCK (CENTERED WITHIN ITS OWN BLOCK WIDTH)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);

  const firstLineWidth = doc.getTextWidth(INSTITUTIONAL_LINES[0]);
  const blockCenterX = PDF_MARGIN_LR_MM + firstLineWidth / 2;
  let cursorY = PDF_MARGIN_TOP_MM + 4;

  INSTITUTIONAL_LINES.forEach((line, idx) => {
    doc.text(line, blockCenterX, cursorY, { align: 'center' });
    if (idx === INSTITUTIONAL_LINES.length - 1) {
      const boliviaWidth = doc.getTextWidth(line);
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.32);
      doc.line(
        blockCenterX - boliviaWidth / 2,
        cursorY + 0.9,
        blockCenterX + boliviaWidth / 2,
        cursorY + 0.9
      );
    }
    cursorY += 4.3;
  });

  // CENTERED DOCUMENT TITLE
  cursorY += 5.2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text(spec.title, pageWidth / 2, cursorY, { align: 'center' });

  const tableStartY = cursorY + 4.8;

  const columnStyles: Record<
    number,
    { cellWidth: number; halign: 'center' | 'left'; valign: 'middle' }
  > = {};
  spec.columns.forEach((col, index) => {
    columnStyles[index] = {
      cellWidth: col.widthMm,
      halign: col.align,
      valign: 'middle',
    };
  });

  const headRows: RowInput[] = [
    spec.columns.map((col) => ({
      content: col.header,
      styles: { halign: 'center' as const, valign: 'middle' as const },
    })),
  ];

  const bodyRows: RowInput[] = rows.map((row) =>
    row.map((val, colIdx) => ({
      content: val,
      styles: {
        halign: spec.columns[colIdx].align,
        valign: 'middle' as const,
      },
    }))
  );

  autoTable(doc, {
    startY: tableStartY,
    margin: {
      top: PDF_MARGIN_TOP_MM,
      bottom: PDF_MARGIN_BOTTOM_MM,
      left: PDF_MARGIN_LR_MM,
      right: PDF_MARGIN_LR_MM,
    },
    head: headRows,
    body: bodyRows,
    showHead: 'everyPage',
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 8.5,
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.24,
      cellPadding: { top: 2, right: 1.8, bottom: 2, left: 1.8 },
      minCellHeight: 8.1,
      overflow: 'linebreak',
      valign: 'middle',
    },
    headStyles: {
      fillColor: [217, 217, 217],
      textColor: [0, 0, 0],
      fontStyle: 'bold',
      fontSize: 8.8,
      halign: 'center',
      valign: 'middle',
      lineColor: [0, 0, 0],
      lineWidth: 0.24,
      minCellHeight: 8.6,
    },
    columnStyles,
  });

  const tableState = (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable;
  let finalY = tableState?.finalY ?? tableStartY + 12;

  // KEEP DATE + SIGNATURE BLOCK TOGETHER ON THE SAME PAGE
  const footerHeightNeededMm = 42;
  if (finalY + footerHeightNeededMm > pageHeight - PDF_MARGIN_BOTTOM_MM) {
    doc.addPage();
    finalY = PDF_MARGIN_TOP_MM + 4;
  }

  const dateY = finalY + 11;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);
  doc.setTextColor(0, 0, 0);
  doc.text(formatDocumentDate(options), pageWidth - PDF_MARGIN_LR_MM, dateY, {
    align: 'right',
  });

  const signNameY = dateY + 20;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);
  doc.text(resolveSignerName(options), pageWidth / 2, signNameY, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(resolveSignerTitle(options), pageWidth / 2, signNameY + 4.6, { align: 'center' });

  doc.save(`${spec.fileBase}.pdf`);
}

export async function exportNominalList(
  listType: ExportListType,
  format: ExportFormat,
  guests: ExportGuestInput[],
  options?: ExportDocumentOptions
): Promise<void> {
  const spec = getListSpec(listType);
  const rows = buildRowsForExport(spec, guests);

  if (format === 'word') {
    await downloadWordDocument(spec, rows, options);
    return;
  }

  downloadPdfDocument(spec, rows, options);
}

declare global {
  interface Window {
    ecemeExportList?: (
      listType: ExportListType,
      format: ExportFormat,
      guests: ExportGuestInput[],
      options?: ExportDocumentOptions
    ) => Promise<void>;
  }
}

if (typeof window !== 'undefined') {
  window.ecemeExportList = exportNominalList;
}
