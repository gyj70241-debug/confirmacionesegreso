import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  ImageRun,
  Packer,
  PageNumber,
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

export type ExportListType = 'attending' | 'spouses' | 'absent' | 'salon';
export type ExportFormat = 'word' | 'pdf';

export interface ExportGuestInput {
  id: number;
  categoryId?: number;
  name: string;
  cargo?: string;
  phone?: string;
  status?: string;
  companion?: string;
  tableId?: string;
  tableLabel?: string;
  spouseTableId?: string;
  spouseTableLabel?: string;
}

export interface ExportCroquisImage {
  dataUrl: string;
  width: number;
  height: number;
}

export interface ExportSalonTableSummaryItem {
  label: string;
  desc: string;
  seatsUsed: number;
  capacity: number;
}

export interface ExportSalonTotals {
  seatsUsed: number;
  totalSeats: number;
  activeTables: number;
  totalTables: number;
}

export interface ExportDocumentOptions {
  city?: string;
  customDate?: string;
  signerName?: string;
  signerTitle?: string;
  croquisImage?: ExportCroquisImage | null;
  salonTablesSummary?: ExportSalonTableSummaryItem[];
  salonTotals?: ExportSalonTotals;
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
  titleLines?: readonly [string, string];
  fileBase: string;
  officialSalonFormat?: boolean;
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

function formatSalonTableCell(guest: ExportGuestInput): string {
  const mainLabel = (guest.tableLabel || '').trim().toUpperCase();
  const spouseLabel = (guest.spouseTableLabel || '').trim().toUpperCase();
  if (!mainLabel) {
    return 'SIN MESA';
  }
  if (guest.status === 'PAREJA' && spouseLabel && spouseLabel !== mainLabel) {
    return `${mainLabel}\nESP: ${spouseLabel}`;
  }
  return mainLabel;
}

// EXACT MEASUREMENTS EXTRACTED FROM RELACION_NOMINAL_SALON_DORADO_ECEME_2026 PDF
// Letter (612 x 792 pt): Left margin 30.0mm (1703 dxa), Right margin 20.6mm (1170 dxa)
// Content width = 165.3mm = 9367 dxa
const SALON_MARGIN_LEFT_DXA = 1703; // 30.03mm (3.0cm)
const SALON_MARGIN_RIGHT_DXA = 1170; // 20.64mm (~2.06cm)
const SALON_MARGIN_TOP_DXA = 1417; // 25.0mm (leaves clear room for PÚBLICO header at 18.2mm)
const SALON_MARGIN_BOTTOM_DXA = 1417; // 25.0mm (leaves clear room for PÚBLICO + N - M footer)
const SALON_HEADER_DIST_DXA = 850; // 15.0mm from top edge
const SALON_FOOTER_DIST_DXA = 709; // 12.5mm from bottom edge
const SALON_CONTENT_WIDTH_DXA =
  PAGE_WIDTH_DXA - SALON_MARGIN_LEFT_DXA - SALON_MARGIN_RIGHT_DXA; // 9367 dxa

const SALON_PDF_MARGIN_LEFT_MM = 30.0;
const SALON_PDF_MARGIN_RIGHT_MM = 20.6;
const SALON_PDF_MARGIN_TOP_MM = 24.5;
const SALON_PDF_MARGIN_BOTTOM_MM = 25.0;
const SALON_PDF_CONTENT_WIDTH_MM =
  215.9 - SALON_PDF_MARGIN_LEFT_MM - SALON_PDF_MARGIN_RIGHT_MM; // 165.3mm

const SALON_COLUMNS: [
  TableColumnSpec,
  TableColumnSpec,
  TableColumnSpec,
  TableColumnSpec,
  TableColumnSpec,
  TableColumnSpec,
] = [
  { header: 'Nº', widthPct: 6.26, widthDxa: 586, widthMm: 10.34, align: 'center' },
  { header: 'GRADO', widthPct: 15.59, widthDxa: 1460, widthMm: 25.75, align: 'left' },
  {
    header: 'NOMBRES Y APELLIDOS',
    widthPct: 32.25,
    widthDxa: 3021,
    widthMm: 53.28,
    align: 'left',
  },
  { header: 'ASISTE', widthPct: 12.5, widthDxa: 1171, widthMm: 20.65, align: 'center' },
  { header: 'ESPOSA', widthPct: 19.77, widthDxa: 1852, widthMm: 32.67, align: 'left' },
  {
    header: 'NÚMERO\nDE MESA',
    widthPct: 13.63,
    widthDxa: 1277,
    widthMm: 22.61,
    align: 'center',
  },
];

function getListSpec(listType: ExportListType): ListSpec {
  if (listType === 'salon') {
    return {
      title:
        'RELACIÓN NOMINAL DE INVITADOS QUE ASISTEN AL ACTO DE EGRESO DE LA PROMOCIÓN LXXIX DE LA ECEME 2026.',
      titleLines: [
        'RELACIÓN NOMINAL DE INVITADOS QUE ASISTEN AL ACTO',
        'DE EGRESO DE LA PROMOCIÓN LXXIX DE LA ECEME 2026.',
      ],
      fileBase: 'RELACION_NOMINAL_SALON_DORADO_ECEME_2026',
      officialSalonFormat: true,
      columns: SALON_COLUMNS,
      buildRow: (guest, index) => {
        const { grade, fullName } = splitRankAndName(guest.name);
        const isCouple = guest.status === 'PAREJA';
        const spouseName = (guest.companion || '').trim().toUpperCase();
        return [
          `${index + 1}.`,
          grade,
          fullName,
          'SÍ',
          isCouple ? spouseName || 'SÍ' : '—',
          formatSalonTableCell(guest),
        ];
      },
    };
  }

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

function buildMultilineCellParagraphs(
  text: string,
  alignment: (typeof AlignmentType)[keyof typeof AlignmentType],
  sizeHalfPt: number,
  bold: boolean
): Paragraph[] {
  const lines = String(text || '').split('\n');
  return lines.map(
    (line) =>
      new Paragraph({
        alignment,
        spacing: { before: 0, after: 0, line: 230 },
        children: [
          new TextRun({
            text: line,
            font: 'Arial',
            size: sizeHalfPt,
            bold,
            color: '000000',
          }),
        ],
      })
  );
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array | null {
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return null;
    const base64 = dataUrl.slice(commaIdx + 1).trim();
    if (!base64) return null;
    if (typeof atob === 'function') {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(base64, 'base64'));
    }
    return null;
  } catch {
    return null;
  }
}

function buildSalonSummaryWordTable(summaryTables: ExportSalonTableSummaryItem[]): Table {
  const pairsPerRow = 4;
  const rowCount = Math.ceil(summaryTables.length / pairsPerRow);
  const labelW = 1580;
  const countW = 761;
  // 4 * (1580 + 761) = 9364; give last count col +3 to sum to exact 9367 dxa
  const colWidths = [labelW, countW, labelW, countW, labelW, countW, labelW, countW + 3];
  const headers = ['MESA', 'SILLAS', 'MESA', 'SILLAS', 'MESA', 'SILLAS', 'MESA', 'SILLAS'];

  const headerRow = new TableRow({
    tableHeader: true,
    cantSplit: true,
    height: { value: 360, rule: 'atLeast' },
    children: headers.map(
      (label, idx) =>
        new TableCell({
          width: { size: colWidths[idx], type: WidthType.DXA },
          verticalAlign: VerticalAlign.CENTER,
          shading: { fill: 'D9D9D9', type: ShadingType.CLEAR, color: 'auto' },
          margins: { top: 45, bottom: 45, left: 50, right: 50 },
          borders: {
            top: BLACK_CELL_BORDER,
            bottom: BLACK_CELL_BORDER,
            left: BLACK_CELL_BORDER,
            right: BLACK_CELL_BORDER,
          },
          children: buildMultilineCellParagraphs(label, AlignmentType.CENTER, 17, true),
        })
    ),
  });

  const bodyRows: TableRow[] = [];
  for (let r = 0; r < rowCount; r += 1) {
    const cells: TableCell[] = [];
    for (let c = 0; c < pairsPerRow; c += 1) {
      const item = summaryTables[r + c * rowCount];
      const nameText = item ? item.label : '';
      const countText = item ? `${item.seatsUsed}/${item.capacity}` : '';
      cells.push(
        new TableCell({
          width: { size: colWidths[c * 2], type: WidthType.DXA },
          verticalAlign: VerticalAlign.CENTER,
          margins: { top: 40, bottom: 40, left: 55, right: 50 },
          borders: {
            top: BLACK_CELL_BORDER,
            bottom: BLACK_CELL_BORDER,
            left: BLACK_CELL_BORDER,
            right: BLACK_CELL_BORDER,
          },
          children: buildMultilineCellParagraphs(nameText, AlignmentType.LEFT, 16, false),
        }),
        new TableCell({
          width: { size: colWidths[c * 2 + 1], type: WidthType.DXA },
          verticalAlign: VerticalAlign.CENTER,
          margins: { top: 40, bottom: 40, left: 45, right: 45 },
          borders: {
            top: BLACK_CELL_BORDER,
            bottom: BLACK_CELL_BORDER,
            left: BLACK_CELL_BORDER,
            right: BLACK_CELL_BORDER,
          },
          children: buildMultilineCellParagraphs(countText, AlignmentType.CENTER, 16, false),
        })
      );
    }
    bodyRows.push(
      new TableRow({
        cantSplit: true,
        height: { value: 330, rule: 'atLeast' },
        children: cells,
      })
    );
  }

  return new Table({
    width: { size: SALON_CONTENT_WIDTH_DXA, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: colWidths,
    borders: {
      top: BLACK_CELL_BORDER,
      bottom: BLACK_CELL_BORDER,
      left: BLACK_CELL_BORDER,
      right: BLACK_CELL_BORDER,
      insideHorizontal: BLACK_CELL_BORDER,
      insideVertical: BLACK_CELL_BORDER,
    },
    rows: [headerRow, ...bodyRows],
  });
}

async function downloadSalonWordDocument(
  spec: ListSpec,
  rows: Array<[string, string, string, string, string, string]>,
  options?: ExportDocumentOptions
): Promise<void> {
  // Exact institutional top-left block width from PDF: 297.05pt = 5941 dxa
  const headerBlockWidthDxa = 5941;

  const runningHeader = new Header({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 0, after: 0 },
        children: [
          new TextRun({
            text: 'PÚBLICO',
            font: 'Arial',
            size: 20, // 10pt Bold
            bold: true,
            color: '000000',
          }),
        ],
      }),
    ],
  });

  const runningFooter = new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 0, after: 20, line: 230 },
        children: [
          new TextRun({
            text: 'PÚBLICO',
            font: 'Arial',
            size: 20, // 10pt Bold
            bold: true,
            color: '000000',
          }),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 0, after: 0, line: 230 },
        children: [
          new TextRun({
            children: [PageNumber.CURRENT],
            font: 'Arial',
            size: 20, // 10pt Bold
            bold: true,
            color: '000000',
          }),
          new TextRun({
            text: ' - ',
            font: 'Arial',
            size: 20,
            bold: true,
            color: '000000',
          }),
          new TextRun({
            children: [PageNumber.TOTAL_PAGES],
            font: 'Arial',
            size: 20,
            bold: true,
            color: '000000',
          }),
        ],
      }),
    ],
  });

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
                  after: isBolivia ? 0 : 15,
                  line: 250, // 12.5pt exact leading from PDF
                },
                children: [
                  new TextRun({
                    text: line,
                    font: 'Arial',
                    size: 20, // 10pt Bold exact from PDF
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

  const titleLines = spec.titleLines || [spec.title];
  const titleParagraphs = titleLines.map(
    (line, idx) =>
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: {
          before: idx === 0 ? 220 : 0,
          after: idx === titleLines.length - 1 ? 200 : 20,
          line: 368, // ~18.4pt leading at 16pt bold
        },
        keepNext: true,
        children: [
          new TextRun({
            text: line,
            font: 'Arial',
            size: 32, // 16pt Bold exact from PDF
            bold: true,
            color: '000000',
          }),
        ],
      })
  );

  const tableHeaderRow = new TableRow({
    tableHeader: true,
    cantSplit: true,
    height: { value: 612, rule: 'atLeast' }, // 30.6pt exact from PDF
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
          margins: { top: 70, bottom: 70, left: 60, right: 60 },
          borders: {
            top: BLACK_CELL_BORDER,
            bottom: BLACK_CELL_BORDER,
            left: BLACK_CELL_BORDER,
            right: BLACK_CELL_BORDER,
          },
          children: buildMultilineCellParagraphs(col.header, AlignmentType.CENTER, 20, true),
        })
    ),
  });

  const tableBodyRows = rows.map(
    (cells) =>
      new TableRow({
        cantSplit: true,
        height: { value: 545, rule: 'atLeast' }, // 27.25pt exact from PDF
        children: cells.map((cellText, colIndex) => {
          const col = spec.columns[colIndex];
          return new TableCell({
            width: { size: col.widthDxa, type: WidthType.DXA },
            verticalAlign: VerticalAlign.CENTER,
            margins: { top: 55, bottom: 55, left: 65, right: 65 },
            borders: {
              top: BLACK_CELL_BORDER,
              bottom: BLACK_CELL_BORDER,
              left: BLACK_CELL_BORDER,
              right: BLACK_CELL_BORDER,
            },
            children: buildMultilineCellParagraphs(
              cellText,
              col.align === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT,
              20, // 10pt Regular exact from PDF (/F4 10 Tf)
              false
            ),
          });
        }),
      })
  );

  const mainTable = new Table({
    width: { size: SALON_CONTENT_WIDTH_DXA, type: WidthType.DXA },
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
    spacing: { before: 400, after: 720 },
    keepNext: true,
    children: [
      new TextRun({
        text: formatDocumentDate(options),
        font: 'Arial',
        size: 21, // 10.5pt Regular exact from PDF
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
        size: 21, // 10.5pt Regular exact from PDF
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
        size: 21, // 10.5pt Bold exact from PDF
        bold: true,
        color: '000000',
      }),
    ],
  });

  const croquisChildren: Array<Paragraph | Table> = [];
  const croquisImg = options?.croquisImage;
  const croquisBytes = croquisImg?.dataUrl ? dataUrlToUint8Array(croquisImg.dataUrl) : null;
  const summaryTables = Array.isArray(options?.salonTablesSummary)
    ? options.salonTablesSummary
    : [];

  if (croquisBytes || summaryTables.length > 0) {
    croquisChildren.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        pageBreakBefore: true,
        spacing: { before: 0, after: 80, line: 280 },
        keepNext: true,
        children: [
          new TextRun({
            text: 'CROQUIS DE DISTRIBUCIÓN DE MESAS — SALÓN DORADO',
            font: 'Arial',
            size: 26, // 13pt Bold
            bold: true,
            color: '000000',
          }),
        ],
      })
    );

    if (options?.salonTotals) {
      const t = options.salonTotals;
      croquisChildren.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 0, after: 140, line: 240 },
          keepNext: true,
          children: [
            new TextRun({
              text: `OCUPACIÓN TOTAL: ${t.seatsUsed} / ${t.totalSeats} SILLAS   ·   MESAS ACTIVAS: ${t.activeTables} / ${t.totalTables}`,
              font: 'Arial',
              size: 19, // 9.5pt
              bold: true,
              color: '000000',
            }),
          ],
        })
      );
    }

    if (croquisBytes && croquisImg && croquisImg.width > 0 && croquisImg.height > 0) {
      // Exact printable width 165.3mm = 624px at 96dpi
      const targetWidthPx = 624;
      const targetHeightPx = Math.max(
        160,
        Math.round((targetWidthPx * croquisImg.height) / croquisImg.width)
      );
      croquisChildren.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 40, after: 160 },
          children: [
            new ImageRun({
              type: 'png',
              data: croquisBytes,
              transformation: {
                width: targetWidthPx,
                height: targetHeightPx,
              },
            }),
          ],
        })
      );
    }

    if (summaryTables.length > 0) {
      croquisChildren.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 60, after: 90 },
          keepNext: true,
          children: [
            new TextRun({
              text: 'DETALLE DE MESAS Y OCUPACIÓN DEL SALÓN DORADO',
              font: 'Arial',
              size: 20, // 10pt Bold
              bold: true,
              color: '000000',
            }),
          ],
        })
      );
      croquisChildren.push(buildSalonSummaryWordTable(summaryTables));
    }
  }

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
              top: SALON_MARGIN_TOP_DXA,
              bottom: SALON_MARGIN_BOTTOM_DXA,
              left: SALON_MARGIN_LEFT_DXA,
              right: SALON_MARGIN_RIGHT_DXA,
              header: SALON_HEADER_DIST_DXA,
              footer: SALON_FOOTER_DIST_DXA,
            },
          },
        },
        headers: {
          default: runningHeader,
        },
        footers: {
          default: runningFooter,
        },
        children: [
          headerBlockTable,
          ...titleParagraphs,
          mainTable,
          dateParagraph,
          commanderNameParagraph,
          commanderTitleParagraph,
          ...croquisChildren,
        ],
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  triggerBlobDownload(blob, `${spec.fileBase}.docx`);
}

