/* eslint-disable @typescript-eslint/ban-ts-comment -- tipos de jspdf incompletos, igual que pdfReportBuilder */
// @ts-nocheck
import type ExcelJS from 'exceljs';
import { PdfReportDocument } from '@/lib/utils/pdfReportBuilder';
import { applyLandscapeFit, createWorkbook, freezePane, saveWorkbook } from '@/lib/utils/excelExport';
import { monthLabel } from '@/lib/utils/personalWorkedTime';
import { type EventBlock, type EventCellTone, type EventRow } from '@/lib/utils/personalEventsGrid';

export const EVENTS_REPORT_TITLE = 'Reporte de Eventos de Asistencia';
export const EVENTS_LEGEND =
  'En cada día: llegada, salida y taller (una hora debajo de otra). I = inasistencia · IJ = inasistencia justificada · - = no le toca · * = salida anticipada sin autorización · naranja = tardanza · Min. Tard. = minutos de tardanza del mes · Inasistencias = días con inasistencia sin justificar';

export interface EventsReportInfo {
  period: string;
  today: string;
  filters: string;
}

const SUMMARY_HEADERS = ['Días\nAsist.', 'Días\nTard.', 'Min.\nTard.', 'Inasis-\ntencias'];
const summaryValues = (r: EventRow) => [r.totals.daysPresent, r.totals.daysLate, r.totals.lateMin, r.totals.absences];

/** Columna (0-based) donde empieza "Cargo" en la franja del empleado. */
const cargoCol = (days: number) => Math.ceil(days * 0.7);

type Rgb = [number, number, number];
const C = {
  text: [17, 24, 39] as Rgb,
  muted: [100, 116, 139] as Rgb,
  grid: [191, 191, 191] as Rgb,
  strong: [30, 30, 30] as Rgb,
  head: [217, 217, 217] as Rgb,
  headWeekend: [196, 196, 196] as Rgb,
  band: [224, 224, 224] as Rgb,
  navy: [32, 56, 100] as Rgb,
  summaryBg: [233, 238, 246] as Rgb,
  summaryText: [37, 70, 140] as Rgb,
  weekend: [242, 242, 242] as Rgb,
  white: [255, 255, 255] as Rgb,
};

const TONE: Record<EventCellTone, { fill?: Rgb; text?: Rgb }> = {
  normal: {},
  empty: {},
  late: { text: [194, 94, 0] },
  absent: { fill: [254, 226, 226], text: [185, 28, 28] },
  justified: { fill: [219, 234, 254], text: [37, 99, 168] },
  off: {},
};

