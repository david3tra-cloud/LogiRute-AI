import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AddDeCAToRoutesResult, DeCA } from "../types";

const TEST_USER_ID = "deca-bulk-routes-react-user";

const mocks = vi.hoisted(() => ({
  onAuthStateChange: vi.fn(),
  getCurrentUserId: vi.fn(),
  listUserDecas: vi.fn(),
  mapSupabaseDecaToLocal: vi.fn(),
  updateUserDeca: vi.fn(),
  insertUserDeca: vi.fn(),
  deleteUserDeca: vi.fn(),
  retryPendingDecaDeletes: vi.fn(),
  listUserEmpresasHabituales: vi.fn(),
  loadUserTransportistasWithTombstones: vi.fn(),
  unused: vi.fn(),
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    auth: { onAuthStateChange: mocks.onAuthStateChange },
  },
}));

vi.mock("../empresasHabitualesSupabaseService", () => ({
  deleteUserEmpresaHabitual: mocks.unused,
  getEmpresaRowByIdForUser: mocks.unused,
  insertUserEmpresaHabitual: mocks.unused,
  listUserEmpresasHabituales: mocks.listUserEmpresasHabituales,
  loadUserEmpresaHabitualForDeCA: mocks.unused,
  mapSupabaseEmpresaHabitualToLocal: mocks.unused,
  payloadMatchesEmpresaRow: mocks.unused,
  updateUserEmpresaHabitual: mocks.unused,
}));

vi.mock("../transportistasHabitualesSupabaseService", () => ({
  loadUserTransportistasWithTombstones:
    mocks.loadUserTransportistasWithTombstones,
  mapSupabaseTransportistaHabitualToLocal: mocks.unused,
  migrateUserTransportistasHabituales: mocks.unused,
  syncUserTransportistasHabituales: mocks.unused,
}));

vi.mock("../decaSupabaseService", () => ({
  getCurrentUserId: mocks.getCurrentUserId,
  calculateBlobSha256: mocks.unused,
  deleteUserDeca: mocks.deleteUserDeca,
  finalizeUserDecaEmission: mocks.unused,
  getOfficialDeCAPdfLocation: mocks.unused,
  getUserDecaById: mocks.unused,
  insertUserDeca: mocks.insertUserDeca,
  listUserDecas: mocks.listUserDecas,
  mapSupabaseDecaToLocal: mocks.mapSupabaseDecaToLocal,
  recordUserDecaEmissionFailure: mocks.unused,
  reserveUserDecaEmission: mocks.unused,
  uploadOfficialDeCAPdf: mocks.unused,
  updateUserDeca: mocks.updateUserDeca,
}));

vi.mock("../decaDeletionService", () => ({
  retryPendingDecaDeletes: mocks.retryPendingDecaDeletes,
  deleteDecaDocument: mocks.unused,
  processCompletedInFlightInsert: mocks.unused,
}));

vi.mock("../googleDriveService", () => ({
  DriveServiceError: class extends Error {},
  isGoogleDriveConfigured: () => false,
  loadGoogleIdentityServices: mocks.unused,
  requestDriveAccessToken: mocks.unused,
  uploadDeCAPdf: mocks.unused,
}));

vi.mock("../decaPdfService", () => ({
  generateDeCAPdf: mocks.unused,
  generateOfficialDeCAPdf: mocks.unused,
}));

vi.mock("../decaOcr", () => ({
  DACHSER_SIGNAL_LABELS: {},
  getImageDimensions: mocks.unused,
  recognizeDachserRegions: mocks.unused,
  detectDachserTemplateSignals: mocks.unused,
}));

vi.mock("../DestinatariosManager", () => ({ default: () => null }));
vi.mock("../TransportistasManager", () => ({ default: () => null }));

import DeCASection from "../DeCASection";

