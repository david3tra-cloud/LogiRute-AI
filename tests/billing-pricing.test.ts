import { beforeEach, describe, expect, it } from "vitest";
import {
  buildProformaFromRecords,
  DEFAULT_PRICING_CONFIG,
  filterRecordsByPeriod,
  getPeriodBounds,
  type PricingConfig,
} from "../billingPricing";
import {
  loadPricingConfig,
  loadProformaOverrides,
  savePricingConfig,
  saveProformaOverrides,
} from "../billingPricingStorage";
import type { BillingRecord } from "../billingSupabaseService";
import { DeliveryStatus, DeliveryType, type Delivery } from "../types";

const makeStop = (
  id: string,
  type: DeliveryType,
  status: DeliveryStatus,
  pesoKg?: number,
): Delivery => ({
  id,
  recipient: `Cliente ${id}`,
  address: `Calle ${id}`,
  status,
  type,
  ...(pesoKg === undefined ? {} : { pesoKg }),
});

const makeRecord = (
  id: string,
  workDate: string,
  deliveries: Delivery[],
  kilometrosRecorridos = 50,
): BillingRecord => ({
  id: `rec-${id}`,
  user_id: "user-1",
  source_jornada_id: id,
  source_fingerprint: `fp-${id}`,
  work_date: workDate,
  source_closed_at: `${workDate}T18:00:00.000Z`,
  created_at: `${workDate}T18:01:00.000Z`,
  snapshot: {
    id,
    userId: "user-1",
    fingerprint: `fp-${id}`,
    fechaCierre: `${workDate}T18:00:00.000Z`,
    resumen: {
      totalStops: deliveries.length,
      completedStops: deliveries.filter(
        (stop) => stop.status === DeliveryStatus.COMPLETED,
      ).length,
      issueStops: 0,
      pendingStops: 0,
      deliveriesCount: deliveries.filter(
        (stop) => stop.type === DeliveryType.DELIVERY,
      ).length,
      pickupsCount: deliveries.filter(
        (stop) => stop.type === DeliveryType.PICKUP,
      ).length,
    },
    deliveries,
    sequence: deliveries.map((stop) => stop.id),
    kilometrajeInicial: 1000,
    kilometrajeFinal: 1000 + kilometrosRecorridos,
    kilometrosRecorridos,
  },
});