/** PDF A4 horizontal con el formato de la plantilla del colegio. */
export async function exportPersonalEventsPdf(blocks: EventBlock[], info: EventsReportInfo, filename: string) {
  const doc = new PdfReportDocument('landscape', EVENTS_REPORT_TITLE, info.period, 8);
  const { pdf, margin, pageWidth, pageHeight } = doc;
  const width = pageWidth - margin * 2;
  const sumW = 11;
  const bottom = pageHeight - 14;
  const headH = 7;
  const bandH = 4.3;
  const lineH = 2.3;
  let y = margin;

  const textAt = (
    s: string,
    x: number,
    ty: number,
    opts: { size: number; bold?: boolean; color?: Rgb; align?: 'center' | 'right' },
  ) => {
    pdf.setFont('helvetica', opts.bold ? 'bold' : 'normal');
    pdf.setFontSize(opts.size);
    pdf.setTextColor(...(opts.color ?? C.text));
    pdf.text(s, x, ty, opts.align ? { align: opts.align } : undefined);
  };
  const box = (x: number, by: number, w: number, h: number, fill?: Rgb | null) => {
    if (fill) {
      pdf.setFillColor(...fill);
      pdf.rect(x, by, w, h, 'F');
    }
    pdf.setDrawColor(...C.grid);
    pdf.setLineWidth(0.1);
    pdf.rect(x, by, w, h);
  };
  const strongLine = (ly: number) => {
    pdf.setDrawColor(...C.strong);
    pdf.setLineWidth(0.35);
    pdf.line(margin, ly, margin + width, ly);
  };
  /** Etiqueta en negrita + valor normal. */
  const labelValue = (label: string, value: string, x: number, ty: number, size: number) => {
    textAt(label, x, ty, { size, bold: true });
    const lw = pdf.getTextWidth(label);
    textAt(value, x + lw + 1, ty, { size });
  };

  // Título y datos del periodo.
  textAt(EVENTS_REPORT_TITLE, pageWidth / 2, y + 4, { size: 14, bold: true, align: 'center' });
  y += 9;
  labelValue('Periodo:', info.period, margin + 2, y, 8);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8);
  const todayW = pdf.getTextWidth('Fecha actual:') + 2;
  pdf.setFont('helvetica', 'normal');
  labelValue('Fecha actual:', info.today, margin + width - todayW - pdf.getTextWidth(info.today) - 2, y, 8);
  if (info.filters) textAt(info.filters, pageWidth / 2, y, { size: 7, color: C.muted, align: 'center' });
  y += 2.5;

  for (const [bi, block] of blocks.entries()) {
    const n = block.days.length;
    const dayW = (width - sumW * 4) / Math.max(n, 1);
    const sumX = margin + dayW * n;
    // "Horario" va pegado al nombre: justo después del nombre más largo del bloque (alineado).
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(6.8);
    const nameLabelW = pdf.getTextWidth('Nombre:') + 1;
    pdf.setFont('helvetica', 'normal');
    const longestName = Math.max(0, ...block.rows.map((r) => pdf.getTextWidth(r.personal.fullName)));
    const horarioX = margin + 1 + nameLabelW + longestName + 4;
    pdf.setFont('helvetica', 'bold');
    const horarioLabelW = pdf.getTextWidth('Horario:') + 1;
    pdf.setFont('helvetica', 'normal');
    const longestSchedule = Math.max(0, ...block.rows.map((r) => pdf.getTextWidth(r.schedule)));
    const cargoX = Math.max(margin + dayW * cargoCol(n) + 1, horarioX + horarioLabelW + longestSchedule + 6);

    const drawHeader = () => {
      if (blocks.length > 1) {
        textAt(monthLabel(block.month), margin, y + 3.2, { size: 8.5, bold: true, color: C.navy });
        y += 4.5;
      }
      block.days.forEach((d, i) => {
        const x = margin + dayW * i;
        box(x, y, dayW, headH, d.weekend ? C.headWeekend : C.head);
        textAt(d.day, x + dayW / 2, y + 3.2, { size: 7.5, bold: true, align: 'center' });
        textAt(d.weekday, x + dayW / 2, y + 6, { size: 5.5, color: C.muted, align: 'center' });
      });
      SUMMARY_HEADERS.forEach((h, i) => {
        const x = sumX + sumW * i;
        box(x, y, sumW, headH, C.navy);
        const [a, b] = h.split('\n');
        textAt(a, x + sumW / 2, y + 3, { size: 6, bold: true, color: C.white, align: 'center' });
        textAt(b, x + sumW / 2, y + 5.6, { size: 6, bold: true, color: C.white, align: 'center' });
      });
      y += headH;
    };

    if (bi > 0) y += 3;
    if (y + headH + 20 > bottom) {
      pdf.addPage();
      y = margin;
    }
    drawHeader();

    for (const row of block.rows) {
      const lines = Math.max(2, ...row.cells.map((c) => c.marks.length));
      const rowH = lines * lineH + 1.4;
      if (y + bandH + rowH > bottom) {
        strongLine(y);
        pdf.addPage();
        y = margin;
        drawHeader();
      }

      // Franja gris: Nombre / Horario / Cargo / RESUMEN MENSUAL.
      box(margin, y, dayW * n, bandH, C.band);
      box(sumX, y, sumW * 4, bandH, C.summaryBg);
      strongLine(y);
      const ty = y + 3.1;
      labelValue('Nombre:', row.personal.fullName, margin + 1, ty, 6.8);
      labelValue('Horario:', row.schedule, horarioX, ty, 6.8);
      labelValue('Cargo:', row.personal.position || '—', cargoX, ty, 6.8);
      textAt('RESUMEN MENSUAL', sumX + sumW * 2, ty, { size: 5.8, bold: true, color: C.summaryText, align: 'center' });
      y += bandH;

      // Horas de cada día.
      row.cells.forEach((cell, i) => {
        const x = margin + dayW * i;
        const tone = TONE[cell.tone];
        box(x, y, dayW, rowH, tone.fill ?? (block.days[i].weekend ? C.weekend : null));
        if (cell.marks.length > 0) {
          cell.marks.forEach((m, k) =>
            textAt(m, x + dayW / 2, y + 2.3 + k * lineH, { size: 5.7, color: tone.text, align: 'center' }),
          );
        } else if (cell.code) {
          textAt(cell.code, x + dayW / 2, y + rowH / 2 + 1, {
            size: 6.5,
            bold: true,
            color: tone.text ?? C.muted,
            align: 'center',
          });
        }
      });
      summaryValues(row).forEach((v, i) => {
        const x = sumX + sumW * i;
        box(x, y, sumW, rowH, C.summaryBg);
        textAt(String(v), x + sumW / 2, y + rowH / 2 + 1.1, { size: 7.5, bold: true, align: 'center' });
      });
      y += rowH;
    }
    strongLine(y);
  }

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(6.5);
  const legend = pdf.splitTextToSize(EVENTS_LEGEND, width);
  if (y + 3 + legend.length * 2.8 > bottom) {
    pdf.addPage();
    y = margin;
  }
  pdf.setTextColor(...C.muted);
  pdf.text(legend, margin, y + 4);

  await doc.finalize(filename);
}