const makeDeCA = (
  id: string,
  estado: DeCA["estado"] = "EMITIDO",
): DeCA => ({
  id,
  fecha: "2026-01-01",
  cargador: "Cargador",
  transportista: "Transportista",
  destinatario: `Destinatario ${id}`,
  direccionDestino: "Calle 1",
  ciudadDestino: "Madrid",
  mercancia: "Mercancía",
  referenciaAlbaran: "",
  matriculaVehiculo: "",
  notas: "",
  estado,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const renderRouteList = async (
  decas: DeCA[],
  routedIds: Set<string>,
  onAddToRoutes: (deca: DeCA) => Promise<AddDeCAToRoutesResult>,
) => {
  mocks.listUserDecas.mockResolvedValue(
    decas.map((deca) => ({
      id: deca.id,
      user_id: TEST_USER_ID,
      deleted_at: null,
      __local: deca,
    })),
  );
  render(
    <DeCASection
      isDeCAInRoutes={(id) => routedIds.has(id)}
      onAddToRoutes={onAddToRoutes}
      sessionUserId={TEST_USER_ID}
      navSubView="list"
    />,
  );
  return screen.findByRole("button", { name: /Pasar a ruta/ });
};

const selectionCheckbox = (id: string) =>
  screen.getByTestId(`deca-select-${id}`) as HTMLInputElement;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.onAuthStateChange.mockReturnValue({
    data: { subscription: { unsubscribe: vi.fn() } },
  });
  mocks.getCurrentUserId.mockResolvedValue(TEST_USER_ID);
  mocks.listUserDecas.mockResolvedValue([]);
  mocks.mapSupabaseDecaToLocal.mockImplementation(
    (row: { __local: DeCA }) => row.__local,
  );
  mocks.retryPendingDecaDeletes.mockResolvedValue({
    completedIds: [],
    results: [],
  });
  mocks.listUserEmpresasHabituales.mockResolvedValue([]);
  mocks.loadUserTransportistasWithTombstones.mockResolvedValue({
    activeRows: [],
    deletedLocalIds: [],
  });
});