function downloadSalonPdfDocument(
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
  const contentCenterX = SALON_PDF_MARGIN_LEFT_MM + SALON_PDF_CONTENT_WIDTH_MM / 2;

  // PAGE 1 TOP-LEFT INSTITUTIONAL HEADER BLOCK (EXACT 104.8MM WIDTH, 10PT BOLD)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(0, 0, 0);

  const blockWidthMm = 104.8;
  const blockCenterX = SALON_PDF_MARGIN_LEFT_MM + blockWidthMm / 2;
  let cursorY = 23.3; // Directly below PÚBLICO (18.2mm), matching PDF 726.1pt

  INSTITUTIONAL_LINES.forEach((line, idx) => {
    doc.text(line, blockCenterX, cursorY, { align: 'center' });
    if (idx === INSTITUTIONAL_LINES.length - 1) {
      const boliviaWidth = doc.getTextWidth(line);
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.35);
      doc.line(
        blockCenterX - boliviaWidth / 2,
        cursorY + 0.85,
        blockCenterX + boliviaWidth / 2,
        cursorY + 0.85
      );
    }
    cursorY += 4.4; // 12.5pt exact leading from PDF
  });

  // PAGE 1 CENTERED 16PT BOLD TWO-LINE TITLE
  cursorY += 6.2;
  const titleLines = spec.titleLines || [spec.title];
  doc.setFont('helvetica', 'bold');
  let titleFontSize = 16;
  doc.setFontSize(titleFontSize);
  const maxTitleWidth = Math.max(...titleLines.map((line) => doc.getTextWidth(line)));
  if (maxTitleWidth > SALON_PDF_CONTENT_WIDTH_MM) {
    titleFontSize = Number(
      ((16 * SALON_PDF_CONTENT_WIDTH_MM) / maxTitleWidth - 0.1).toFixed(2)
    );
    doc.setFontSize(titleFontSize);
  }

  titleLines.forEach((line, idx) => {
    doc.text(line, contentCenterX, cursorY, { align: 'center' });
    if (idx < titleLines.length - 1) {
      cursorY += 6.5; // 18.4pt leading
    }
  });

  const tableStartY = cursorY + 5.5;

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
      top: SALON_PDF_MARGIN_TOP_MM,
      bottom: SALON_PDF_MARGIN_BOTTOM_MM,
      left: SALON_PDF_MARGIN_LEFT_MM,
      right: SALON_PDF_MARGIN_RIGHT_MM,
    },
    head: headRows,
    body: bodyRows,
    showHead: 'everyPage',
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 9.5,
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.25, // ~0.7pt solid black exact from PDF
      cellPadding: { top: 1.8, right: 1.4, bottom: 1.8, left: 1.4 },
      minCellHeight: 9.6, // 27.25pt exact from PDF
      overflow: 'linebreak',
      valign: 'middle',
    },
    headStyles: {
      fillColor: [217, 217, 217], // #D9D9D9 exact from PDF
      textColor: [0, 0, 0],
      fontStyle: 'bold',
      fontSize: 10, // 10pt Bold exact from PDF
      halign: 'center',
      valign: 'middle',
      lineColor: [0, 0, 0],
      lineWidth: 0.25,
      minCellHeight: 10.8, // 30.6pt exact from PDF
    },
    columnStyles,
  });

  const tableState = (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable;
  let finalY = tableState?.finalY ?? tableStartY + 12;

  // KEEP DATE + SIGNATURE BLOCK TOGETHER ON THE SAME PAGE ABOVE FOOTER
  const signatureBlockNeededMm = 39;
  if (finalY + signatureBlockNeededMm > pageHeight - SALON_PDF_MARGIN_BOTTOM_MM) {
    doc.addPage();
    finalY = SALON_PDF_MARGIN_TOP_MM + 4;
  }

  const dateY = finalY + 10.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);
  doc.setTextColor(0, 0, 0);
  doc.text(formatDocumentDate(options), pageWidth - SALON_PDF_MARGIN_RIGHT_MM, dateY, {
    align: 'right',
  });

  const signNameY = dateY + 17;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);
  doc.text(resolveSignerName(options), contentCenterX, signNameY, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(resolveSignerTitle(options), contentCenterX, signNameY + 5.0, { align: 'center' });

  // DEDICATED CROQUIS PAGE WITH TABLE NUMBERS, OCCUPANCY & SUMMARY DETAIL
  const croquisImg = options?.croquisImage;
  const summaryTables = Array.isArray(options?.salonTablesSummary)
    ? options.salonTablesSummary
    : [];

  if (
    (croquisImg && croquisImg.dataUrl && croquisImg.width > 0 && croquisImg.height > 0) ||
    summaryTables.length > 0
  ) {
    doc.addPage();
    let annexY = SALON_PDF_MARGIN_TOP_MM + 4;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(0, 0, 0);
    doc.text('CROQUIS DE DISTRIBUCIÓN DE MESAS — SALÓN DORADO', contentCenterX, annexY, {
      align: 'center',
    });
    annexY += 5.5;

    if (options?.salonTotals) {
      const t = options.salonTotals;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text(
        `OCUPACIÓN TOTAL: ${t.seatsUsed} / ${t.totalSeats} SILLAS   ·   MESAS ACTIVAS: ${t.activeTables} / ${t.totalTables}`,
        contentCenterX,
        annexY,
        { align: 'center' }
      );
      annexY += 4.5;
    }

    if (croquisImg && croquisImg.dataUrl && croquisImg.width > 0 && croquisImg.height > 0) {
      const maxImgW = SALON_PDF_CONTENT_WIDTH_MM;
      const maxImgH = 136;
      let imgW = maxImgW;
      let imgH = Number(((imgW * croquisImg.height) / croquisImg.width).toFixed(2));
      if (imgH > maxImgH) {
        imgH = maxImgH;
        imgW = Number(((imgH * croquisImg.width) / croquisImg.height).toFixed(2));
      }
      const imgX = SALON_PDF_MARGIN_LEFT_MM + (SALON_PDF_CONTENT_WIDTH_MM - imgW) / 2;
      doc.addImage(croquisImg.dataUrl, 'PNG', imgX, annexY, imgW, imgH, undefined, 'FAST');
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.3);
      doc.rect(imgX, annexY, imgW, imgH);
      annexY += imgH + 6.5;
    }

    if (summaryTables.length > 0) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(0, 0, 0);
      doc.text('DETALLE DE MESAS Y OCUPACIÓN DEL SALÓN DORADO', contentCenterX, annexY, {
        align: 'center',
      });
      annexY += 3.2;

      const pairsPerRow = 4;
      const rowCount = Math.ceil(summaryTables.length / pairsPerRow);
      const summaryBody: RowInput[] = [];
      for (let r = 0; r < rowCount; r += 1) {
        const rowCells: string[] = [];
        for (let c = 0; c < pairsPerRow; c += 1) {
          const item = summaryTables[r + c * rowCount];
          if (item) {
            rowCells.push(item.label, `${item.seatsUsed}/${item.capacity}`);
          } else {
            rowCells.push('', '');
          }
        }
        summaryBody.push(rowCells);
      }

      const pairWidthMm = SALON_PDF_CONTENT_WIDTH_MM / pairsPerRow;
      const labelColW = Number((pairWidthMm * 0.68).toFixed(2));
      const countColW = Number((pairWidthMm - labelColW).toFixed(2));
      const summaryColStyles: Record<
        number,
        { cellWidth: number; halign: 'left' | 'center'; valign: 'middle' }
      > = {};
      for (let c = 0; c < pairsPerRow; c += 1) {
        summaryColStyles[c * 2] = { cellWidth: labelColW, halign: 'left', valign: 'middle' };
        summaryColStyles[c * 2 + 1] = {
          cellWidth: countColW,
          halign: 'center',
          valign: 'middle',
        };
      }

      autoTable(doc, {
        startY: annexY,
        margin: {
          top: SALON_PDF_MARGIN_TOP_MM,
          bottom: SALON_PDF_MARGIN_BOTTOM_MM,
          left: SALON_PDF_MARGIN_LEFT_MM,
          right: SALON_PDF_MARGIN_RIGHT_MM,
        },
        head: [['MESA', 'SILLAS', 'MESA', 'SILLAS', 'MESA', 'SILLAS', 'MESA', 'SILLAS']],
        body: summaryBody,
        theme: 'grid',
        styles: {
          font: 'helvetica',
          fontSize: 8.2,
          textColor: [0, 0, 0],
          lineColor: [0, 0, 0],
          lineWidth: 0.22,
          cellPadding: { top: 1.2, right: 1.4, bottom: 1.2, left: 1.4 },
          minCellHeight: 6.2,
          valign: 'middle',
        },
        headStyles: {
          fillColor: [217, 217, 217],
          textColor: [0, 0, 0],
          fontStyle: 'bold',
          fontSize: 8.3,
          halign: 'center',
          valign: 'middle',
          lineColor: [0, 0, 0],
          lineWidth: 0.22,
          minCellHeight: 6.6,
        },
        columnStyles: summaryColStyles,
      });
    }
  }

  // STAMP OFFICIAL RUNNING HEADER ("PÚBLICO") AND FOOTER ("PÚBLICO" + "N - TOTAL") ON EVERY PAGE
  const totalPages = doc.getNumberOfPages();
  for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
    doc.setPage(pageNum);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(0, 0, 0);

    // Top Header: PÚBLICO (exact 18.2mm from top)
    doc.text('PÚBLICO', contentCenterX, 18.2, { align: 'center' });

    // Bottom Footer: PÚBLICO (19.8mm from bottom) + "pageNum - totalPages" (15.8mm from bottom)
    doc.text('PÚBLICO', contentCenterX, pageHeight - 19.8, { align: 'center' });
    doc.text(`${pageNum} - ${totalPages}`, contentCenterX, pageHeight - 15.8, {
      align: 'center',
    });
  }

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

  if (spec.officialSalonFormat) {
    if (format === 'word') {
      await downloadSalonWordDocument(spec, rows, options);
      return;
    }
    downloadSalonPdfDocument(spec, rows, options);
    return;
  }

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
