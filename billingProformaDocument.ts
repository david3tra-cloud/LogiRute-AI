import type {
  PricingPeriodType,
  ProformaCalculation,
  ProformaDayResult,
} from "./billingPricing";

export interface ProformaDocumentLine {
  label: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  includedByBundle: boolean;
}

export interface ProformaDocumentDay {
  recordId: string;
  date: string;
  lines: ProformaDocumentLine[];
  percentLines: Array<{
    label: string;
    percent: number;
    baseAmount: number;
    subtotal: number;
  }>;
  minimumAdjustment: number;
  dailyFixedDays: number;
  dailyFixedRate: number;
  dailyFixedSubtotal: number;
  total: number;
}

export interface ProformaDocumentModel {
  title: "Proforma interna";
  notice: "Proforma interna, no es una factura";
  periodType: PricingPeriodType;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  days: ProformaDocumentDay[];
  excludedDayCount: number;
  supplements: Array<{ label: string; quantity: number; unitPrice: number; subtotal: number }>;
  total: number;
  isSingleDay: boolean;
}

const mapDay = (
  day: ProformaDayResult,
  dailyFixedRate: number,
): ProformaDocumentDay => ({
  recordId: day.recordId,
  date: day.workDate,
  lines: day.lines.map((line) => ({
    label: line.label,
    quantity: line.effectiveQuantity,
    unitPrice: line.unitPrice,
    subtotal: line.subtotal,
    includedByBundle: Boolean(line.includedByBundleId),
  })),
  percentLines: day.percentLines.map((line) => ({
    label: line.label,
    percent: line.percent,
    baseAmount: line.baseAmount,
    subtotal: line.subtotal,
  })),
  minimumAdjustment: day.minimumAdjustment,
  dailyFixedDays: day.dailyFixedQuantity,
  dailyFixedRate,
  dailyFixedSubtotal: day.dailyFixedSubtotal,
  total: day.dayTotal,
});

export function buildProformaDocumentModel(
  calculation: ProformaCalculation,
  dailyFixedRate: number,
  generatedAt: string,
  recordId?: string,
): ProformaDocumentModel {
  const includedDays = calculation.days.filter(
    (day) => !day.excluded && (!recordId || day.recordId === recordId),
  );
  const excludedDayCount = recordId
    ? 0
    : calculation.days.filter((day) => day.excluded).length;
  return {
    title: "Proforma interna",
    notice: "Proforma interna, no es una factura",
    periodType: calculation.periodType,
    periodStart: calculation.periodStart,
    periodEnd: calculation.periodEnd,
    generatedAt,
    days: includedDays.map((day) => mapDay(day, dailyFixedRate)),
    excludedDayCount,
    supplements: recordId ? [] : calculation.supplements.map((item) => ({
      label: item.description,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      subtotal: item.subtotal,
    })),
    total: recordId
      ? includedDays.reduce((sum, day) => sum + day.dayTotal, 0)
      : calculation.total,
    isSingleDay: Boolean(recordId),
  };
}

export function getProformaPdfFilename(
  periodType: PricingPeriodType,
  periodStart: string,
  periodAnchor: string,
  workDate?: string,
): string {
  if (workDate) return `proforma-interna-${workDate}-jornada.pdf`;
  if (periodType === "day") return `proforma-interna-${periodAnchor}.pdf`;
  if (periodType === "week") {
    return `proforma-interna-${periodStart}-semana.pdf`;
  }
  return `proforma-interna-${periodAnchor.slice(0, 7)}.pdf`;
}
