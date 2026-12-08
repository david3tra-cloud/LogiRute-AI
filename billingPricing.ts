import { aggregateActivity } from "./billingActivity.js";
import type { BillingRecord } from "./billingSupabaseService";
import { aggregateKilometros, aggregatePesos } from "./jornadaMetricas.mjs";

export type PricingPeriodType = "day" | "week" | "month";

export const DAILY_FIXED_QUANTITY_KEY = "__daily_fixed__";

export type PricingMode =
  | "unit"
  | "bundle"
  | "total"
  | "percent"
  | "weight_tiers";

export type ActivityMetricKey =
  | "deliveriesCompleted"
  | "deliveriesPlanned"
  | "pickupsCompleted"
  | "pickupsPlanned"
  | "totalStops"
  | "completedStops"
  | "kilometers"
  | "deliveriesWeightKg"
  | "pickupsWeightKg"
  | "totalWeightKg"
  | "manual_nota"
  | "manual_expedicion"
  | "manual";

/**
 * Preparado para añadir en una fase posterior el cálculo por tramos de kilos de cada parada.
 */
export interface WeightTier {
  minKg: number;
  maxKg: number | null;
  price: number;
}

export interface PricingConcept {
  id: string;
  label: string;
  mode: PricingMode;
  metric: ActivityMetricKey;
  unitPrice: number;
  /** Porcentaje (>= 0) cuando mode === "percent". */
  percent?: number;
  enabled: boolean;
  /** IDs de otros conceptos incluidos cuando mode === "bundle". */
  includedConceptIds?: string[];
  /** Reservado para futuro soporte de tramos de peso por parada. */
  weightTiers?: WeightTier[];
}

export interface PricingConfig {
  dailyFixedRate: number;
  minimumPerService: number;
  concepts: PricingConcept[];
}

export interface ProformaSupplement {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
}

/**
 * Ediciones manuales de cantidades por jornada (key: `${recordId}::${conceptId}`)
 * o agregadas por concepto (`conceptId`), exclusiones de jornadas y suplementos,
 * sin mutar los resúmenes originales.
 */
export interface ProformaOverrides {
  conceptQuantities?: Record<string, number>;
  excludedRecordIds?: string[];
  dailyFixedQuantity?: number;
  supplements?: ProformaSupplement[];
}

export interface ProformaLineResult {
  conceptId: string;
  label: string;
  mode: PricingMode;
  metric: ActivityMetricKey;
  sourceQuantity: number;
  effectiveQuantity: number;
  unitPrice: number;
  includedByBundleId: string | null;
  subtotal: number;
}

export interface ProformaPercentLineResult {
  conceptId: string;
  label: string;
  percent: number;
  baseAmount: number;
  subtotal: number;
}

export interface ProformaDayResult {
  recordId: string;
  workDate: string;
  excluded: boolean;
  lines: ProformaLineResult[];
  percentLines: ProformaPercentLineResult[];
  conceptsSubtotal: number;
  minimumApplied: number;
  minimumAdjustment: number;
  dailyFixedQuantity: number;
  dailyFixedSubtotal: number;
  dayBase: number;
  percentSubtotal: number;
  dayTotal: number;
}

export interface ProformaSupplementResult extends ProformaSupplement {
  subtotal: number;
}

export interface ProformaCalculation {
  periodType: PricingPeriodType;
  periodAnchor: string;
  periodStart: string;
  periodEnd: string;
  recordCount: number;
  activeRecordCount: number;
  days: ProformaDayResult[];
  aggregatedLines: ProformaLineResult[];
  aggregatedPercentLines: ProformaPercentLineResult[];
  conceptsSubtotal: number;
  minimumAdjustmentTotal: number;
  dailyFixedTotal: number;
  percentTotal: number;
  supplements: ProformaSupplementResult[];
  supplementsTotal: number;
  total: number;
}

export const roundCurrency = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
};

const nonNegative = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;

export const DEFAULT_PRICING_CONFIG: PricingConfig = {
  dailyFixedRate: 0,
  minimumPerService: 0,
  concepts: [
    {
      id: "deliveries-completed",
      label: "Entregas realizadas",
      mode: "unit",
      metric: "deliveriesCompleted",
      unitPrice: 0,
      enabled: true,
    },
    {
      id: "pickups-completed",
      label: "Recogidas realizadas",
      mode: "unit",
      metric: "pickupsCompleted",
      unitPrice: 0,
      enabled: true,
    },
    {
      id: "kilometers",
      label: "Kilómetros recorridos",
      mode: "unit",
      metric: "kilometers",
      unitPrice: 0,
      enabled: true,
    },
    {
      id: "manual-nota",
      label: "Nota",
      mode: "unit",
      metric: "manual_nota",
      unitPrice: 0,
      enabled: true,
    },
    {
      id: "manual-expedicion",
      label: "Expedición",
      mode: "unit",
      metric: "manual_expedicion",
      unitPrice: 0,
      enabled: true,
    },
  ],
};

