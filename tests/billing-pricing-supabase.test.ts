import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDebouncedSaver,
  createBillingPricingRemote,
  loadWithLocalFallback,
  shouldApplyRemoteResponse,
} from "../billingPricingSupabaseService";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hasSavedPeriodDraft, savePeriodSupplements } from "../billingPricingStorage";

afterEach(() => vi.useRealTimers());

describe("billing pricing Supabase persistence", () => {
  it("loads and saves through a simulated Supabase client", async () => {
    const config = { dailyFixedRate: 45, concepts: [] };
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { config, updated_at: "2026-12-01T10:00:00Z" }, error: null }),
      upsert: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: { config, updated_at: "2026-12-01T10:00:00Z" }, error: null }),
    };
    const client = { from: vi.fn().mockReturnValue(query) } as unknown as SupabaseClient;
    const remote = createBillingPricingRemote(client);
    expect(await remote.loadConfig("user-a")).toEqual({ value: config, updatedAt: "2026-12-01T10:00:00Z" });
    expect(await remote.saveConfig("user-a", config)).toEqual({ value: config, updatedAt: "2026-12-01T10:00:00Z" });
    expect(client.from).toHaveBeenCalledWith("billing_pricing_configs");
  });

  it("keeps local data and reports a missing remote table as a fallback error", async () => {
    const local = { dailyFixedRate: 30 };
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: { code: "42P01", message: "relation does not exist" } }),
    };
    const client = { from: vi.fn().mockReturnValue(query) } as unknown as SupabaseClient;
    const remote = createBillingPricingRemote(client);
    const result = await loadWithLocalFallback(() => remote.loadConfig("user-a"), local);
    expect(result.value).toBe(local);
    expect(result.row).toBeNull();
    expect(result.error).toMatchObject({ code: "42P01" });
  });

  it("does not apply an older remote response after a local edit", () => {
    expect(shouldApplyRemoteResponse(4, 5, "2026-12-01T10:01:00Z", "2026-12-01T10:00:00Z")).toBe(false);
    expect(shouldApplyRemoteResponse(4, 4, "2026-12-01T10:01:00Z", "2026-12-01T10:00:00Z")).toBe(false);
    expect(shouldApplyRemoteResponse(4, 4, "2026-12-01T10:00:00Z", "2026-12-01T10:01:00Z")).toBe(true);
  });

  it("debounces rapid saves into one request with the latest value", async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue(undefined);
    const saver = createDebouncedSaver(save, 300);
    saver.schedule(1);
    saver.schedule(2);
    saver.schedule(3);
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(3);
  });

  it("serializes saves when the first request takes longer", async () => {
    vi.useFakeTimers();
    let releaseFirst!: () => void;
    const firstRequest = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const started: number[] = [];
    const completed: number[] = [];
    const saver = createDebouncedSaver(async (value: number) => {
      started.push(value);
      if (value === 1) await firstRequest;
      completed.push(value);
    }, 100);

    saver.schedule(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(started).toEqual([1]);
    saver.schedule(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(started).toEqual([1]);
    releaseFirst();
    await saver.flush();
    expect(started).toEqual([1, 2]);
    expect(completed).toEqual([1, 2]);
  });

  it("only treats a draft as saved for its own period and record ids", () => {
    localStorage.clear();
    savePeriodSupplements("user-a", "day", "2026-12-01", [
      { id: "sup-1", description: "Peaje", quantity: 1, unitPrice: 3 },
    ]);
    expect(hasSavedPeriodDraft("user-a", "day", "2026-12-01")).toBe(true);
    expect(hasSavedPeriodDraft("user-a", "day", "2026-12-02")).toBe(false);
    expect(hasSavedPeriodDraft("user-a", "week", "2026-11-30")).toBe(false);
  });
});
