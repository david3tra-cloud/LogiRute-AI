import { describe, expect, it } from "vitest";
import {
  buildProformaFromRecords,
  DEFAULT_PRICING_CONFIG,
  type PricingConfig,
} from "../billingPricing";
import {
  buildProformaDocumentModel,
  getProformaPdfFilename,
} from "../billingProformaDocument";
import type { BillingRecord } from "../billingSupabaseService";
import { DeliveryStatus, DeliveryType, type Delivery } from "../types";

const makeRecord = (id: string, workDate: string): BillingRecord => {
  const deliveries: Delivery[] = [{
    id: `stop-${id}`,
    recipient: `Destino ${id}`,
    address: `Calle ${id}`,
    type: DeliveryType.DELIVERY,
    status: DeliveryStatus.COMPLETED,
  }];
  return {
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
      resumen: { totalStops: 1, completedStops: 1, issueStops: 0, pendingStops: 0, deliveriesCount: 1, pickupsCount: 0 },
      deliveries,
      sequence: deliveries.map((stop) => stop.id),
      kilometrajeInicial: 0,
      kilometrajeFinal: 5,
      kilometrosRecorridos: 5,
    },
  };
};

const calculate = (
  records: BillingRecord[],
  config: PricingConfig = DEFAULT_PRICING_CONFIG,
  overrides?: Parameters<typeof buildProformaFromRecords>[2]["overrides"],
) => buildProformaFromRecords(records, config, {
  periodType: "week",
  periodAnchor: "2026-12-02",
  overrides,
});

describe("proforma document model", () => {
  it("omits deleted days and reports their count", () => {
    const result = calculate(
      [makeRecord("a", "2026-12-01"), makeRecord("b", "2026-12-02")],
      DEFAULT_PRICING_CONFIG,
      { excludedRecordIds: ["rec-a"] },
    );
    const model = buildProformaDocumentModel(result, 0, "2026-12-08");
    expect(model.days.map((day) => day.recordId)).toEqual(["rec-b"]);
    expect(model.excludedDayCount).toBe(1);
    expect(model.generatedAt).toBe("2026-12-08");
  });

  it("reads multiple included days and preserves a half-day fixed rate", () => {
    const config: PricingConfig = {
      dailyFixedRate: 100,
      minimumPerService: 0,
      concepts: [{ id: "stops", label: "Paradas", mode: "unit", metric: "completedStops", unitPrice: 2, enabled: true }],
    };
    const result = buildProformaFromRecords(
      [makeRecord("a", "2026-12-01"), makeRecord("b", "2026-12-02")],
      config,
      {
        periodType: "week",
        periodAnchor: "2026-12-02",
        overrides: { conceptQuantities: { "rec-a::__daily_fixed__": 0.5 } },
      },
    );
    const model = buildProformaDocumentModel(result, 100, "2026-12-08");
    expect(model.days).toHaveLength(2);
    expect(model.days[0].dailyFixedDays).toBe(0.5);
    expect(model.days[0].dailyFixedSubtotal).toBe(50);
  });

  it("models empty periods with no days and a zero total", () => {
    const result = calculate([]);
    const model = buildProformaDocumentModel(result, 0, "2026-12-08");
    expect(model.days).toEqual([]);
    expect(model.total).toBe(0);
  });

  it("builds filenames for each period and one jornada", () => {
    expect(getProformaPdfFilename("day", "2026-12-08", "2026-12-08")).toBe("proforma-interna-2026-12-08.pdf");
    expect(getProformaPdfFilename("week", "2026-12-07", "2026-12-09")).toBe("proforma-interna-2026-12-07-semana.pdf");
    expect(getProformaPdfFilename("month", "2026-12-01", "2026-12")).toBe("proforma-interna-2026-12.pdf");
    expect(getProformaPdfFilename("day", "2026-12-08", "2026-12-08", "2026-12-08")).toBe("proforma-interna-2026-12-08-jornada.pdf");
  });
});
