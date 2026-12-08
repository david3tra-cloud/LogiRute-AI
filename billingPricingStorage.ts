import {
  DEFAULT_PRICING_CONFIG,
  type ActivityMetricKey,
  type PricingConcept,
  type PricingConfig,
  type PricingMode,
  type PricingPeriodType,
  type ProformaSupplement,
} from "./billingPricing";
import { userStorageKey } from "./destinatariosService";

export const BILLING_PRICING_CONFIG_KEY = "logiroute_billing_pricing_config_v1";
export const BILLING_RECORD_QUANTITIES_KEY =
  "logiroute_billing_record_quantities_v1";
export const BILLING_EXCLUDED_RECORDS_KEY =
  "logiroute_billing_excluded_records_v1";
export const BILLING_PERIOD_SUPPLEMENTS_KEY =
  "logiroute_billing_period_supplements_v1";
const BILLING_LOCAL_SYNC_META_KEY = "logiroute_billing_pricing_sync_v1";

const readSyncMeta = (userId: string): Record<string, string> => {
  try {
    const raw = localStorage.getItem(userStorageKey(BILLING_LOCAL_SYNC_META_KEY, userId));
    const value: unknown = raw ? JSON.parse(raw) : {};
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, string>
      : {};
  } catch {
    return {};
  }
};

export const getLocalSyncUpdatedAt = (userId: string, scope: string): string | null =>
  readSyncMeta(userId)[scope] ?? null;

export const markLocalSyncUpdatedAt = (userId: string, scope: string, value = new Date().toISOString()): void => {
  try {
    const meta = readSyncMeta(userId);
    meta[scope] = value;
    localStorage.setItem(userStorageKey(BILLING_LOCAL_SYNC_META_KEY, userId), JSON.stringify(meta));
  } catch {
    // The local data itself remains usable if sync metadata cannot be cached.
  }
};

export const hasSavedPricingConfig = (userId: string): boolean => {
  try {
    return localStorage.getItem(userStorageKey(BILLING_PRICING_CONFIG_KEY, userId)) !== null;
  } catch {
    return false;
  }
};

export const hasSavedPeriodDraft = (
  userId: string,
  periodType: PricingPeriodType,
  periodAnchor: string,
  recordIds: readonly string[] = [],
): boolean => {
  try {
    const key = `${periodType}:${periodAnchor}`;
    const supplements = readSupplementsMap(userId)[key] ?? [];
    if (supplements.length > 0) return true;
    const recordIdSet = new Set(recordIds);
    if (recordIdSet.size === 0) return false;
    const quantities = loadRecordQuantities(userId);
    if (Object.keys(quantities).some((quantityKey) =>
      [...recordIdSet].some((recordId) => quantityKey.startsWith(`${recordId}::`)))) return true;
    return loadExcludedRecordIds(userId).some((recordId) => recordIdSet.has(recordId));
  } catch {
    return false;
  }
};

const VALID_MODES: ReadonlySet<PricingMode> = new Set([
  "unit",
  "bundle",
  "total",
  "percent",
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
  if (item.percent !== undefined && !isFiniteNonNegative(item.percent)) {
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
    markLocalSyncUpdatedAt(userId, "config");
    return true;
  } catch {
    return false;
  }
}

const isRecordQuantitiesMap = (
  value: unknown,
): value is Record<string, number> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const qty of Object.values(value as Record<string, unknown>)) {
    if (!isFiniteNonNegative(qty)) return false;
  }
  return true;
};

export function loadRecordQuantities(userId?: string): Record<string, number> {
  if (!userId) return {};
  try {
    const raw = localStorage.getItem(
      userStorageKey(BILLING_RECORD_QUANTITIES_KEY, userId),
    );
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    return isRecordQuantitiesMap(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveRecordQuantities(
  userId: string | undefined,
  quantities: Record<string, number>,
): boolean {
  if (!userId || !isRecordQuantitiesMap(quantities)) return false;
  try {
    localStorage.setItem(
      userStorageKey(BILLING_RECORD_QUANTITIES_KEY, userId),
      JSON.stringify(quantities),
    );
    return true;
  } catch {
    return false;
  }
}

export function loadExcludedRecordIds(userId?: string): string[] {
  if (!userId) return [];
  try {
    const raw = localStorage.getItem(
      userStorageKey(BILLING_EXCLUDED_RECORDS_KEY, userId),
    );
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      parsed.some((id) => typeof id !== "string" || !id)
    ) {
      return [];
    }
    return [...new Set(parsed)];
  } catch {
    return [];
  }
}

export function saveExcludedRecordIds(
  userId: string | undefined,
  excludedIds: readonly string[],
): boolean {
  if (
    !userId ||
    !Array.isArray(excludedIds) ||
    excludedIds.some((id) => typeof id !== "string" || !id)
  ) {
    return false;
  }
  try {
    localStorage.setItem(
      userStorageKey(BILLING_EXCLUDED_RECORDS_KEY, userId),
      JSON.stringify([...new Set(excludedIds)]),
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

const periodKey = (
  periodType: PricingPeriodType,
  periodAnchor: string,
): string => `${periodType}:${periodAnchor}`;

const readSupplementsMap = (
  userId: string,
): Record<string, ProformaSupplement[]> => {
  try {
    const raw = localStorage.getItem(
      userStorageKey(BILLING_PERIOD_SUPPLEMENTS_KEY, userId),
    );
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, ProformaSupplement[]> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (Array.isArray(value) && value.every(isSupplement)) {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
};

export function loadPeriodSupplements(
  userId: string | undefined,
  periodType: PricingPeriodType,
  periodAnchor: string,
): ProformaSupplement[] {
  if (!userId || !periodAnchor) return [];
  const map = readSupplementsMap(userId);
  return map[periodKey(periodType, periodAnchor)] ?? [];
}

export function savePeriodSupplements(
  userId: string | undefined,
  periodType: PricingPeriodType,
  periodAnchor: string,
  supplements: readonly ProformaSupplement[],
): boolean {
  if (
    !userId ||
    !periodAnchor ||
    !Array.isArray(supplements) ||
    !supplements.every(isSupplement)
  ) {
    return false;
  }
  try {
    const map = readSupplementsMap(userId);
    map[periodKey(periodType, periodAnchor)] = [...supplements];
    localStorage.setItem(
      userStorageKey(BILLING_PERIOD_SUPPLEMENTS_KEY, userId),
      JSON.stringify(map),
    );
    markLocalSyncUpdatedAt(userId, `draft:${periodKey(periodType, periodAnchor)}`);
    return true;
  } catch {
    return false;
  }
}
