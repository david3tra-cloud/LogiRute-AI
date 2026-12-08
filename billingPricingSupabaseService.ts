import type { SupabaseClient } from "@supabase/supabase-js";
import type { PricingPeriodType } from "./billingPricing";

export type RemoteRow<T> = { value: T; updatedAt: string };
export const shouldApplyRemoteResponse = (
  revisionWhenRequested: number,
  currentLocalRevision: number,
  localUpdatedAt: string | null,
  remoteUpdatedAt: string,
): boolean => revisionWhenRequested === currentLocalRevision &&
  (!localUpdatedAt || Date.parse(remoteUpdatedAt) >= Date.parse(localUpdatedAt));

export async function loadWithLocalFallback<T>(
  load: () => Promise<RemoteRow<T> | null>,
  localValue: T,
): Promise<{ row: RemoteRow<T> | null; value: T; error: unknown | null }> {
  try {
    const row = await load();
    return { row, value: row?.value ?? localValue, error: null };
  } catch (error) {
    return { row: null, value: localValue, error };
  }
}
export type PeriodDraft = {
  recordQuantities: Record<string, number>;
  excludedRecordIds: string[];
  supplements: unknown[];
};

export interface BillingPricingRemote {
  loadConfig(userId: string): Promise<RemoteRow<unknown> | null>;
  saveConfig(userId: string, value: unknown): Promise<RemoteRow<unknown>>;
  loadDraft(userId: string, periodType: PricingPeriodType, periodKey: string): Promise<RemoteRow<PeriodDraft> | null>;
  saveDraft(userId: string, periodType: PricingPeriodType, periodKey: string, value: PeriodDraft): Promise<RemoteRow<PeriodDraft>>;
}

export function createBillingPricingRemote(client: SupabaseClient): BillingPricingRemote {
  return {
    async loadConfig(userId) {
      const { data, error } = await client.from("billing_pricing_configs")
        .select("config, updated_at").eq("user_id", userId).maybeSingle();
      if (error) throw error;
      return data ? { value: data.config, updatedAt: data.updated_at } : null;
    },
    async saveConfig(userId, value) {
      const { data, error } = await client.from("billing_pricing_configs")
        .upsert({ user_id: userId, config: value }, { onConflict: "user_id" })
        .select("config, updated_at").single();
      if (error) throw error;
      return { value: data.config, updatedAt: data.updated_at };
    },
    async loadDraft(userId, periodType, periodKey) {
      const { data, error } = await client.from("billing_pricing_drafts")
        .select("data, updated_at").eq("user_id", userId)
        .eq("period_type", periodType).eq("period_key", periodKey).maybeSingle();
      if (error) throw error;
      return data ? { value: data.data as PeriodDraft, updatedAt: data.updated_at } : null;
    },
    async saveDraft(userId, periodType, periodKey, value) {
      const { data, error } = await client.from("billing_pricing_drafts")
        .upsert({ user_id: userId, period_type: periodType, period_key: periodKey, data: value },
          { onConflict: "user_id,period_type,period_key" })
        .select("data, updated_at").single();
      if (error) throw error;
      return { value: data.data as PeriodDraft, updatedAt: data.updated_at };
    },
  };
}

export function createDebouncedSaver<T>(
  save: (value: T) => Promise<void>,
  delayMs = 500,
): { schedule(value: T): void; flush(): Promise<void>; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: T | undefined;
  let running = Promise.resolve();
  const flush = async () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (pending === undefined) return running;
    const value = pending;
    pending = undefined;
    running = running.catch(() => undefined).then(() => save(value));
    await running;
  };
  return {
    schedule(value) {
      pending = value;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void flush().catch(() => undefined); }, delayMs);
    },
    flush,
    cancel() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      pending = undefined;
    },
  };
}
