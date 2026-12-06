import {
  DEFAULT_PRICING_CONFIG,
  type ActivityMetricKey,
  type PricingConcept,
  type PricingConfig,
  type PricingMode,
  type PricingPeriodType,
  type ProformaOverrides,
  type ProformaSupplement,
} from "./billingPricing";
import { userStorageKey } from "./destinatariosService";

export const BILLING_PRICING_CONFIG_KEY = "logiroute_billing_pricing_config_v1";
export const BILLING_PROFORMA_DRAFTS_KEY = "logiroute_billing_proforma_drafts_v1";

const VALID_MODES: ReadonlySet<PricingMode> = new Set([
  "unit",
  "bundle",
  "total",
  "weight_tiers",
]);

const VALID_METRICS: ReadonlySet<ActivityMetricKey> = new Set([
  "deliveriesCompleted",
  "deliveriesPlanned",
  "pickupsCompleted",
  "pickupsPlanned",
  "totalStops",
  "completedStops",
  "kilometers",
  "deliveriesWeightKg",
  "pickupsWeightKg",
  "totalWeightKg",
  "manual_nota",
  "manual_expedicion",
  "manual",
]);

const isFiniteNonNegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isPricingConcept = (value: unknown): value is PricingConcept => {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<PricingConcept>;
  if (
    typeof item.id !== "string" ||
    !item.id.trim() ||
    typeof item.label !== "string" ||
    !item.mode ||
    !VALID_MODES.has(item.mode) ||
    !item.metric ||
    !VALID_METRICS.has(item.metric) ||
    !isFiniteNonNegative(item.unitPrice) ||
    typeof item.enabled !== "boolean"
  ) {
    return false;
  }
  if (
    item.includedConceptIds !== undefined &&
    (!Array.isArray(item.includedConceptIds) ||
      item.includedConceptIds.some((id) => typeof id !== "string"))
  ) {
    return false;
  }
  return true;
};

const isPricingConfig = (value: unknown): value is PricingConfig => {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<PricingConfig>;
  return (
    isFiniteNonNegative(item.dailyFixedRate) &&
    isFiniteNonNegative(item.minimumPerService) &&
    Array.isArray(item.concepts) &&
    item.concepts.every(isPricingConcept)
  );
};

const cloneDefaultConfig = (): PricingConfig => ({
  dailyFixedRate: DEFAULT_PRICING_CONFIG.dailyFixedRate,
  minimumPerService: DEFAULT_PRICING_CONFIG.minimumPerService,
  concepts: DEFAULT_PRICING_CONFIG.concepts.map((concept) => ({
    ...concept,
    ...(concept.includedConceptIds
      ? { includedConceptIds: [...concept.includedConceptIds] }
      : {}),
  })),
});

export function loadPricingConfig(userId?: string): PricingConfig {
  if (!userId) return cloneDefaultConfig();
  try {
    const raw = localStorage.getItem(
      userStorageKey(BILLING_PRICING_CONFIG_KEY, userId),
    );
    if (raw === null) return cloneDefaultConfig();
    const parsed: unknown = JSON.parse(raw);
    if (!isPricingConfig(parsed)) return cloneDefaultConfig();
    return parsed;
  } catch {
    return cloneDefaultConfig();
  }
}

export function savePricingConfig(
  userId: string | undefined,
  config: PricingConfig,
): boolean {
  if (!userId || !isPricingConfig(config)) return false;
  try {
    localStorage.setItem(
      userStorageKey(BILLING_PRICING_CONFIG_KEY, userId),
      JSON.stringify(config),
    );
    return true;
  } catch {
    return false;
  }
}

const isSupplement = (value: unknown): value is ProformaSupplement => {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ProformaSupplement>;
  return (
    typeof item.id === "string" &&
    item.id.length > 0 &&
    typeof item.description === "string" &&
    isFiniteNonNegative(item.quantity) &&
    isFiniteNonNegative(item.unitPrice)
  );
};

const isProformaOverrides = (value: unknown): value is ProformaOverrides => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Partial<ProformaOverrides>;
  if (item.conceptQuantities !== undefined) {
    if (
      !item.conceptQuantities ||
      typeof item.conceptQuantities !== "object" ||
      Array.isArray(item.conceptQuantities)
    ) {
      return false;
    }
    for (const qty of Object.values(item.conceptQuantities)) {
      if (!isFiniteNonNegative(qty)) return false;
    }
  }
  if (
    item.dailyFixedQuantity !== undefined &&
    !isFiniteNonNegative(item.dailyFixedQuantity)
  ) {
    return false;
  }
  if (
    item.supplements !== undefined &&
    (!Array.isArray(item.supplements) || !item.supplements.every(isSupplement))
  ) {
    return false;
  }
  return true;
};

const periodDraftKey = (
  periodType: PricingPeriodType,
  periodAnchor: string,
): string => `${periodType}:${periodAnchor}`;

const readDraftMap = (userId: string): Record<string, ProformaOverrides> => {
  try {
    const raw = localStorage.getItem(
      userStorageKey(BILLING_PROFORMA_DRAFTS_KEY, userId),
    );
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, ProformaOverrides> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (isProformaOverrides(value)) {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
};

export function loadProformaOverrides(
  userId: string | undefined,
  periodType: PricingPeriodType,
  periodAnchor: string,
): ProformaOverrides {
  if (!userId || !periodAnchor) return {};
  const map = readDraftMap(userId);
  return map[periodDraftKey(periodType, periodAnchor)] ?? {};
}

export function saveProformaOverrides(
  userId: string | undefined,
  periodType: PricingPeriodType,
  periodAnchor: string,
  overrides: ProformaOverrides,
): boolean {
  if (!userId || !periodAnchor || !isProformaOverrides(overrides)) {
    return false;
  }
  try {
    const map = readDraftMap(userId);
    map[periodDraftKey(periodType, periodAnchor)] = overrides;
    localStorage.setItem(
      userStorageKey(BILLING_PROFORMA_DRAFTS_KEY, userId),
      JSON.stringify(map),
    );
    return true;
  } catch {
    return false;
  }
}