describe("billingPricing", () => {
  it("calculates day, week, and month bounds correctly", () => {
    expect(getPeriodBounds("day", "2026-12-06")).toEqual({
      start: "2026-12-06",
      end: "2026-12-06",
    });
    // 2026-12-06 es domingo: la semana lunes-domingo es 2026-11-30 .. 2026-12-06
    expect(getPeriodBounds("week", "2026-12-06")).toEqual({
      start: "2026-11-30",
      end: "2026-12-06",
    });
    expect(getPeriodBounds("month", "2026-12")).toEqual({
      start: "2026-12-01",
      end: "2026-12-31",
    });
  });

  it("handles bundle pricing by marking included concepts and excluding them from separate charge", () => {
    const record = makeRecord(
      "j1",
      "2026-12-06",
      [
        makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED, 10),
        makeStop("s2", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED, 5),
      ],
      40,
    );

    const config: PricingConfig = {
      dailyFixedRate: 0,
      minimumPerService: 0,
      concepts: [
        {
          id: "bundle-parada-combustible",
          label: "Parada con combustible incluido",
          mode: "bundle",
          metric: "completedStops",
          unitPrice: 12,
          enabled: true,
          includedConceptIds: ["km-extra"],
        },
        {
          id: "km-extra",
          label: "Kilómetros",
          mode: "unit",
          metric: "kilometers",
          unitPrice: 0.5,
          enabled: true,
        },
        {
          id: "total-guardia",
          label: "Disponibilidad",
          mode: "total",
          metric: "manual",
          unitPrice: 15,
          enabled: true,
        },
      ],
    };

    const result = buildProformaFromRecords([record], config, {
      periodType: "day",
      periodAnchor: "2026-12-06",
    });

    expect(result.days).toHaveLength(1);
    const [bundleLine, kmLine, totalLine] = result.days[0].lines;
    expect(bundleLine.subtotal).toBe(24);
    expect(kmLine.includedByBundleId).toBe("bundle-parada-combustible");
    expect(kmLine.subtotal).toBe(0);
    expect(totalLine.subtotal).toBe(15);
    expect(result.total).toBe(39);
  });

  it("applies minimumPerService per day (jornada), keeping dailyFixedRate separate", () => {
    const day1 = makeRecord(
      "d1",
      "2026-12-01",
      [makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED)],
      10,
    );
    const day2 = makeRecord(
      "d2",
      "2026-12-02",
      [
        makeStop("s2", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
        makeStop("s3", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
        makeStop("s4", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
        makeStop("s5", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
      ],
      20,
    );

    const config: PricingConfig = {
      dailyFixedRate: 30,
      minimumPerService: 25,
      concepts: [
        {
          id: "entregas",
          label: "Entregas realizadas",
          mode: "unit",
          metric: "deliveriesCompleted",
          unitPrice: 10,
          enabled: true,
        },
      ],
    };

    const result = buildProformaFromRecords([day1, day2], config, {
      periodType: "week",
      periodAnchor: "2026-12-02",
    });

    expect(result.recordCount).toBe(2);
    // Día 1: conceptos 10 < mínimo 25 => ajuste 15; fijo diario 30 => 55
    expect(result.days[0].conceptsSubtotal).toBe(10);
    expect(result.days[0].minimumAdjustment).toBe(15);
    expect(result.days[0].dailyFixedSubtotal).toBe(30);
    expect(result.days[0].dayTotal).toBe(55);

    // Día 2: conceptos 40 >= mínimo 25 => ajuste 0; fijo diario 30 => 70
    expect(result.days[1].conceptsSubtotal).toBe(40);
    expect(result.days[1].minimumAdjustment).toBe(0);
    expect(result.days[1].dailyFixedSubtotal).toBe(30);
    expect(result.days[1].dayTotal).toBe(70);

    expect(result.conceptsSubtotal).toBe(50);
    expect(result.minimumAdjustmentTotal).toBe(15);
    expect(result.dailyFixedTotal).toBe(60);
    expect(result.total).toBe(125);
  });

  it("supports manual nota, expedicion, quantity overrides, and supplements without mutating original records", () => {
    const record = makeRecord(
      "j-edit",
      "2026-12-06",
      [makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED)],
      25,
    );
    const snapshotBefore = JSON.stringify(record);

    const config: PricingConfig = {
      dailyFixedRate: 20,
      minimumPerService: 0,
      concepts: [
        {
          id: "entregas",
          label: "Entregas",
          mode: "unit",
          metric: "deliveriesCompleted",
          unitPrice: 5,
          enabled: true,
        },
        {
          id: "manual-nota",
          label: "Nota",
          mode: "unit",
          metric: "manual_nota",
          unitPrice: 3,
          enabled: true,
        },
        {
          id: "manual-expedicion",
          label: "Expedición",
          mode: "unit",
          metric: "manual_expedicion",
          unitPrice: 8,
          enabled: true,
        },
      ],
    };

    const result = buildProformaFromRecords([record], config, {
      periodType: "day",
      periodAnchor: "2026-12-06",
      overrides: {
        conceptQuantities: {
          entregas: 3,
          "manual-nota": 2,
          "manual-expedicion": 1,
        },
        supplements: [
          {
            id: "sup-1",
            description: "Espera en muelle",
            quantity: 2,
            unitPrice: 12.5,
          },
        ],
      },
    });

    expect(result.aggregatedLines[0].sourceQuantity).toBe(1);
    expect(result.aggregatedLines[0].effectiveQuantity).toBe(3);
    expect(result.aggregatedLines[0].subtotal).toBe(15);
    expect(result.aggregatedLines[1].effectiveQuantity).toBe(2);
    expect(result.aggregatedLines[1].subtotal).toBe(6);
    expect(result.aggregatedLines[2].effectiveQuantity).toBe(1);
    expect(result.aggregatedLines[2].subtotal).toBe(8);
    expect(result.supplementsTotal).toBe(25);
    expect(result.dailyFixedTotal).toBe(20);
    expect(result.total).toBe(74);
    expect(JSON.stringify(record)).toBe(snapshotBefore);
  });

  it("keeps weight_tiers mode extensible without failing", () => {
    const record = makeRecord("j-tier", "2026-12-06", [
      makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED, 30),
    ]);
    const config: PricingConfig = {
      dailyFixedRate: 0,
      minimumPerService: 0,
      concepts: [
        {
          id: "tiers",
          label: "Tramos kg",
          mode: "weight_tiers",
          metric: "deliveriesWeightKg",
          unitPrice: 0,
          enabled: true,
          weightTiers: [{ minKg: 0, maxKg: 50, price: 10 }],
        },
      ],
    };

    const result = buildProformaFromRecords([record], config, {
      periodType: "day",
      periodAnchor: "2026-12-06",
    });

    expect(result.total).toBe(0);
    expect(filterRecordsByPeriod([record], "month", "2026-12")).toHaveLength(1);
  });
});

describe("billingPricingStorage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("isolates saved pricing configs per userId and falls back safely on invalid JSON", () => {
    expect(loadPricingConfig(undefined)).toEqual(DEFAULT_PRICING_CONFIG);

    const customConfig: PricingConfig = {
      ...DEFAULT_PRICING_CONFIG,
      dailyFixedRate: 45,
      minimumPerService: 80,
    };
    expect(savePricingConfig("user-a", customConfig)).toBe(true);
    expect(loadPricingConfig("user-a").dailyFixedRate).toBe(45);
    expect(loadPricingConfig("user-b").dailyFixedRate).toBe(0);

    localStorage.setItem(
      "logiroute_billing_pricing_config_v1:user-a",
      "{corrupt",
    );
    expect(loadPricingConfig("user-a")).toEqual(DEFAULT_PRICING_CONFIG);
  });

  it("saves and loads proforma overrides per user and period", () => {
    expect(
      saveProformaOverrides("user-a", "day", "2026-12-06", {
        conceptQuantities: { "manual-nota": 4 },
        supplements: [
          { id: "s1", description: "Peaje", quantity: 1, unitPrice: 6.4 },
        ],
      }),
    ).toBe(true);

    expect(loadProformaOverrides("user-a", "day", "2026-12-06")).toEqual({
      conceptQuantities: { "manual-nota": 4 },
      supplements: [
        { id: "s1", description: "Peaje", quantity: 1, unitPrice: 6.4 },
      ],
    });
    expect(loadProformaOverrides("user-a", "day", "2026-12-07")).toEqual({});
    expect(loadProformaOverrides("user-b", "day", "2026-12-06")).toEqual({});
  });
});