describe("DeCASection local storage", () => {
  const globalKey = "transport_app_decas";
  const userKey = `${globalKey}:${TEST_USER_ID}`;
  const remoteKey = "transport_app_decas_remote_ids_v1";
  const pendingKey = "transport_app_decas_pending_deletes_v1";
  const renderSection = (userId: string | null) =>
    render(
      <DeCASection
        isDeCAInRoutes={() => false}
        onAddToRoutes={vi.fn()}
        sessionUserId={userId}
        navSubView="list"
      />,
    );

  it("migrates and merges legacy data without duplicating IDs", async () => {
    const legacy = makeDeCA("legacy");
    const duplicate = { ...makeDeCA("duplicate"), notas: "Nota antigua" };
    const newer = {
      ...duplicate,
      destinatario: "Destinatario actualizado",
      updatedAt: "2026-02-01T00:00:00.000Z",
    };
    const scoped = makeDeCA("scoped");
    localStorage.setItem(globalKey, JSON.stringify([legacy, duplicate]));
    localStorage.setItem(userKey, JSON.stringify([newer, scoped]));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    renderSection(TEST_USER_ID);

    await screen.findByText("Destinatario legacy");
    expect(confirm).toHaveBeenCalledOnce();
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem(userKey) ?? "null") as DeCA[];
      expect(saved).toHaveLength(3);
      expect(saved.find((item) => item.id === "legacy")).toEqual(legacy);
      expect(saved.find((item) => item.id === "duplicate")).toEqual(newer);
      expect(saved.find((item) => item.id === "scoped")).toEqual(scoped);
      expect(localStorage.getItem(globalKey)).toBeNull();
    });
  });

  it("loads and persists the authenticated user's local data when the remote load fails", async () => {
    const local = makeDeCA("local");
    localStorage.setItem(userKey, JSON.stringify([local]));
    mocks.listUserDecas.mockRejectedValue(new Error("sin conexión"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    renderSection(TEST_USER_ID);

    await screen.findByText("Destinatario local");
    await screen.findByText(/No se han podido cargar tus DeCAs desde el servidor/);
    await waitFor(() => expect(JSON.parse(localStorage.getItem(userKey) ?? "null")).toEqual([local]));
    expect(localStorage.getItem(globalKey)).toBeNull();
  });

  it("does not read, migrate, or write DeCAs without a session", async () => {
    const legacy = JSON.stringify([makeDeCA("legacy")]);
    localStorage.setItem(globalKey, legacy);

    renderSection(null);

    await waitFor(() => expect(screen.queryByText("Cargando DeCAs...")).toBeNull());
    expect(screen.queryByText("Destinatario legacy")).toBeNull();
    expect(localStorage.getItem(globalKey)).toBe(legacy);
    expect(localStorage.getItem(userKey)).toBeNull();
    expect(mocks.listUserDecas).not.toHaveBeenCalled();
  });

  it("leaves legacy data untouched when the user declines ownership", async () => {
    const legacy = JSON.stringify([makeDeCA("legacy")]);
    localStorage.setItem(globalKey, legacy);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    renderSection(TEST_USER_ID);

    await waitFor(() => expect(mocks.listUserDecas).toHaveBeenCalled());
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.queryByText("Destinatario legacy")).toBeNull();
    expect(localStorage.getItem(globalKey)).toBe(legacy);
    expect(JSON.parse(localStorage.getItem(userKey) ?? "[]")).toEqual([]);
  });

  it("keeps the legacy data and blocks writes if migration cannot be verified", async () => {
    const legacy = JSON.stringify([makeDeCA("legacy")]);
    localStorage.setItem(globalKey, legacy);
    localStorage.setItem(remoteKey, JSON.stringify([{ id: "legacy", userId: TEST_USER_ID }]));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const getItem = Storage.prototype.getItem;
    let reads = 0;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (key) {
      if (key === userKey && ++reads === 3) return null;
      return getItem.call(this, key);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    renderSection(TEST_USER_ID);

    await screen.findByText(/No se pudieron cargar o guardar los DeCAs locales/);
    await waitFor(() => expect(screen.queryByText("Cargando DeCAs...")).toBeNull());
    expect(localStorage.getItem(globalKey)).toBe(legacy);
    expect(JSON.parse(getItem.call(localStorage, userKey) ?? "null")).toEqual(JSON.parse(legacy));
  });

  it("loads the new user's data without writing the previous user's data to it", async () => {
    const otherUser = "other-user";
    const otherKey = `${globalKey}:${otherUser}`;
    localStorage.setItem(userKey, JSON.stringify([makeDeCA("first")]));
    localStorage.setItem(otherKey, JSON.stringify([makeDeCA("second")]));
    const { rerender } = renderSection(TEST_USER_ID);
    await screen.findByText("Destinatario first");
    await waitFor(() => expect(mocks.listUserDecas).toHaveBeenCalled());
    mocks.getCurrentUserId.mockResolvedValue(otherUser);

    rerender(
      <DeCASection
        isDeCAInRoutes={() => false}
        onAddToRoutes={vi.fn()}
        sessionUserId={otherUser}
        navSubView="list"
      />,
    );

    await screen.findByText("Destinatario second");
    await waitFor(() => expect(JSON.parse(localStorage.getItem(otherKey) ?? "null")).toEqual([makeDeCA("second")]));
    expect(screen.queryByText("Destinatario first")).toBeNull();
    expect(JSON.parse(localStorage.getItem(userKey) ?? "null")).toEqual([makeDeCA("first")]);
  });

  it("removes purged known DeCAs but keeps unsynced and emitting documents", async () => {
    const purged = makeDeCA("purged");
    const draft = makeDeCA("purged-draft", "borrador");
    const local = makeDeCA("unsynced", "borrador");
    const emitting = makeDeCA("emitting", "EMITIENDO");
    localStorage.setItem(userKey, JSON.stringify([purged, draft, local, emitting]));
    localStorage.setItem(remoteKey, JSON.stringify(
      [purged, draft, emitting].map(({ id }) => ({ id, userId: TEST_USER_ID })),
    ));

    renderSection(TEST_USER_ID);

    await screen.findByText("Destinatario unsynced");
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem(userKey) ?? "null") as DeCA[];
      expect(saved.map(({ id }) => id)).toEqual(["unsynced", "emitting"]);
    });
    expect(screen.queryByText("Destinatario purged")).toBeNull();
    expect(screen.queryByText("Destinatario purged-draft")).toBeNull();
    expect(screen.getByText("Destinatario emitting")).toBeTruthy();
  });

  it("cleans purged pending deletes before retrying and preserves other users", async () => {
    const missing = { id: "purged", userId: TEST_USER_ID };
    const other = { id: "other", userId: "other-user" };
    localStorage.setItem(pendingKey, JSON.stringify([missing, other]));
    mocks.retryPendingDecaDeletes.mockImplementation(async () => {
      expect(JSON.parse(localStorage.getItem(pendingKey) ?? "null")).toEqual([other]);
      return { completedIds: [], results: [] };
    });

    renderSection(TEST_USER_ID);

    await waitFor(() => expect(mocks.retryPendingDecaDeletes).toHaveBeenCalledOnce());
    expect(mocks.listUserDecas.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.retryPendingDecaDeletes.mock.invocationCallOrder[0]);
    expect(JSON.parse(localStorage.getItem(pendingKey) ?? "null")).toEqual([other]);
  });

  it("does not reconcile or retry pending deletes when the listing fails", async () => {
    const local = makeDeCA("known");
    const pending = { id: "pending", userId: TEST_USER_ID };
    localStorage.setItem(userKey, JSON.stringify([local]));
    localStorage.setItem(remoteKey, JSON.stringify([{ id: local.id, userId: TEST_USER_ID }]));
    localStorage.setItem(pendingKey, JSON.stringify([pending]));
    mocks.listUserDecas.mockRejectedValue(new Error("sin conexión"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    renderSection(TEST_USER_ID);

    await screen.findByText(/No se han podido cargar tus DeCAs desde el servidor/);
    expect(screen.getByText("Destinatario known")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(pendingKey) ?? "null")).toEqual([pending]);
    expect(mocks.retryPendingDecaDeletes).not.toHaveBeenCalled();
  });

  it("does not reconcile missing IDs when the listing reaches 1000 rows", async () => {
    const local = makeDeCA("known");
    const pending = { id: "pending", userId: TEST_USER_ID };
    localStorage.setItem(userKey, JSON.stringify([local]));
    localStorage.setItem(remoteKey, JSON.stringify([{ id: local.id, userId: TEST_USER_ID }]));
    localStorage.setItem(pendingKey, JSON.stringify([pending]));
    mocks.listUserDecas.mockResolvedValue(Array.from({ length: 1000 }, () => ({
      id: "other-row",
      user_id: TEST_USER_ID,
      deleted_at: "2026-01-01",
    })));

    renderSection(TEST_USER_ID);

    await waitFor(() => expect(mocks.retryPendingDecaDeletes).toHaveBeenCalledOnce());
    expect(screen.getByText("Destinatario known")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(pendingKey) ?? "null")).toEqual([pending]);
  });

  it("reconciles at 999 rows, just below the limit", async () => {
    const local = makeDeCA("known");
    const pending = { id: "pending", userId: TEST_USER_ID };
    localStorage.setItem(userKey, JSON.stringify([local]));
    localStorage.setItem(remoteKey, JSON.stringify([{ id: local.id, userId: TEST_USER_ID }]));
    localStorage.setItem(pendingKey, JSON.stringify([pending]));
    mocks.listUserDecas.mockResolvedValue(Array.from({ length: 999 }, () => ({
      id: "other-row",
      user_id: TEST_USER_ID,
      deleted_at: "2026-01-01",
    })));

    renderSection(TEST_USER_ID);

    await waitFor(() => expect(mocks.retryPendingDecaDeletes).toHaveBeenCalledOnce());
    await waitFor(() => expect(JSON.parse(localStorage.getItem(userKey) ?? "null")).toEqual([]));
    expect(JSON.parse(localStorage.getItem(pendingKey) ?? "null")).toEqual([]);
  });

  it("keeps a pending delete when the row exists and soft delete returns false", async () => {
    const pending = { id: "pending", userId: TEST_USER_ID };
    const local = makeDeCA(pending.id);
    localStorage.setItem(userKey, JSON.stringify([local]));
    localStorage.setItem(remoteKey, JSON.stringify([pending]));
    localStorage.setItem(pendingKey, JSON.stringify([pending]));
    mocks.listUserDecas.mockResolvedValue([{
      id: local.id,
      user_id: TEST_USER_ID,
      deleted_at: null,
      __local: local,
    }]);
    mocks.deleteUserDeca.mockResolvedValue({ deleted: false });
    const actual = await vi.importActual<typeof import("../decaDeletionService")>(
      "../decaDeletionService",
    );
    mocks.retryPendingDecaDeletes.mockImplementation(actual.retryPendingDecaDeletes);

    renderSection(TEST_USER_ID);

    await waitFor(() => expect(mocks.deleteUserDeca).toHaveBeenCalledWith(pending.id));
    expect(JSON.parse(localStorage.getItem(pendingKey) ?? "null")).toEqual([pending]);
    expect(screen.queryByText("Destinatario pending")).toBeNull();
  });

  it("keeps a known ID while its insertion is in flight", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    localStorage.setItem(remoteKey, JSON.stringify([{ id, userId: TEST_USER_ID }]));
    vi.spyOn(crypto, "randomUUID").mockReturnValue(id);
    let resolveList!: (rows: unknown[]) => void;
    mocks.listUserDecas.mockImplementation(() => new Promise((resolve) => {
      resolveList = resolve;
    }));
    mocks.insertUserDeca.mockImplementation(() => new Promise(() => {}));

    render(
      <DeCASection
        isDeCAInRoutes={() => false}
        onAddToRoutes={vi.fn()}
        sessionUserId={TEST_USER_ID}
        navSubView="form"
      />,
    );
    const form = (await screen.findByRole("button", { name: "Guardar borrador" }))
      .closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    await waitFor(() => expect(mocks.insertUserDeca).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.listUserDecas).toHaveBeenCalled());
    await act(async () => resolveList([]));

    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem(userKey) ?? "null") as DeCA[];
      expect(saved.map((item) => item.id)).toContain(id);
    });
  });

  it("warns rather than recreating a draft purged while it is being edited", async () => {
    const draft = makeDeCA("draft", "borrador");
    const row = { id: draft.id, user_id: TEST_USER_ID, deleted_at: null, __local: draft };
    mocks.listUserDecas.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    mocks.updateUserDeca.mockResolvedValue(null);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});

    renderSection(TEST_USER_ID);
    fireEvent.click(await screen.findByRole("button", {
      name: "Abrir DeCA de Destinatario draft",
    }));
    fireEvent.click(await screen.findByRole("button", { name: "Editar DeCA" }));
    const form = screen.getByRole("button", { name: "Guardar cambios" }).closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);

    await waitFor(() => expect(alert).toHaveBeenCalledWith(
      "Esta DeCA superó los 15 días y se eliminó",
    ));
    expect(mocks.updateUserDeca).toHaveBeenCalledOnce();
    expect(mocks.insertUserDeca).not.toHaveBeenCalled();
    await waitFor(() => expect(JSON.parse(localStorage.getItem(userKey) ?? "null")).toEqual([]));
  });

  it("keeps an edited draft when a full listing cannot confirm its absence", async () => {
    const draft = makeDeCA("draft", "borrador");
    const row = { id: draft.id, user_id: TEST_USER_ID, deleted_at: null, __local: draft };
    mocks.listUserDecas.mockResolvedValueOnce([row]).mockResolvedValueOnce(
      Array.from({ length: 1000 }, () => ({
        id: "other-row",
        user_id: TEST_USER_ID,
        deleted_at: "2026-01-01",
      })),
    );
    mocks.updateUserDeca.mockResolvedValue(null);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});

    renderSection(TEST_USER_ID);
    fireEvent.click(await screen.findByRole("button", {
      name: "Abrir DeCA de Destinatario draft",
    }));
    fireEvent.click(await screen.findByRole("button", { name: "Editar DeCA" }));
    const form = screen.getByRole("button", { name: "Guardar cambios" }).closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);

    await waitFor(() => expect(alert).toHaveBeenCalledWith(
      "No se pudo confirmar el estado remoto del DeCA; se conservan los cambios locales.",
    ));
    expect(mocks.insertUserDeca).not.toHaveBeenCalled();
    expect(screen.getByText("Destinatario draft")).toBeTruthy();
  });

  it("does not turn an open editor into a new document when reconciliation removes it", async () => {
    const draft = makeDeCA("draft", "borrador");
    localStorage.setItem(userKey, JSON.stringify([draft]));
    localStorage.setItem(remoteKey, JSON.stringify([{ id: draft.id, userId: TEST_USER_ID }]));
    let resolveList!: (rows: unknown[]) => void;
    mocks.listUserDecas.mockImplementation(() => new Promise((resolve) => {
      resolveList = resolve;
    }));
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});

    render(
      <DeCASection
        isDeCAInRoutes={() => false}
        onAddToRoutes={vi.fn()}
        sessionUserId={TEST_USER_ID}
        navSubView="form"
        navSelectedId={draft.id}
      />,
    );
    await screen.findByRole("heading", { name: "Editar DeCA" });
    await waitFor(() => expect(mocks.listUserDecas).toHaveBeenCalled());
    await act(async () => resolveList([]));
    const form = screen.getByRole("button", { name: "Guardar cambios" }).closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);

    expect(alert).toHaveBeenCalledWith("Esta DeCA superó los 15 días y se eliminó");
    expect(mocks.insertUserDeca).not.toHaveBeenCalled();
    expect(mocks.updateUserDeca).not.toHaveBeenCalled();
  });
});