const parseIsoDateUtc = (isoDate: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
};

const formatIsoDateUtc = (date: Date): string => date.toISOString().slice(0, 10);

export function getPeriodBounds(
  periodType: PricingPeriodType,
  anchor: string,
): { start: string; end: string } {
  if (periodType === "month") {
    const monthMatch = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(anchor);
    if (!monthMatch) return { start: "", end: "" };
    const year = Number(monthMatch[1]);
    const month = Number(monthMatch[2]);
    if (month < 1 || month > 12) return { start: "", end: "" };
    const first = new Date(Date.UTC(year, month - 1, 1));
    const last = new Date(Date.UTC(year, month, 0));
    return { start: formatIsoDateUtc(first), end: formatIsoDateUtc(last) };
  }

  const parsed = parseIsoDateUtc(anchor);
  if (!parsed) return { start: "", end: "" };

  if (periodType === "day") {
    const iso = formatIsoDateUtc(parsed);
    return { start: iso, end: iso };
  }

  // Semana ISO (lunes a domingo)
  const dayOfWeek = parsed.getUTCDay(); // 0 = domingo .. 6 = sábado
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(parsed);
  monday.setUTCDate(parsed.getUTCDate() + diffToMonday);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);
  return { start: formatIsoDateUtc(monday), end: formatIsoDateUtc(sunday) };
}

export function filterRecordsByPeriod(
  records: readonly BillingRecord[],
  periodType: PricingPeriodType,
  anchor: string,
): BillingRecord[] {
  const { start, end } = getPeriodBounds(periodType, anchor);
  if (!start || !end) return [];
  return records.filter(
    (record) => record.work_date >= start && record.work_date <= end,
  );
}

export function extractRecordMetrics(
  record: BillingRecord,
): Record<ActivityMetricKey, number> {
  const activity = aggregateActivity([record]);
  const km = aggregateKilometros([record]);
  const weights = aggregatePesos([record]);
  const totalStops =
    typeof record.snapshot?.resumen?.totalStops === "number" &&
    Number.isFinite(record.snapshot.resumen.totalStops) &&
    record.snapshot.resumen.totalStops >= 0
      ? record.snapshot.resumen.totalStops
      : activity.deliveries.planned + activity.pickups.planned;
  const completedStops =
    typeof record.snapshot?.resumen?.completedStops === "number" &&
    Number.isFinite(record.snapshot.resumen.completedStops) &&
    record.snapshot.resumen.completedStops >= 0
      ? record.snapshot.resumen.completedStops
      : activity.deliveries.completed + activity.pickups.completed;

  const deliveriesWeightKg = roundCurrency(weights.deliveries.completedKg);
  const pickupsWeightKg = roundCurrency(weights.pickups.completedKg);

  return {
    deliveriesCompleted: activity.deliveries.completed,
    deliveriesPlanned: activity.deliveries.planned,
    pickupsCompleted: activity.pickups.completed,
    pickupsPlanned: activity.pickups.planned,
    totalStops,
    completedStops,
    kilometers: roundCurrency(km.km),
    deliveriesWeightKg,
    pickupsWeightKg,
    totalWeightKg: roundCurrency(deliveriesWeightKg + pickupsWeightKg),
    manual_nota: 0,
    manual_expedicion: 0,
    manual: 0,
  };
}

const resolveConceptOverride = (
  overrides: ProformaOverrides | undefined,
  recordId: string,
  conceptId: string,
  periodRecordCount: number,
): number | undefined => {
  const map = overrides?.conceptQuantities;
  if (!map) return undefined;
  const scopedKey = `${recordId}::${conceptId}`;
  if (Object.prototype.hasOwnProperty.call(map, scopedKey)) {
    return nonNegative(map[scopedKey]);
  }
  if (
    periodRecordCount === 1 &&
    Object.prototype.hasOwnProperty.call(map, conceptId)
  ) {
    return nonNegative(map[conceptId]);
  }
  return undefined;
};

const computeLineSubtotal = (
  mode: PricingMode,
  effectiveQuantity: number,
  unitPrice: number,
): number => {
  if (mode === "total") {
    return effectiveQuantity > 0 ? roundCurrency(unitPrice) : 0;
  }
  if (mode === "unit" || mode === "bundle") {
    return roundCurrency(effectiveQuantity * unitPrice);
  }
  // weight_tiers y percent se gestionan fuera de esta función.
  return 0;
};

