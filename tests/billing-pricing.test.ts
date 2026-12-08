import { beforeEach, describe, expect, it } from "vitest";
import {
  buildProformaFromRecords,
  DAILY_FIXED_QUANTITY_KEY,
  DEFAULT_PRICING_CONFIG,
  extractRecordMetrics,
  filterRecordsByPeriod,
  getPeriodBounds,
  type PricingConfig,
} from "../billingPricing";
import {
  BILLING_PRICING_CONFIG_KEY,
  BILLING_RECORD_QUANTITIES_KEY,
  loadExcludedRecordIds,
  loadPeriodSupplements,
  loadPricingConfig,
  loadRecordQuantities,
  saveExcludedRecordIds,
  savePeriodSupplements,
  savePricingConfig,
  saveRecordQuantities,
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

const makeSyntheticStops = (
  dayTag: string,
  pickupKg: number,
  deliveryKg: number,
  pickupCount: number,
  deliveryCount: number,
): Delivery[] => {
  const stops: Delivery[] = [];
  for (let i = 0; i < pickupCount; i++) {
    stops.push(
      makeStop(
        `${dayTag}-p-${i}`,
        DeliveryType.PICKUP,
        DeliveryStatus.COMPLETED,
        i === 0 ? pickupKg : 0,
      ),
    );
  }
  for (let i = 0; i < deliveryCount; i++) {
    stops.push(
      makeStop(
        `${dayTag}-d-${i}`,
        DeliveryType.DELIVERY,
        DeliveryStatus.COMPLETED,
        i === 0 ? deliveryKg : 0,
      ),
    );
  }
  return stops;
};

describe("billingPricing", () => {
  it("counts only completed stops when the snapshot completion summary is absent", () => {
    const record = makeRecord("fallback", "2026-12-02", [
      makeStop("done-1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
      makeStop("done-2", DeliveryType.PICKUP, DeliveryStatus.COMPLETED),
      makeStop("pending", DeliveryType.DELIVERY, DeliveryStatus.PENDING),
    ]);
    delete record.snapshot.resumen.completedStops;
    const metrics = extractRecordMetrics(record);
    expect(metrics.completedStops).toBe(2);
    expect(metrics.totalStops).toBe(3);
  });

  it("applies fractional and zero daily fixed quantities to the day's percent base", () => {
    const record = makeRecord("fixed", "2026-12-02", []);
    const config: PricingConfig = {
      dailyFixedRate: 100,
      minimumPerService: 0,
      concepts: [{ id: "fuel", label: "Combustible", mode: "percent", metric: "manual", unitPrice: 0, percent: 10, enabled: true }],
    };
    const half = buildProformaFromRecords([record], config, {
      periodType: "day", periodAnchor: "2026-12-02",
      overrides: { conceptQuantities: { [`${record.id}::${DAILY_FIXED_QUANTITY_KEY}`]: 0.5 } },
    });
    expect(half.days[0].dailyFixedSubtotal).toBe(50);
    expect(half.days[0].percentLines[0].baseAmount).toBe(50);
    expect(half.days[0].percentSubtotal).toBe(5);
    const zero = buildProformaFromRecords([record], config, {
      periodType: "day", periodAnchor: "2026-12-02",
      overrides: { conceptQuantities: { [`${record.id}::${DAILY_FIXED_QUANTITY_KEY}`]: 0 } },
    });
    expect(zero.days[0].dailyFixedSubtotal).toBe(0);
  });

  it("calculates day, week, and month bounds correctly", () => {
    expect(getPeriodBounds("day", "2026-12-06")).toEqual({
      start: "2026-12-06",
      end: "2026-12-06",
    });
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
    expect(result.days[0].conceptsSubtotal).toBe(10);
    expect(result.days[0].minimumAdjustment).toBe(15);
    expect(result.days[0].dailyFixedSubtotal).toBe(30);
    expect(result.days[0].dayTotal).toBe(55);

    expect(result.days[1].conceptsSubtotal).toBe(40);
    expect(result.days[1].minimumAdjustment).toBe(0);
    expect(result.days[1].dailyFixedSubtotal).toBe(30);
    expect(result.days[1].dayTotal).toBe(70);

    expect(result.total).toBe(125);
  });

  it("calculates percent mode per day on (concepts + minimum + dailyFixed), excluding supplements and other percents", () => {
    const day1 = makeRecord("d1", "2026-12-01", [
      makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
    ]);
    const config: PricingConfig = {
      dailyFixedRate: 45,
      minimumPerService: 25,
      concepts: [
        {
          id: "entregas",
          label: "Entregas",
          mode: "unit",
          metric: "deliveriesCompleted",
          unitPrice: 10,
          enabled: true,
        },
        {
          id: "combustible",
          label: "Combustible",
          mode: "percent",
          metric: "manual",
          unitPrice: 0,
          percent: 10,
          enabled: true,
        },
        {
          id: "recargo",
          label: "Recargo extra",
          mode: "percent",
          metric: "manual",
          unitPrice: 0,
          percent: 5,
          enabled: true,
        },
      ],
    };

    // conceptos = 10, minimo = 25 -> ajuste = 15, fijo = 45 -> base = 70
    // combustible 10% de 70 = 7, recargo 5% de 70 = 3.50 (no sobre 77)
    // suplemento = 20 (no entra en base) -> total = 70 + 7 + 3.50 + 20 = 100.50
    const result = buildProformaFromRecords([day1], config, {
      periodType: "day",
      periodAnchor: "2026-12-01",
      overrides: {
        supplements: [
          { id: "sup-1", description: "Peaje", quantity: 1, unitPrice: 20 },
        ],
      },
    });

    expect(result.days[0].dayBase).toBe(70);
    expect(result.days[0].percentLines[0].subtotal).toBe(7);
    expect(result.days[0].percentLines[1].subtotal).toBe(3.5);
    expect(result.days[0].dayTotal).toBe(80.5);
    expect(result.percentTotal).toBe(10.5);
    expect(result.total).toBe(100.5);
  });

  it("returns 0 for percent mode when base is 0", () => {
    const day = makeRecord("d0", "2026-12-01", []);
    const config: PricingConfig = {
      dailyFixedRate: 0,
      minimumPerService: 0,
      concepts: [
        {
          id: "combustible",
          label: "Combustible",
          mode: "percent",
          metric: "manual",
          unitPrice: 0,
          percent: 7.33,
          enabled: true,
        },
      ],
    };

    const result = buildProformaFromRecords([day], config, {
      periodType: "day",
      periodAnchor: "2026-12-01",
    });

    expect(result.days[0].dayBase).toBe(0);
    expect(result.days[0].percentLines[0].subtotal).toBe(0);
    expect(result.total).toBe(0);
  });

  it("supports up to 5 decimals in unitPrice without premature rounding", () => {
    const day = makeRecord("d5", "2026-12-06", [
      makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED, 1000),
    ]);
    const config: PricingConfig = {
      dailyFixedRate: 0,
      minimumPerService: 0,
      concepts: [
        {
          id: "kilos",
          label: "Kilos",
          mode: "unit",
          metric: "totalWeightKg",
          unitPrice: 0.0128,
          enabled: true,
        },
      ],
    };

    const result = buildProformaFromRecords([day], config, {
      periodType: "day",
      periodAnchor: "2026-12-06",
    });

    expect(result.days[0].lines[0].unitPrice).toBe(0.0128);
    expect(result.days[0].lines[0].subtotal).toBe(12.8);
    expect(result.total).toBe(12.8);
  });

  it("excludes marked records from totals while keeping them in days", () => {
    const day1 = makeRecord("d1", "2026-12-01", [
      makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
    ]);
    const day2 = makeRecord("d2", "2026-12-02", [
      makeStop("s2", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
    ]);
    const config: PricingConfig = {
      dailyFixedRate: 45,
      minimumPerService: 0,
      concepts: [
        {
          id: "paradas",
          label: "Paradas",
          mode: "unit",
          metric: "completedStops",
          unitPrice: 5,
          enabled: true,
        },
      ],
    };

    const result = buildProformaFromRecords([day1, day2], config, {
      periodType: "week",
      periodAnchor: "2026-12-02",
      overrides: {
        excludedRecordIds: ["rec-d1"],
      },
    });

    expect(result.recordCount).toBe(2);
    expect(result.activeRecordCount).toBe(1);
    expect(result.days[0].excluded).toBe(true);
    expect(result.days[0].dayTotal).toBe(0);
    expect(result.days[1].excluded).toBe(false);
    expect(result.days[1].dayTotal).toBe(50);
    expect(result.total).toBe(50);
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
          "rec-j-edit::entregas": 3,
          "rec-j-edit::manual-nota": 2,
          "rec-j-edit::manual-expedicion": 1,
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

  it("matches real November self-invoice data within 0.02 EUR per day and 0.10 EUR total", () => {
    const novemberRows: ReadonlyArray<
      [string, number, number, number, number, number]
    > = [
      ["2026-11-09", 907, 220, 6, 10, 146.56],
      ["2026-11-10", 199, 417, 4, 9, 124.01],
      ["2026-11-12", 1248, 3505, 4, 20, 237.76],
      ["2026-11-13", 1744, 414, 6, 8, 150.37],
      ["2026-11-16", 1992, 993, 3, 21, 213.47],
      ["2026-11-17", 1139, 1108, 7, 27, 255.06],
      ["2026-11-18", 1144, 1480, 7, 24, 244.72],
      ["2026-11-19", 1545, 687, 7, 17, 203.12],
      ["2026-11-20", 1516, 836, 4, 13, 168.56],
      ["2026-11-23", 2154, 634, 3, 16, 184.9],
      ["2026-11-24", 1854, 1252, 6, 19, 220.31],
      ["2026-11-25", 1106, 1153, 5, 22, 219.02],
      ["2026-11-26", 1620, 1035, 7, 18, 214.1],
      ["2026-11-27", 1550, 747, 6, 16, 193.67],
      ["2026-11-30", 1605, 596, 6, 23, 228.56],
    ];

    const records = novemberRows.map(
      ([workDate, pickupKg, deliveryKg, pickupCount, deliveryCount]) =>
        makeRecord(
          workDate,
          workDate,
          makeSyntheticStops(
            workDate,
            pickupKg,
            deliveryKg,
            pickupCount,
            deliveryCount,
          ),
        ),
    );

    const config: PricingConfig = {
      dailyFixedRate: 45,
      minimumPerService: 0,
      concepts: [
        {
          id: "paradas",
          label: "Paradas",
          mode: "unit",
          metric: "completedStops",
          unitPrice: 4.82,
          enabled: true,
        },
        {
          id: "kilos",
          label: "Kilos",
          mode: "unit",
          metric: "totalWeightKg",
          unitPrice: 0.0128,
          enabled: true,
        },
        {
          id: "combustible",
          label: "Combustible",
          mode: "percent",
          metric: "manual",
          unitPrice: 0,
          percent: 7.33,
          enabled: true,
        },
      ],
    };

    const result = buildProformaFromRecords(records, config, {
      periodType: "month",
      periodAnchor: "2026-11",
    });

    expect(result.days).toHaveLength(novemberRows.length);
    novemberRows.forEach(([, , , , , expectedDayTotal], index) => {
      expect(
        Math.abs(result.days[index].dayTotal - expectedDayTotal),
      ).toBeLessThanOrEqual(0.02);
    });
    expect(Math.abs(result.total - 3004.19)).toBeLessThanOrEqual(0.1);
  });
});

describe("billingPricingStorage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("preserves 5-decimal unit prices and loads legacy tariffs without percent field", () => {
    const legacyConfig = {
      dailyFixedRate: 45,
      minimumPerService: 0,
      concepts: [
        {
          id: "kilos",
          label: "Kilos",
          mode: "unit",
          metric: "totalWeightKg",
          unitPrice: 0.0128,
          enabled: true,
        },
      ],
    };

    localStorage.setItem(
      `${BILLING_PRICING_CONFIG_KEY}:user-a`,
      JSON.stringify(legacyConfig),
    );
    const loaded = loadPricingConfig("user-a");
    expect(loaded.concepts[0].unitPrice).toBe(0.0128);
    expect(loaded.concepts[0].percent).toBeUndefined();

    expect(
      savePricingConfig("user-a", {
        ...DEFAULT_PRICING_CONFIG,
        concepts: [
          {
            id: "kilos",
            label: "Kilos",
            mode: "unit",
            metric: "totalWeightKg",
            unitPrice: 0.0128,
            enabled: true,
          },
        ],
      }),
    ).toBe(true);
    expect(loadPricingConfig("user-a").concepts[0].unitPrice).toBe(0.0128);
  });

  it("isolates pricing configs per user and falls back to defaults for corrupted JSON", () => {
    expect(
      savePricingConfig("user-a", {
        ...DEFAULT_PRICING_CONFIG,
        dailyFixedRate: 45,
        minimumPerService: 80,
      }),
    ).toBe(true);
    expect(loadPricingConfig("user-a").dailyFixedRate).toBe(45);
    expect(loadPricingConfig("user-a").minimumPerService).toBe(80);
    expect(loadPricingConfig("user-b")).toEqual(DEFAULT_PRICING_CONFIG);

    localStorage.setItem(`${BILLING_PRICING_CONFIG_KEY}:user-a`, "{bad-json");
    expect(loadPricingConfig("user-a")).toEqual(DEFAULT_PRICING_CONFIG);
  });

  it("stores record quantities and exclusions per user, and supplements per period, ignoring invalid data", () => {
    expect(
      saveRecordQuantities("user-a", { "rec-1::entregas": 5 }),
    ).toBe(true);
    expect(loadRecordQuantities("user-a")).toEqual({ "rec-1::entregas": 5 });
    expect(loadRecordQuantities("user-b")).toEqual({});

    expect(saveExcludedRecordIds("user-a", ["rec-1"])).toBe(true);
    expect(loadExcludedRecordIds("user-a")).toEqual(["rec-1"]);
    expect(loadExcludedRecordIds("user-b")).toEqual([]);

    expect(
      savePeriodSupplements("user-a", "day", "2026-12-06", [
        { id: "s1", description: "Peaje", quantity: 1, unitPrice: 6.4 },
      ]),
    ).toBe(true);
    expect(loadPeriodSupplements("user-a", "day", "2026-12-06")).toHaveLength(
      1,
    );
    expect(loadPeriodSupplements("user-a", "day", "2026-12-07")).toEqual([]);

    localStorage.setItem(
      `${BILLING_RECORD_QUANTITIES_KEY}:user-a`,
      "{bad-json",
    );
    expect(loadRecordQuantities("user-a")).toEqual({});
  });
});