const argb = ([r, g, b]: Rgb) => `FF${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
const solid = (c: Rgb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: argb(c) } }) as ExcelJS.Fill;
const thin = { style: 'thin', color: { argb: argb(C.grid) } };
const thick = { style: 'medium', color: { argb: argb(C.strong) } };
const allThin = () => ({ top: thin, left: thin, bottom: thin, right: thin });

/** Excel con el mismo formato que el PDF. */
export async function exportPersonalEventsExcel(blocks: EventBlock[], info: EventsReportInfo, filename: string) {
  const wb = createWorkbook(EVENTS_REPORT_TITLE);
  const sheet = wb.addWorksheet('Eventos', { views: [{ showGridLines: false }] });
  const maxDays = Math.max(8, ...blocks.map((b) => b.days.length));
  const lastCol = maxDays + 4;
  for (let c = 1; c <= maxDays; c++) sheet.getColumn(c).width = 6.3;
  for (let c = maxDays + 1; c <= lastCol; c++) sheet.getColumn(c).width = 7.5;

  const title = sheet.getRow(1);
  title.getCell(1).value = EVENTS_REPORT_TITLE;
  title.getCell(1).font = { bold: true, size: 14 };
  title.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
  title.height = 24;
  sheet.mergeCells(1, 1, 1, lastCol);

  const meta = sheet.getRow(2);
  const half = Math.floor(maxDays / 2);
  meta.getCell(1).value = `Periodo: ${info.period}`;
  meta.getCell(half + 1).value = info.filters || null;
  meta.getCell(maxDays - 3).value = `Fecha actual: ${info.today}`;
  meta.getCell(1).font = { bold: true, size: 9 };
  meta.getCell(half + 1).font = { size: 9, color: { argb: argb(C.muted) } };
  meta.getCell(maxDays - 3).font = { bold: true, size: 9 };
  sheet.mergeCells(2, 1, 2, half);
  sheet.mergeCells(2, half + 1, 2, maxDays - 4);
  sheet.mergeCells(2, maxDays - 3, 2, lastCol);

  let r = 3;
  let firstHead = 0;
  for (const block of blocks) {
    const n = block.days.length;
    if (blocks.length > 1) {
      r++;
      sheet.getRow(r).getCell(1).value = monthLabel(block.month);
      sheet.getRow(r).getCell(1).font = { bold: true, size: 11, color: { argb: argb(C.navy) } };
      r++;
    }
    // "Horario" justo después del nombre más largo (cada columna ≈ 7 caracteres en negrita 9).
    const longestName = Math.max(0, ...block.rows.map((x) => x.personal.fullName.length)) + 'Nombre:  '.length;
    const horarioColXlsx = Math.min(Math.ceil(longestName / 7) + 1, Math.max(2, n - 4));
    const head = sheet.getRow(r);
    if (!firstHead) firstHead = r;
    head.height = 26;
    block.days.forEach((d, i) => {
      const cell = head.getCell(i + 1);
      cell.value = `${d.day}\n${d.weekday}`;
      cell.fill = solid(d.weekend ? C.headWeekend : C.head);
      cell.font = { bold: true, size: 9 };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = allThin();
    });
    SUMMARY_HEADERS.forEach((h, i) => {
      const cell = head.getCell(maxDays + 1 + i);
      cell.value = h;
      cell.fill = solid(C.navy);
      cell.font = { bold: true, size: 8, color: { argb: 'FFFFFFFF' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = allThin();
    });
    r++;

    for (const row of block.rows) {
      // Franja del empleado.
      const band = sheet.getRow(r);
      band.height = 15;
      const hCol = horarioColXlsx;
      const cCol = Math.max(cargoCol(n) + 1, hCol + 3);
      band.getCell(1).value = `Nombre:  ${row.personal.fullName}`;
      band.getCell(hCol).value = `Horario:  ${row.schedule}`;
      band.getCell(cCol).value = `Cargo:  ${row.personal.position || '—'}`;
      band.getCell(maxDays + 1).value = 'RESUMEN MENSUAL';
      for (let c = 1; c <= lastCol; c++) {
        const cell = band.getCell(c);
        const isSum = c > maxDays;
        cell.fill = solid(isSum ? C.summaryBg : C.band);
        cell.font = isSum ? { bold: true, size: 8, color: { argb: argb(C.summaryText) } } : { bold: true, size: 9 };
        cell.alignment = { horizontal: isSum ? 'center' : 'left', vertical: 'middle' };
        cell.border = { top: thick, bottom: thin };
      }
      const merge = (a: number, b: number) => b > a && sheet.mergeCells(r, a, r, b);
      merge(1, hCol - 1);
      merge(hCol, cCol - 1);
      merge(cCol, maxDays);
      merge(maxDays + 1, lastCol);
      r++;

      // Horas.
      const times = sheet.getRow(r);
      const lines = Math.max(2, ...row.cells.map((c) => c.marks.length));
      times.height = 12 * lines + 2;
      row.cells.forEach((cell, i) => {
        const c = times.getCell(i + 1);
        const tone = TONE[cell.tone];
        c.value = cell.marks.length > 0 ? cell.marks.join('\n') : cell.code;
        const fill = tone.fill ?? (block.days[i].weekend ? C.weekend : null);
        if (fill) c.fill = solid(fill);
        c.font = { size: 8, bold: Boolean(cell.code), ...(tone.text ? { color: { argb: argb(tone.text) } } : {}) };
        c.alignment = { horizontal: 'center', vertical: cell.code ? 'middle' : 'top', wrapText: true };
        c.border = allThin();
      });
      summaryValues(row).forEach((v, i) => {
        const c = times.getCell(maxDays + 1 + i);
        c.value = v;
        c.fill = solid(C.summaryBg);
        c.font = { bold: true, size: 10 };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
        c.border = allThin();
      });
      r++;
    }
  }

  r += 1;
  const legend = sheet.getRow(r);
  legend.getCell(1).value = EVENTS_LEGEND;
  legend.getCell(1).font = { italic: true, size: 8, color: { argb: argb(C.muted) } };
  legend.getCell(1).alignment = { wrapText: true, vertical: 'top' };
  legend.height = 24;
  sheet.mergeCells(r, 1, r, lastCol);

  if (firstHead) freezePane(sheet, firstHead, 1);
  applyLandscapeFit(sheet);
  sheet.pageSetup.margins = { left: 0.25, right: 0.25, top: 0.3, bottom: 0.3, header: 0.2, footer: 0.2 };
  if (firstHead) sheet.pageSetup.printTitlesRow = `${firstHead}:${firstHead}`;
  await saveWorkbook(wb, filename);
}