export function buildProformaFromRecords(
  records: readonly BillingRecord[],
  config: PricingConfig,
  options: {
    periodType: PricingPeriodType;
    periodAnchor: string;
    overrides?: ProformaOverrides;
  },
): ProformaCalculation {
  const { periodType, periodAnchor, overrides } = options;
  const { start, end } = getPeriodBounds(periodType, periodAnchor);
  const periodRecords = filterRecordsByPeriod(records, periodType, periodAnchor);
  const excludedSet = new Set(overrides?.excludedRecordIds ?? []);

  const enabledConcepts = config.concepts.filter((concept) => concept.enabled);
  const baseConcepts = enabledConcepts.filter(
    (concept) => concept.mode !== "percent",
  );
  const percentConcepts = enabledConcepts.filter(
    (concept) => concept.mode === "percent",
  );
  const dailyFixedRate = roundCurrency(nonNegative(config.dailyFixedRate));
  const minimumPerService = roundCurrency(nonNegative(config.minimumPerService));

  // Mapa de concepto incluido -> id del primer bundle activo que lo incluye.
  const bundleInclusionMap = new Map<string, string>();
  for (const concept of baseConcepts) {
    if (concept.mode !== "bundle" || !Array.isArray(concept.includedConceptIds)) {
      continue;
    }
    for (const includedId of concept.includedConceptIds) {
      if (includedId !== concept.id && !bundleInclusionMap.has(includedId)) {
        bundleInclusionMap.set(includedId, concept.id);
      }
    }
  }

  const days: ProformaDayResult[] = periodRecords.map((record) => {
    const excluded = excludedSet.has(record.id);
    const metrics = extractRecordMetrics(record);

    const rawLines = baseConcepts.map((concept) => {
      const sourceQuantity =
        concept.mode === "total" ? 1 : nonNegative(metrics[concept.metric]);
      const overridden = resolveConceptOverride(
        overrides,
        record.id,
        concept.id,
        periodRecords.length,
      );
      const effectiveQuantity =
        overridden !== undefined ? overridden : sourceQuantity;

      return {
        concept,
        sourceQuantity,
        effectiveQuantity,
      };
    });

    const activeBundleIds = new Set(
      rawLines
        .filter(
          (item) =>
            item.concept.mode === "bundle" && item.effectiveQuantity > 0,
        )
        .map((item) => item.concept.id),
    );

    const lines: ProformaLineResult[] = rawLines.map(
      ({ concept, sourceQuantity, effectiveQuantity }) => {
        const candidateBundleId = bundleInclusionMap.get(concept.id) ?? null;
        const includedByBundleId =
          candidateBundleId && activeBundleIds.has(candidateBundleId)
            ? candidateBundleId
            : null;
        const unitPrice = nonNegative(concept.unitPrice);
        const subtotal =
          excluded || includedByBundleId
            ? 0
            : computeLineSubtotal(concept.mode, effectiveQuantity, unitPrice);

        return {
          conceptId: concept.id,
          label: concept.label,
          mode: concept.mode,
          metric: concept.metric,
          sourceQuantity,
          effectiveQuantity,
          unitPrice,
          includedByBundleId,
          subtotal,
        };
      },
    );

    if (excluded) {
      const percentLines: ProformaPercentLineResult[] = percentConcepts.map(
        (concept) => ({
          conceptId: concept.id,
          label: concept.label,
          percent: nonNegative(concept.percent),
          baseAmount: 0,
          subtotal: 0,
        }),
      );
      return {
        recordId: record.id,
        workDate: record.work_date,
        excluded: true,
        lines,
        percentLines,
        conceptsSubtotal: 0,
        minimumApplied: minimumPerService,
        minimumAdjustment: 0,
        dailyFixedQuantity: 0,
        dailyFixedSubtotal: 0,
        dayBase: 0,
        percentSubtotal: 0,
        dayTotal: 0,
      };
    }

    // a) Suma de los conceptos del día (unit, bundle, total).
    const conceptsSubtotal = roundCurrency(
      lines.reduce((acc, line) => acc + line.subtotal, 0),
    );
    // b) Ajuste por mínimo diario (antes del porcentaje).
    const minimumAdjustment =
      minimumPerService > 0 && conceptsSubtotal < minimumPerService
        ? roundCurrency(minimumPerService - conceptsSubtotal)
        : 0;
    // c) Fijo diario.
    const dailyFixedQuantity = nonNegative(
      overrides?.conceptQuantities?.[`${record.id}::${DAILY_FIXED_QUANTITY_KEY}`],
      1,
    );
    const dailyFixedSubtotal = roundCurrency(
      dailyFixedRate * dailyFixedQuantity,
    );
    // d) Base del día = a + b + c.
    const dayBase = roundCurrency(
      conceptsSubtotal + minimumAdjustment + dailyFixedSubtotal,
    );
    // e) Importe de cada concepto porcentaje = base * percent / 100, redondeado a 2 decimales.
    const percentLines: ProformaPercentLineResult[] = percentConcepts.map(
      (concept) => {
        const pct = nonNegative(concept.percent);
        const subtotal =
          dayBase === 0 ? 0 : roundCurrency((dayBase * pct) / 100);
        return {
          conceptId: concept.id,
          label: concept.label,
          percent: pct,
          baseAmount: dayBase,
          subtotal,
        };
      },
    );
    const percentSubtotal = roundCurrency(
      percentLines.reduce((acc, line) => acc + line.subtotal, 0),
    );
    // f) Total del día = base + importes de porcentaje.
    const dayTotal = roundCurrency(dayBase + percentSubtotal);

    return {
      recordId: record.id,
      workDate: record.work_date,
      excluded: false,
      lines,
      percentLines,
      conceptsSubtotal,
      minimumApplied: minimumPerService,
      minimumAdjustment,
      dailyFixedQuantity,
      dailyFixedSubtotal,
      dayBase,
      percentSubtotal,
      dayTotal,
    };
  });

  const activeDays = days.filter((day) => !day.excluded);

  const aggregatedMap = new Map<string, ProformaLineResult>();
  for (const day of activeDays) {
    for (const line of day.lines) {
      const existing = aggregatedMap.get(line.conceptId);
      if (!existing) {
        aggregatedMap.set(line.conceptId, { ...line });
      } else {
        existing.sourceQuantity = roundCurrency(
          existing.sourceQuantity + line.sourceQuantity,
        );
        existing.effectiveQuantity = roundCurrency(
          existing.effectiveQuantity + line.effectiveQuantity,
        );
        existing.subtotal = roundCurrency(existing.subtotal + line.subtotal);
        if (!line.includedByBundleId) {
          existing.includedByBundleId = null;
        }
      }
    }
  }

  const aggregatedPercentMap = new Map<string, ProformaPercentLineResult>();
  for (const day of activeDays) {
    for (const pLine of day.percentLines) {
      const existing = aggregatedPercentMap.get(pLine.conceptId);
      if (!existing) {
        aggregatedPercentMap.set(pLine.conceptId, { ...pLine });
      } else {
        existing.baseAmount = roundCurrency(
          existing.baseAmount + pLine.baseAmount,
        );
        existing.subtotal = roundCurrency(existing.subtotal + pLine.subtotal);
      }
    }
  }

  const aggregatedLines = [...aggregatedMap.values()];
  const aggregatedPercentLines = [...aggregatedPercentMap.values()];
  const conceptsSubtotal = roundCurrency(
    activeDays.reduce((acc, day) => acc + day.conceptsSubtotal, 0),
  );
  const minimumAdjustmentTotal = roundCurrency(
    activeDays.reduce((acc, day) => acc + day.minimumAdjustment, 0),
  );
  const dailyFixedTotal = roundCurrency(
    activeDays.reduce((acc, day) => acc + day.dailyFixedSubtotal, 0),
  );
  const percentTotal = roundCurrency(
    activeDays.reduce((acc, day) => acc + day.percentSubtotal, 0),
  );

  const supplements: ProformaSupplementResult[] = (
    overrides?.supplements ?? []
  ).map((item) => {
    const quantity = nonNegative(item.quantity, 1);
    const unitPrice = roundCurrency(nonNegative(item.unitPrice));
    return {
      id: item.id,
      description: item.description,
      quantity,
      unitPrice,
      subtotal: roundCurrency(quantity * unitPrice),
    };
  });

  const supplementsTotal = roundCurrency(
    supplements.reduce((acc, item) => acc + item.subtotal, 0),
  );
  const total = roundCurrency(
    conceptsSubtotal +
      minimumAdjustmentTotal +
      dailyFixedTotal +
      percentTotal +
      supplementsTotal,
  );

  return {
    periodType,
    periodAnchor,
    periodStart: start,
    periodEnd: end,
    recordCount: periodRecords.length,
    activeRecordCount: activeDays.length,
    days,
    aggregatedLines,
    aggregatedPercentLines,
    conceptsSubtotal,
    minimumAdjustmentTotal,
    dailyFixedTotal,
    percentTotal,
    supplements,
    supplementsTotal,
    total,
  };
}
