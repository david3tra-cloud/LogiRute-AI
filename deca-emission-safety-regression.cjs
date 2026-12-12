const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

function loadTsModule(relativePath, mocks = {}) {
  const source = fs.readFileSync(path.resolve(__dirname, relativePath), "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const moduleObj = { exports: {} };
  vm.runInNewContext(transpiled, {
    module: moduleObj,
    exports: moduleObj.exports,
    Blob,
    console,
    require: (id) => {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      throw new Error(`Dependencia inesperada: ${id}`);
    },
  });
  return moduleObj.exports;
}

const preparation = loadTsModule("decaEmissionPreparation.ts");
const { emitDeCA } = loadTsModule("decaEmissionWorkflow.ts", {
  "./decaEmissionPreparation": preparation,
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createBackend() {
  const row = {
    id: "deca-1",
    user_id: "user-1",
    estado: "BORRADOR",
    deleted_at: null,
    updated_at: "version-1",
    empresa_habitual_id: "company-1",
    cargador_nif: "B12345678",
    cargador: "Empresa",
    destinatario_nif: null,
    emission_request_id: null,
    emission_started_at: null,
    emission_error: null,
    emitted_at: null,
    pdf_path: null,
    pdf_public_url: null,
    pdf_version: null,
    pdf_sha256: null,
  };
  const storage = new Map();
  let reservations = 0;

  return {
    row,
    storage,
    get reservations() {
      return reservations;
    },
    read: async () => ({ ...row }),
    reserve: async () => {
      if (row.estado !== "BORRADOR") return null;
      reservations += 1;
      row.estado = "EMITIENDO";
      row.emission_request_id = `request-${reservations}`;
      row.emission_started_at = "2026-01-01T10:00:00.000Z";
      row.emission_error = null;
      return { ...row };
    },
    finalize: async (input) => {
      if (
        row.estado !== "EMITIENDO" ||
        row.emission_request_id !== input.emissionRequestId
      ) {
        return null;
      }
      Object.assign(row, {
        estado: "EMITIDO",
        emitted_at: input.emittedAt,
        pdf_path: input.location.path,
        pdf_public_url: input.location.publicUrl,
        pdf_version: 1,
        pdf_sha256: input.pdfSha256,
        emission_error: null,
      });
      return { ...row };
    },
    recordFailure: async (input) => {
      if (input.emissionRequestId) {
        if (
          row.estado !== "EMITIENDO" ||
          row.emission_request_id !== input.emissionRequestId
        ) {
          return null;
        }
      } else if (row.estado !== "BORRADOR") {
        return null;
      }
      row.emission_error = input.message;
      if (input.returnToDraft) {
        row.estado = "BORRADOR";
        row.emission_request_id = null;
        row.emission_started_at = null;
      }
      return { ...row };
    },
  };
}

function createDependencies(backend, options = {}) {
  const gate = new preparation.EmissionReservationGate();
  const hash = "a".repeat(64);
  return {
    expectedUserId: "user-1",
    gate,
    getCurrentUserId: async () => "user-1",
    readRemoteDeCA: backend.read,
    resolveCarrier: async () => ({ nombre: "Empresa" }),
    resolveRecipient: async () => undefined,
    validate: () => [],
    reserve: backend.reserve,
    getPdfLocation: async (decaId, emissionRequestId) => ({
      decaId,
      userId: "user-1",
      emissionRequestId,
      path: `user-1/${decaId}/v1-${emissionRequestId}.pdf`,
      publicUrl: `https://example.invalid/${decaId}/${emissionRequestId}.pdf`,
    }),
    generatePdf: async () => {
      if (options.generatePdf) await options.generatePdf();
      return { blob: new Blob(["PDF de prueba"]) };
    },
    calculateSha256: async () => hash,
    uploadPdf: async (location, blob) => {
      if (options.beforeUpload) await options.beforeUpload();
      if (backend.storage.has(location.path)) {
        return { alreadyExists: true, storedSha256: hash };
      }
      backend.storage.set(location.path, blob);
      if (options.afterUpload) await options.afterUpload();
      return { alreadyExists: false };
    },
    finalize: options.finalize ?? backend.finalize,
    recordFailure: backend.recordFailure,
    mapToLocal: (row) => row,
    isCurrent: (lease, userId) =>
      userId === "user-1" && gate.isCurrent(lease),
  };
}

test("doble clic en la misma instancia solo inicia una emisión", { timeout: 10000 }, async () => {
  const backend = createBackend();
  const started = deferred();
  const resume = deferred();
  const deps = createDependencies(backend, {
    generatePdf: async () => {
      started.resolve();
      await resume.promise;
    },
  });

  const first = emitDeCA(backend.row.id, deps);
  let second;
  try {
    await started.promise;
    second = await emitDeCA(backend.row.id, deps);
  } finally {
    resume.resolve();
  }
  const firstResult = await first;

  assert.equal(second.status, "pending");
  assert.equal(firstResult.status, "emitted");
  assert.equal(backend.reservations, 1);
  assert.equal(backend.storage.size, 1);
});

test("un fallo en otra pestaña no libera una reserva activa", { timeout: 10000 }, async () => {
  const backend = createBackend();
  const uploaded = deferred();
  const resume = deferred();
  const firstDeps = createDependencies(backend, {
    afterUpload: async () => {
      uploaded.resolve();
      await resume.promise;
    },
  });
  const secondDeps = createDependencies(backend, {
    beforeUpload: async () => {
      throw new Error("Fallo de red al subir desde la segunda pestaña");
    },
  });

  const first = emitDeCA(backend.row.id, firstDeps);
  let second;
  let stateAfterError;
  try {
    await uploaded.promise;
    second = await emitDeCA(backend.row.id, secondDeps);
    stateAfterError = backend.row.estado;
  } finally {
    resume.resolve();
  }
  const firstResult = await first;

  assert.equal(
    stateAfterError,
    "EMITIENDO",
    "la segunda pestaña no debe devolver a borrador la reserva compartida",
  );
  assert.equal(second.status, "pending");
  assert.equal(firstResult.status, "emitted");
  assert.equal(backend.reservations, 1);
  assert.equal(backend.storage.size, 1);
});

test("reintento tras respuesta de subida perdida conserva solicitud y PDF", async () => {
  const backend = createBackend();
  let firstUpload = true;
  const deps = createDependencies(backend, {
    afterUpload: async () => {
      if (firstUpload) {
        firstUpload = false;
        throw new Error("Respuesta de subida perdida");
      }
    },
  });

  const first = await emitDeCA(backend.row.id, deps);
  const stateAfterError = backend.row.estado;
  const requestAfterError = backend.row.emission_request_id;
  const retry = await emitDeCA(backend.row.id, deps);

  assert.equal(
    stateAfterError,
    "EMITIENDO",
    `una respuesta perdida no debe liberar la reserva; se observaron ${backend.reservations} reservas y ${backend.storage.size} PDFs`,
  );
  assert.equal(first.status, "pending");
  assert.equal(requestAfterError, "request-1");
  assert.equal(retry.status, "emitted");
  assert.equal(backend.row.emission_request_id, "request-1");
  assert.equal(backend.reservations, 1);
  assert.equal(backend.storage.size, 1);
});

test("error permanente conserva la reserva en EMITIENDO", async () => {
  const backend = createBackend();
  const deps = createDependencies(backend, {
    generatePdf: async () => {
      throw new Error("Error permanente de generación");
    },
  });

  const first = await emitDeCA(backend.row.id, deps);
  const stateAfterError = backend.row.estado;
  const retry = await emitDeCA(backend.row.id, deps);

  assert.equal(
    stateAfterError,
    "EMITIENDO",
    "un error permanente debe conservar la reserva para su resolución",
  );
  assert.equal(first.status, "pending");
  assert.equal(retry.status, "pending");
  assert.equal(backend.row.estado, "EMITIENDO");
  assert.equal(backend.row.emission_request_id, "request-1");
  assert.match(backend.row.emission_error, /Error permanente/);
  assert.equal(backend.reservations, 1);
});

test("muestra el motivo aunque no se pueda registrar el error", async () => {
  const backend = createBackend();
  const deps = createDependencies(backend, {
    generatePdf: async () => {
      throw new Error("Error permanente de generación");
    },
  });
  deps.recordFailure = async () => {
    throw new Error("No hay conexión");
  };

  const result = await emitDeCA(backend.row.id, deps);

  assert.equal(result.status, "pending");
  assert.match(result.message, /Error permanente de generación/);
  assert.match(result.message, /No se pudo guardar el error/);
  assert.equal(backend.row.estado, "EMITIENDO");
  assert.equal(backend.row.emission_request_id, "request-1");
});

test("no confirma otra solicitud que termina antes de generar el PDF", async () => {
  const backend = createBackend();
  backend.row.estado = "EMITIENDO";
  backend.row.emission_request_id = "request-1";
  backend.row.emission_started_at = "2026-01-01T10:00:00.000Z";
  const deps = createDependencies(backend);
  let reads = 0;
  deps.readRemoteDeCA = async () => {
    reads += 1;
    if (reads === 1) return { ...backend.row };
    return {
      ...backend.row,
      estado: "EMITIDO",
      emission_request_id: "request-other",
    };
  };

  const result = await emitDeCA(backend.row.id, deps);

  assert.equal(result.status, "pending");
  assert.equal(result.row.emission_request_id, "request-other");
  assert.equal(backend.storage.size, 0);
});

for (const [field, value] of [
  ["emission_request_id", "request-other"],
  ["emitted_at", "2026-01-02T10:00:00.000Z"],
  ["pdf_path", "user-1/deca-1/v1-other.pdf"],
  ["pdf_public_url", "https://example.invalid/other.pdf"],
  ["pdf_sha256", "b".repeat(64)],
  ["pdf_version", 2],
]) {
  test(`no confirma como propia una emisión con ${field} distinto`, async () => {
    const backend = createBackend();
    const deps = createDependencies(backend, {
      finalize: async (input) => {
        await backend.finalize(input);
        backend.row[field] = value;
        throw new Error("Respuesta de finalización perdida");
      },
    });

    const result = await emitDeCA(backend.row.id, deps);

    assert.ok(
      result.status !== "emitted",
      `una fila con ${field} distinto no debe confirmar este intento; estado recibido: ${result.status}`,
    );
    assert.equal(result.row.estado, "EMITIDO");
  });
}

test("confirma la emisión propia tras perder la respuesta de finalización", async () => {
  const backend = createBackend();
  const deps = createDependencies(backend, {
    finalize: async (input) => {
      await backend.finalize(input);
      throw new Error("Respuesta de finalización perdida");
    },
  });

  const result = await emitDeCA(backend.row.id, deps);

  assert.equal(result.status, "emitted");
  assert.equal(result.row.emission_request_id, "request-1");
  assert.equal(backend.reservations, 1);
  assert.equal(backend.storage.size, 1);
});
