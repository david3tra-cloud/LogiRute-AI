import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BillingPricingSection from "../BillingPricingSection";
import { DEFAULT_PRICING_CONFIG } from "../billingPricing";
import { savePricingConfig } from "../billingPricingStorage";
import type { BillingRecord } from "../billingSupabaseService";
import { DeliveryStatus, DeliveryType, type Delivery } from "../types";

const makeStop = (
  id: string,
  type: DeliveryType,
  status: DeliveryStatus,
  pesoKg?: number,
): Delivery => ({
  id,
  recipient: `Destinatario ${id}`,
  address: `Calle ${id}`,
  status,
  type,
  ...(pesoKg === undefined ? {} : { pesoKg }),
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
    vi.restoreAllMocks();
  });

  it("renders disabled CSV upload button, collapsed tariff by default, and omits IVA, IRPF, emisor, cliente, and PDF", () => {
    const { container } = render(
      <BillingPricingSection userId="user-1" records={[]} />,
    );

    const csvButton = screen.getByRole("button", {
      name: /Subir tarifa CSV/i,
    });
    expect((csvButton as HTMLButtonElement).disabled).toBe(true);
    expect(csvButton.getAttribute("aria-disabled")).toBe("true");
    expect(csvButton.textContent).toContain("Próximamente");

    const tariffToggle = screen.getByRole("button", {
      name: /Tarifa y conceptos/i,
    });
    expect(tariffToggle.getAttribute("aria-expanded")).toBe("false");

    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\b(IVA|IRPF|emisor|cliente|PDF)\b/i);
  });

  it("shows the empty period message when there are no records in the selected period", () => {
    render(<BillingPricingSection userId="user-1" records={[]} />);

    expect(
      screen.getByText(/No hay jornadas enviadas a Facturación en este periodo/i),
    ).toBeTruthy();
  });

  it("expands tariff sections independently, hides metric/price for percent mode, and confirms concept deletion", () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<BillingPricingSection userId="user-1" records={[]} />);

    fireEvent.click(
      screen.getByRole("button", { name: /Tarifa y conceptos/i }),
    );
    const dailyBtn = screen.getByRole("button", { name: /Fijo diario/i });
    const minBtn = screen.getByRole("button", {
      name: /Mínimo por servicio/i,
    });
    const conceptsBtn = screen.getByRole("button", { name: /^Conceptos \(\d+\)/ });

    expect(dailyBtn.getAttribute("aria-expanded")).toBe("false");
    expect(minBtn.getAttribute("aria-expanded")).toBe("false");
    expect(conceptsBtn.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(conceptsBtn);
    expect(conceptsBtn.getAttribute("aria-expanded")).toBe("true");

    const modeSelects = screen.getAllByLabelText("Modo") as HTMLSelectElement[];
    fireEvent.change(modeSelects[0], { target: { value: "percent" } });
    expect(screen.getByLabelText("Porcentaje (%)")).toBeTruthy();

    const deleteButtons = screen.getAllByRole("button", { name: "Eliminar" });
    fireEvent.click(deleteButtons[0]);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });

  it("displays 5-decimal unit price, persists edited quantities across period switches, excludes day, and clears period draft", () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);

    savePricingConfig("user-1", {
      ...DEFAULT_PRICING_CONFIG,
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
    });

    const record = makeRecord("j1", "2026-12-06", [
      makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED, 1000),
    ]);
    const originalSnapshot = JSON.stringify(record);

    render(<BillingPricingSection userId="user-1" records={[record]} />);

    expect(screen.getByText("0,0128 €")).toBeTruthy();
    expect(screen.getAllByText(/Combustible 7,33 %/).length).toBeGreaterThan(0);

    const qtyInput = screen.getByLabelText(
      "Cantidad para Kilos (2026-12-06)",
    ) as HTMLInputElement;
    expect(qtyInput.value).toBe("1000");

    fireEvent.change(qtyInput, { target: { value: "2000" } });
    expect(qtyInput.value).toBe("2000");

    // Cambiar de Día a Semana y Mes mantiene la cantidad editada
    fireEvent.click(screen.getByRole("button", { name: "Semana" }));
    expect(
      (
        screen.getByLabelText(
          "Cantidad para Kilos (2026-12-06)",
        ) as HTMLInputElement
      ).value,
    ).toBe("2000");

    fireEvent.click(screen.getByRole("button", { name: "Mes" }));
    expect(
      (
        screen.getByLabelText(
          "Cantidad para Kilos (2026-12-06)",
        ) as HTMLInputElement
      ).value,
    ).toBe("2000");

    // Excluir jornada deja el total en 0 y es reversible
    fireEvent.click(
      screen.getByRole("button", { name: "Excluir de la proforma" }),
    );
    expect(screen.getByText("Excluida de la proforma")).toBeTruthy();
    expect(screen.getAllByText(/0,00\s*€/).length).toBeGreaterThan(0);

    fireEvent.click(
      screen.getByRole("button", { name: "Incluir en la proforma" }),
    );
    expect(screen.queryByText("Excluida de la proforma")).toBeNull();

    // Borrar borrador del periodo restablece cantidades a Actividad (1000)
    fireEvent.click(
      screen.getByRole("button", { name: "Borrar borrador del periodo" }),
    );
    expect(
      (
        screen.getByLabelText(
          "Cantidad para Kilos (2026-12-06)",
        ) as HTMLInputElement
      ).value,
    ).toBe("1000");
    expect(JSON.stringify(record)).toBe(originalSnapshot);
  });
});
