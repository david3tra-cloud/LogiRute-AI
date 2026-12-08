import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BillingPricingSection from "../BillingPricingSection";
import { DEFAULT_PRICING_CONFIG } from "../billingPricing";
import { savePricingConfig } from "../billingPricingStorage";
import {
  createBillingPricingRemote,
  type BillingPricingRemote,
} from "../billingPricingSupabaseService";
import { getLocalSyncUpdatedAt } from "../billingPricingStorage";
import type { BillingRecord } from "../billingSupabaseService";
import type { SupabaseClient } from "@supabase/supabase-js";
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

  it("renders disabled CSV and PDF buttons, collapsed tariff by default, and omits invoice details", () => {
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
    expect(text).not.toMatch(/\b(IVA|IRPF|emisor|cliente)\b/i);
    expect((screen.getByRole("button", { name: "Descargar PDF del periodo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the empty period message when there are no records in the selected period", () => {
    render(<BillingPricingSection userId="user-1" records={[]} />);

    expect(
      screen.getByText(/No hay jornadas enviadas a Facturación en este periodo/i),
    ).toBeTruthy();
  });

  it("hydrates an empty local tariff from the real remote row without upserting it", async () => {
    expect(localStorage.length).toBe(0);
    const remoteConfig = {
      ...DEFAULT_PRICING_CONFIG,
      dailyFixedRate: 68,
      minimumPerService: 93,
    };
    const configQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { config: remoteConfig, updated_at: "2026-12-08T10:00:00Z" },
        error: null,
      }),
      upsert: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({
        data: { config: remoteConfig, updated_at: "2026-12-08T10:00:00Z" },
        error: null,
      }),
    };
    const draftQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      upsert: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    const client = {
      from: vi.fn((table: string) => table === "billing_pricing_configs" ? configQuery : draftQuery),
    } as unknown as SupabaseClient;
    const remote = createBillingPricingRemote(client);

    render(<BillingPricingSection userId="user-1" records={[]} remote={remote} />);
    await waitFor(() => expect(getLocalSyncUpdatedAt("user-1", "config")).toBe("2026-12-08T10:00:00Z"));

    fireEvent.click(screen.getByRole("button", { name: /Tarifa y conceptos/ }));
    fireEvent.click(screen.getByRole("button", { name: /Fijo diario/ }));
    expect((screen.getByLabelText(/Fijo diario/) as HTMLInputElement).value).toBe("68");
    expect(configQuery.upsert).not.toHaveBeenCalled();
  });

  it("waits for the first remote read before uploading a local edit", async () => {
    let resolveConfig!: (row: { value: typeof DEFAULT_PRICING_CONFIG; updatedAt: string } | null) => void;
    const configResponse = new Promise<{ value: typeof DEFAULT_PRICING_CONFIG; updatedAt: string } | null>((resolve) => {
      resolveConfig = resolve;
    });
    const saveConfig = vi.fn(async (_userId: string, value: unknown) => ({
      value,
      updatedAt: "2026-12-08T10:00:00Z",
    }));
    const remote: BillingPricingRemote = {
      loadConfig: vi.fn(() => configResponse),
      saveConfig,
      loadDraft: async () => null,
      saveDraft: async (_userId, _type, _key, value) => ({
        value,
        updatedAt: "2026-12-08T10:00:00Z",
      }),
    };
    const view = render(<BillingPricingSection userId="user-1" records={[]} />);
    fireEvent.click(screen.getByRole("button", { name: /Tarifa y conceptos/ }));
    fireEvent.click(screen.getByRole("button", { name: /Fijo diario/ }));
    fireEvent.change(screen.getByLabelText(/Fijo diario/) as HTMLInputElement, { target: { value: "31" } });

    view.rerender(<BillingPricingSection userId="user-1" records={[]} remote={remote} />);
    await waitFor(() => expect(remote.loadConfig).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 550));
    expect(saveConfig).not.toHaveBeenCalled();

    resolveConfig(null);
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(1));
    expect(saveConfig.mock.calls[0][1]).toMatchObject({ dailyFixedRate: 31 });
  });

  it("does not upload the default tariff when remote and local storage are empty", async () => {
    const saveConfig = vi.fn(async (_userId: string, value: unknown) => ({
      value,
      updatedAt: "2026-12-08T10:00:00Z",
    }));
    const remote: BillingPricingRemote = {
      loadConfig: async () => null,
      saveConfig,
      loadDraft: async () => null,
      saveDraft: async (_userId, _type, _key, value) => ({
        value,
        updatedAt: "2026-12-08T10:00:00Z",
      }),
    };

    render(<BillingPricingSection userId="user-1" records={[]} remote={remote} />);
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(saveConfig).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it("keeps local data and shows a notice when the remote billing tables are missing", async () => {
    savePricingConfig("user-1", { ...DEFAULT_PRICING_CONFIG, dailyFixedRate: 45 });
    const remote: BillingPricingRemote = {
      loadConfig: async () => { throw { code: "42P01", message: "relation does not exist" }; },
      saveConfig: async (_userId, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" }),
      loadDraft: async () => { throw { code: "42P01", message: "relation does not exist" }; },
      saveDraft: async (_userId, _type, _key, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" }),
    };
    render(<BillingPricingSection userId="user-1" records={[]} remote={remote} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Se conservan los datos locales/));
    expect(screen.getByText(/No hay jornadas enviadas/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Tarifa y conceptos/ }));
    fireEvent.click(screen.getByRole("button", { name: /Fijo diario/ }));
    expect((screen.getByLabelText(/Fijo diario/ ) as HTMLInputElement).value).toBe("45");
  });

  it("does not replace a local edit with a late remote draft response", async () => {
    let resolveDraft!: (value: { value: { recordQuantities: Record<string, number>; excludedRecordIds: string[]; supplements: unknown[] }; updatedAt: string } | null) => void;
    const draftResponse = new Promise((resolve) => { resolveDraft = resolve; });
    const remote: BillingPricingRemote = {
      loadConfig: async () => null,
      saveConfig: async (_userId, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" }),
      loadDraft: async () => draftResponse,
      saveDraft: async (_userId, _type, _key, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" }),
    };
    const record = makeRecord("late", "2026-12-02", [
      makeStop("stop-late", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
    ]);
    render(<BillingPricingSection userId="user-1" records={[record]} remote={remote} />);
    const localInput = screen.getByLabelText("Cantidad para Entregas realizadas (2026-12-02)") as HTMLInputElement;
    fireEvent.change(localInput, { target: { value: "7" } });
    resolveDraft({ value: { recordQuantities: { "rec-late::deliveries-completed": 2 }, excludedRecordIds: [], supplements: [] }, updatedAt: "2026-12-08T10:00:00Z" });
    await waitFor(() => expect(localInput.value).toBe("7"));
  });

  it("migrates a local tariff once when no remote tariff exists", async () => {
    savePricingConfig("user-1", { ...DEFAULT_PRICING_CONFIG, dailyFixedRate: 45 });
    const saveConfig = vi.fn(async (_userId: string, value: unknown) => ({ value, updatedAt: "2026-12-01T10:00:00Z" }));
    const remote: BillingPricingRemote = {
      loadConfig: async () => null,
      saveConfig,
      loadDraft: async () => null,
      saveDraft: async (_userId, _type, _key, value) => ({ value, updatedAt: "2026-12-01T10:00:00Z" }),
    };
    render(<BillingPricingSection userId="user-1" records={[]} remote={remote} />);
    await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(1));
    expect(saveConfig.mock.calls[0][1]).toMatchObject({ dailyFixedRate: 45 });
  });

  it("records the server updated_at after a remote migration save", async () => {
    savePricingConfig("user-1", { ...DEFAULT_PRICING_CONFIG, dailyFixedRate: 45 });
    const serverUpdatedAt = "2026-12-01T10:15:30.000Z";
    const remote: BillingPricingRemote = {
      loadConfig: async () => null,
      saveConfig: async (_userId, value) => ({ value, updatedAt: serverUpdatedAt }),
      loadDraft: async () => null,
      saveDraft: async (_userId, _type, _key, value) => ({ value, updatedAt: serverUpdatedAt }),
    };
    render(<BillingPricingSection userId="user-1" records={[]} remote={remote} />);
    await waitFor(() => expect(getLocalSyncUpdatedAt("user-1", "config")).toBe(serverUpdatedAt));
  });

  it("records the server updated_at after a debounced draft save", async () => {
    const serverUpdatedAt = "2099-12-31T23:59:59.000Z";
    const remote: BillingPricingRemote = {
      loadConfig: async () => ({ value: DEFAULT_PRICING_CONFIG, updatedAt: "2026-12-01T00:00:00Z" }),
      saveConfig: async (_userId, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" }),
      loadDraft: async () => null,
      saveDraft: async (_userId, _type, _key, value) => ({ value, updatedAt: serverUpdatedAt }),
    };
    const record = makeRecord("server-time", "2026-12-02", [
      makeStop("stop-server-time", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
    ]);
    render(<BillingPricingSection userId="user-1" records={[record]} remote={remote} />);
    await waitFor(() => expect(getLocalSyncUpdatedAt("user-1", "config")).toBe("2026-12-01T00:00:00Z"));
    fireEvent.change(screen.getByLabelText("Cantidad para Entregas realizadas (2026-12-02)"), { target: { value: "6" } });
    await waitFor(() => expect(getLocalSyncUpdatedAt("user-1", "draft:day:2026-12-02")).toBe(serverUpdatedAt));
  });

  it("flushes a pending draft save when changing periods", async () => {
    const remote: BillingPricingRemote = {
      loadConfig: async () => ({ value: DEFAULT_PRICING_CONFIG, updatedAt: "2026-12-01T00:00:00Z" }),
      saveConfig: async (_userId, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" }),
      loadDraft: async () => null,
      saveDraft: vi.fn(async (_userId, _type, _key, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" })),
    };
    const record = makeRecord("flush", "2026-12-02", [
      makeStop("stop-flush", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
    ]);
    render(<BillingPricingSection userId="user-1" records={[record]} remote={remote} />);
    await waitFor(() => expect(getLocalSyncUpdatedAt("user-1", "config")).toBe("2026-12-01T00:00:00Z"));
    await waitFor(() => expect(screen.getByLabelText("Cantidad para Entregas realizadas (2026-12-02)")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Cantidad para Entregas realizadas (2026-12-02)"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Semana" }));
    await waitFor(() => expect(remote.saveDraft).toHaveBeenCalledWith(
      "user-1", "day", "2026-12-02", expect.objectContaining({ recordQuantities: { "rec-flush::deliveries-completed": 9 } }),
    ));
  });

  it("flushes a pending draft save when unmounting", async () => {
    const remote: BillingPricingRemote = {
      loadConfig: async () => ({ value: DEFAULT_PRICING_CONFIG, updatedAt: "2026-12-01T00:00:00Z" }),
      saveConfig: async (_userId, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" }),
      loadDraft: async () => null,
      saveDraft: vi.fn(async (_userId, _type, _key, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" })),
    };
    const record = makeRecord("unmount", "2026-12-02", [
      makeStop("stop-unmount", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
    ]);
    const view = render(<BillingPricingSection userId="user-1" records={[record]} remote={remote} />);
    await waitFor(() => expect(getLocalSyncUpdatedAt("user-1", "config")).toBe("2026-12-01T00:00:00Z"));
    fireEvent.change(screen.getByLabelText("Cantidad para Entregas realizadas (2026-12-02)"), { target: { value: "8" } });
    view.unmount();
    await waitFor(() => expect(remote.saveDraft).toHaveBeenCalledWith(
      "user-1", "day", "2026-12-02", expect.objectContaining({ recordQuantities: { "rec-unmount::deliveries-completed": 8 } }),
    ));
  });

  it("skips Supabase synchronization when userId is undefined", async () => {
    const remote: BillingPricingRemote = {
      loadConfig: vi.fn(async () => null),
      saveConfig: vi.fn(async (_userId, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" })),
      loadDraft: vi.fn(async () => null),
      saveDraft: vi.fn(async (_userId, _type, _key, value) => ({ value, updatedAt: "2026-12-01T00:00:00Z" })),
    };
    render(<BillingPricingSection records={[]} remote={remote} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(remote.loadConfig).not.toHaveBeenCalled();
    expect(remote.loadDraft).not.toHaveBeenCalled();
    expect(remote.saveConfig).not.toHaveBeenCalled();
    expect(remote.saveDraft).not.toHaveBeenCalled();
  });

  it("collapses multiple days by default and supports per-day and bulk expansion with alternating colors", () => {
    const records = [
      makeRecord("j1", "2026-12-02", [
        makeStop("s1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
      ]),
      makeRecord("j2", "2026-12-03", [
        makeStop("s2", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
      ]),
    ];
    const { container } = render(
      <BillingPricingSection userId="user-1" records={records} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Semana" }));
    const dayHeaders = screen.getAllByRole("button", { name: /Jornada del/ });
    expect(dayHeaders).toHaveLength(2);
    dayHeaders.forEach((header) => {
      expect(header.getAttribute("aria-expanded")).toBe("false");
      expect(header.textContent).toMatch(/Total d.*0,00/);
    });

    fireEvent.click(dayHeaders[0]);
    expect(dayHeaders[0].getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByLabelText("Cantidad para Entregas realizadas (2026-12-02)"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Expandir todo" }));
    expect(
      screen.getAllByRole("button", { name: /Jornada del/ }).every(
        (header) => header.getAttribute("aria-expanded") === "true",
      ),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Contraer todo" }));
    expect(
      screen.getAllByRole("button", { name: /Jornada del/ }).every(
        (header) => header.getAttribute("aria-expanded") === "false",
      ),
    ).toBe(true);

    const cards = container.querySelectorAll("article");
    expect(cards[0].className).toContain("bg-blue-50");
    expect(cards[1].className).toContain("bg-white");
  });

  it("edits and restores daily fixed quantity per jornada across period switches", () => {
    const record = makeRecord("fixed-day", "2026-12-02", []);
    savePricingConfig("user-1", { ...DEFAULT_PRICING_CONFIG, dailyFixedRate: 45 });
    render(<BillingPricingSection userId="user-1" records={[record]} />);
    const field = screen.getByLabelText("Fijo diario (días) (2026-12-02)") as HTMLInputElement;
    expect(field.value).toBe("1");
    fireEvent.change(field, { target: { value: "0.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Semana" }));
    expect((screen.getByLabelText("Fijo diario (días) (2026-12-02)") as HTMLInputElement).value).toBe("0.5");
    fireEvent.click(screen.getByRole("button", { name: "Mes" }));
    expect((screen.getByLabelText("Fijo diario (días) (2026-12-02)") as HTMLInputElement).value).toBe("0.5");
    fireEvent.click(screen.getByRole("button", { name: "Restablecer día" }));
    expect((screen.getByLabelText("Fijo diario (días) (2026-12-02)") as HTMLInputElement).value).toBe("1");
  });

  it("defaults an unconfigured daily fixed quantity to one and disables its field", () => {
    render(
      <BillingPricingSection
        userId="user-1"
        records={[makeRecord("no-rate", "2026-12-02", [])]}
      />,
    );
    const field = screen.getByLabelText("Fijo diario (días) (2026-12-02)") as HTMLInputElement;
    expect(field.value).toBe("1");
    expect(field.disabled).toBe(true);
    expect(screen.getByText("No hay fijo diario configurado en la tarifa")).toBeTruthy();
  });

  it("migrates saved totalStops pricing to completedStops when loading the tariff", () => {
    const record = makeRecord("migrated", "2026-12-02", [
      makeStop("done-1", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
      makeStop("done-2", DeliveryType.DELIVERY, DeliveryStatus.COMPLETED),
      makeStop("pending", DeliveryType.DELIVERY, DeliveryStatus.PENDING),
    ]);
    savePricingConfig("user-1", {
      ...DEFAULT_PRICING_CONFIG,
      concepts: [{ id: "legacy-stops", label: "Paradas", mode: "unit", metric: "totalStops", unitPrice: 3, enabled: true }],
    });
    render(<BillingPricingSection userId="user-1" records={[record]} />);
    expect(screen.getByLabelText("Cantidad para Paradas (2026-12-02)")).toBeTruthy();
    expect(screen.getByText("Actividad: 2")).toBeTruthy();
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
      screen.getByRole("button", { name: "Eliminar de la proforma" }),
    );
    expect(screen.getByText("Eliminada de la proforma")).toBeTruthy();
    expect(screen.getAllByText(/0,00\s*€/).length).toBeGreaterThan(0);

    fireEvent.click(
      screen.getByRole("button", { name: "Volver a incluir" }),
    );
    expect(screen.queryByText("Eliminada de la proforma")).toBeNull();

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