describe("DeCASection bulk route addition", () => {
  it("counts only selected emitted DeCAs that are not already routed", async () => {
    const routedIds = new Set(["already-routed"]);
    const decas = [
      makeDeCA("eligible-one"),
      makeDeCA("eligible-two"),
      makeDeCA("draft", "borrador"),
      makeDeCA("already-routed"),
      makeDeCA("emitting", "EMITIENDO"),
    ];
    const onAddToRoutes = vi.fn(async () => ({
      status: "added" as const,
      coordinatesAvailable: true,
    }));

    const routeButton = await renderRouteList(
      decas,
      routedIds,
      onAddToRoutes,
    );
    expect((routeButton as HTMLButtonElement).disabled).toBe(true);
    expect(routeButton.textContent).toContain("Pasar a ruta (0)");
    expect(selectionCheckbox("emitting").disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Seleccionar todo" }));

    expect((routeButton as HTMLButtonElement).disabled).toBe(false);
    expect(routeButton.textContent).toContain("Pasar a ruta (2)");
  });

  it("blocks incompatible actions, reports partial results, and retains only failures", async () => {
    const routedIds = new Set(["already-routed"]);
    const decas = [
      makeDeCA("added"),
      makeDeCA("without-coordinates"),
      makeDeCA("failed"),
      makeDeCA("draft", "borrador"),
      makeDeCA("already-routed"),
    ];
    let resolveFirst:
      | ((result: AddDeCAToRoutesResult) => void)
      | undefined;
    let failFirstAttempt = true;
    const onAddToRoutes = vi.fn(
      (deca: DeCA): Promise<AddDeCAToRoutesResult> => {
        if (deca.id === "added") {
          return new Promise((resolve) => {
            resolveFirst = (result) => {
              routedIds.add(deca.id);
              resolve(result);
            };
          });
        }
        if (deca.id === "without-coordinates") {
          routedIds.add(deca.id);
          return Promise.resolve({
            status: "added",
            coordinatesAvailable: false,
          });
        }
        if (deca.id === "failed" && failFirstAttempt) {
          failFirstAttempt = false;
          return Promise.reject(new Error("fallo temporal"));
        }
        routedIds.add(deca.id);
        return Promise.resolve({
          status: "added",
          coordinatesAvailable: true,
        });
      },
    );

    const routeButton = await renderRouteList(
      decas,
      routedIds,
      onAddToRoutes,
    );
    fireEvent.click(screen.getByRole("button", { name: "Seleccionar todo" }));
    expect(routeButton.textContent).toContain("Pasar a ruta (3)");
    fireEvent.click(routeButton);

    await waitFor(() => expect(onAddToRoutes).toHaveBeenCalledTimes(1));
    expect((routeButton as HTMLButtonElement).disabled).toBe(true);
    expect(routeButton.textContent).toContain("Pasando a ruta…");
    expect(
      screen.getByRole("button", { name: "Limpiar selección" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: /Emitir borradores seleccionados/ }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: /Eliminar seleccionados/ }),
    ).toHaveProperty("disabled", true);
    expect(selectionCheckbox("added").disabled).toBe(true);

    await act(async () => {
      resolveFirst?.({ status: "added", coordinatesAvailable: true });
    });

    expect(
      await screen.findByText("Añadidos: 2; omitidos: 2; errores: 1."),
    ).toBeTruthy();
    expect(
      screen.getByRole("alert"),
    ).toHaveProperty(
      "textContent",
      expect.stringContaining("without-coordinates se añadieron sin coordenadas"),
    );
    expect(screen.getByText("failed: fallo temporal")).toBeTruthy();
    expect(selectionCheckbox("added").checked).toBe(false);
    expect(selectionCheckbox("without-coordinates").checked).toBe(false);
    expect(selectionCheckbox("draft").checked).toBe(false);
    expect(selectionCheckbox("already-routed").checked).toBe(false);
    expect(selectionCheckbox("failed").checked).toBe(true);
    expect(routeButton.textContent).toContain("Pasar a ruta (1)");

    fireEvent.click(routeButton);
    await waitFor(() =>
      expect(
        screen.getByText("Añadidos: 1; omitidos: 0; errores: 0."),
      ).toBeTruthy(),
    );

    expect(onAddToRoutes.mock.calls.map(([deca]) => deca.id)).toEqual([
      "added",
      "without-coordinates",
      "failed",
      "failed",
    ]);
    expect(selectionCheckbox("failed").checked).toBe(false);
    expect(routedIds).toEqual(
      new Set(["already-routed", "added", "without-coordinates", "failed"]),
    );
  });
});
