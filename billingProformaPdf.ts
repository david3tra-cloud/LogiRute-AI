import { jsPDF } from "jspdf";
import type { PricingPeriodType } from "./billingPricing";
import {
  getProformaPdfFilename,
  type ProformaDocumentDay,
  type ProformaDocumentModel,
} from "./billingProformaDocument";

const MARGIN = 14;
const FOOTER_HEIGHT = 12;
const euro = (value: number): string =>
  `${new Intl.NumberFormat("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)} EUR`;
const quantity = (value: number): string =>
  new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 }).format(value);
const unitPrice = (value: number): string =>
  new Intl.NumberFormat("es-ES", { maximumFractionDigits: 5 }).format(value);
const clean = (value: string): string =>
  value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

export function createProformaPdf(model: ProformaDocumentModel): jsPDF {
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const width = pdf.internal.pageSize.getWidth();
  const height = pdf.internal.pageSize.getHeight();
  const contentWidth = width - MARGIN * 2;
  const bottom = height - FOOTER_HEIGHT;
  let y = MARGIN;

  const write = (value: string, opts: { bold?: boolean; size?: number; x?: number } = {}) => {
    const size = opts.size ?? 9;
    pdf.setFont("helvetica", opts.bold ? "bold" : "normal");
    pdf.setFontSize(size);
    const lines = pdf.splitTextToSize(clean(value), contentWidth - ((opts.x ?? 0) - MARGIN));
    const rowHeight = lines.length * (size * 0.42 + 1.5);
    if (y + rowHeight > bottom) {
      pdf.addPage();
      y = MARGIN;
      writeHeader(false);
    }
    for (const line of lines) {
      pdf.text(line, opts.x ?? MARGIN, y + 3);
      y += size * 0.42 + 1.5;
    }
  };

  const writeHeader = (firstPage: boolean) => {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(firstPage ? 17 : 12);
    pdf.setTextColor(15, 23, 42);
    pdf.text(model.title, MARGIN, y + (firstPage ? 6 : 4));
    y += firstPage ? 10 : 7;
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(9);
    pdf.setTextColor(180, 83, 9);
    pdf.text(model.notice, MARGIN, y + 3);
    y += 6;
  };

  const newPage = () => {
    pdf.addPage();
    y = MARGIN;
    writeHeader(false);
  };

  const drawPeriodSummary = () => {
    const period = model.periodType === "month"
      ? model.periodStart.slice(0, 7)
      : model.periodType === "week"
        ? `${model.periodStart} a ${model.periodEnd}`
        : model.periodStart;
    write(`Periodo: ${period}`, { bold: true });
    write(`Fecha de generación: ${model.generatedAt}`);
    write(`Número de jornadas: ${model.days.length}`);
    if (model.excludedDayCount > 0) {
      write(`${model.excludedDayCount} jornadas eliminadas de la proforma no incluidas`);
    }
    y += 2;
    pdf.setFillColor(219, 234, 254);
    pdf.setDrawColor(203, 213, 225);
    pdf.rect(MARGIN, y, contentWidth, 7, "FD");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(9);
    pdf.setTextColor(30, 64, 175);
    pdf.text("Fecha", MARGIN + 2, y + 4.8);
    pdf.text("Total jornada (EUR)", width - MARGIN - 2, y + 4.8, { align: "right" });
    y += 8;
    for (const day of model.days) {
      if (y + 7 > bottom) newPage();
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(9);
      pdf.setTextColor(51, 65, 85);
      pdf.text(day.date, MARGIN + 2, y + 4);
      pdf.text(euro(day.total), width - MARGIN - 2, y + 4, { align: "right" });
      y += 7;
    }
    for (const supplement of model.supplements) {
      if (y + 7 > bottom) newPage();
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(9);
      pdf.setTextColor(51, 65, 85);
      pdf.text(`Suplemento: ${clean(supplement.label)}`, MARGIN + 2, y + 4);
      pdf.text(euro(supplement.subtotal), width - MARGIN - 2, y + 4, { align: "right" });
      y += 7;
    }
    pdf.setDrawColor(148, 163, 184);
    pdf.line(MARGIN, y, width - MARGIN, y);
    y += 2;
    write(`Total del periodo: ${euro(model.total)}`, { bold: true, size: 11 });
    y += 3;
    write("Detalle por jornada", { bold: true, size: 12 });
  };

  const estimatedDayHeight = (day: ProformaDocumentDay) =>
    13 + day.lines.length * 11 + day.percentLines.length * 8 + 4 * 5;

  const drawDay = (day: ProformaDocumentDay) => {
    const needed = estimatedDayHeight(day);
    if (y + needed > bottom && y > MARGIN + 10) newPage();
    write(`Jornada del ${day.date}`, { bold: true, size: 11 });
    for (const line of day.lines) {
      const text = `${line.label}: ${quantity(line.quantity)} × ${unitPrice(line.unitPrice)} EUR = ${euro(line.subtotal)}${line.includedByBundle ? " (incluido en precio conjunto)" : ""}`;
      write(text, { x: MARGIN + 3 });
    }
    for (const line of day.percentLines) {
      write(`${line.label} (${quantity(line.percent)} % sobre ${euro(line.baseAmount)}): ${euro(line.subtotal)}`, { x: MARGIN + 3 });
    }
    write(`Ajuste de mínimo diario: ${euro(day.minimumAdjustment)}`, { x: MARGIN + 3 });
    write(`Fijo diario: ${quantity(day.dailyFixedDays)} × ${unitPrice(day.dailyFixedRate)} EUR = ${euro(day.dailyFixedSubtotal)}`, { x: MARGIN + 3 });
    write(`Total del día: ${euro(day.total)}`, { bold: true, x: MARGIN + 3 });
    y += 3;
  };

  writeHeader(true);
  if (!model.isSingleDay) drawPeriodSummary();
  else {
    write(`Jornada del ${model.days[0]?.date ?? model.periodStart}`, { bold: true });
    write(`Fecha de generación: ${model.generatedAt}`);
    y += 2;
  }
  for (const day of model.days) drawDay(day);

  const pageCount = pdf.getNumberOfPages();
  for (let page = 1; page <= pageCount; page++) {
    pdf.setPage(page);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8);
    pdf.setTextColor(71, 85, 105);
    pdf.text(model.notice, MARGIN, height - 6);
    pdf.text(`Página ${page} de ${pageCount}`, width - MARGIN, height - 6, { align: "right" });
  }
  return pdf;
}

export function downloadProformaPdf(
  model: ProformaDocumentModel,
  periodType: PricingPeriodType,
  periodStart: string,
  periodAnchor: string,
  workDate?: string,
): string {
  const filename = getProformaPdfFilename(periodType, periodStart, periodAnchor, workDate);
  createProformaPdf(model).save(filename);
  return filename;
}
