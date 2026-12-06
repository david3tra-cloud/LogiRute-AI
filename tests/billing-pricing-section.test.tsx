import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import BillingPricingSection from "../BillingPricingSection";
import { savePricingConfig } from "../billingPricingStorage";
import { DEFAULT_PRICING_CONFIG } from "../billingPricing";
import type { BillingRecord } from "../billingSupabaseService";
import { DeliveryStatus, DeliveryType, type Delivery } from "../types";

const makeStop = (
  id: string,
  type: DeliveryType,
  status: DeliveryStatus,
): Delivery => ({
  id,
  recipient: `Destinatario ${id}`,
  address: `Calle ${id}`,
  status,
  type,
});

const makeRecord = (
  id: string,
  workDate: string,
  deliveries: Delivery[],
  kilometrosRecorridos = 40,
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
    kilometrajeInicial: 100,
    kilometrajeFinal: 100 + kilometrosRecorridos,
    kilometrosRecorridos,
  },
});

describe("BillingPricingSection", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("renders disabled CSV upload button and omits IVA, IRPF, emisor, cliente, and PDF button", () => {
    const { container } = render(
      <BillingPricingSection userId="user-1" records={[]} />,
    );

    const csvButton = screen.getByRole("button", {
      name: /Subir tarifa CSV/i,
    });
    expect(csvButton).toBeTruthy();
    expect((csvButton as HTMLButtonElement).disabled).toBe(true);
    expect(csvButton.getAttribute("aria-disabled")).toBe("true");
    expect(csvButton.textContent).toContain("Próximamente");

    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\b(IVA|IRPF|emisor|cliente|PDF)\b/i);
  });

  it("shows the empty period message when there are no records in the selected period", () => {
    render(<BillingPricingSection userId="user-1" records={[]} />);

    expect(
      screen.getByText(/No hay jornadas enviadas a Facturación en este periodo/i),
    ).toBeTruthy();
  });

  it("updates total when editing a quantity without mutating the source record", () => {
    savePricingConfig("user-1", {
      ...DEFAULT_PRICING_CONFIG,
      dailyFixedRate: 20,
      minimumPerService: 0,
      concepts: [
        {
          id: "deliveries-completed",
          label: "Entregas realizadas",
          mode: "unit",
          metric: "deliveriesCompleted",
          unitPrice: 10,
          enabled: true,
        },
      ],
    });

    const record = makeRecord("j1", "2026-12-06", [
      makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
    ]);
    const originalSnapshot = JSON.stringify(record);

    render(<BillingPricingSection userId="user-1" records={[record]} />);

    const qtyInput = screen.getByLabelText(
      "Cantidad para Entregas realizadas (2026-12-06)",
    ) as HTMLInputElement;
    expect(qtyInput.value).toBe("1");

    // 1 entrega * 10 € + 20 € fijo diario = 30,00 €
    expect(screen.getAllByText(/30,00\s*€/).length).toBeGreaterThan(0);

    fireEvent.change(qtyInput, { target: { value: "4" } });

    // 4 entregas * 10 € + 20 € fijo diario = 60,00 €
    expect(screen.getAllByText(/60,00\s*€/).length).toBeGreaterThan(0);
    expect(JSON.stringify(record)).toBe(originalSnapshot);
  });
});
