const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const ts = require("typescript");

// Carga módulos TypeScript transpilados en un contexto aislado
function loadTsModule(relativePath, customMocks = {}) {
  const filePath = path.resolve(process.cwd(), relativePath);
  const code = fs.readFileSync(filePath, "utf8");
  const transpiled = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  const moduleObj = { exports: {} };
  const ctx = vm.createContext({
    module: moduleObj,
    exports: moduleObj.exports,
    require: (id) => {
      if (customMocks[id]) return customMocks[id];
      if (id === "./destinatariosService") return loadTsModule("destinatariosService.ts", customMocks);
      if (id === "./types") return {};
      if (id === "./lib/supabase") {
        return {
          supabase: {
            auth: { getUser: async () => ({ data: { user: { id: "test-user-id" } }, error: null }) },
            from: () => ({ select: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [], error: null }) }) }) }),
            storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: "https://example.com/v1.pdf" } }) }) }
          },
          supabaseStorageUrl: "https://example.com/storage/v1"
        };
      }
      if (id === "./empresasHabitualesSupabaseService") {
        return {
          loadUserEmpresaHabitualForDeCA: async () => undefined
        };
      }
      return require(id);
    },
    console,
    Date,
    Math,
    String,
    Number,
    Set,
    Map,
    Array,
    Object,
    RegExp,
    globalThis,
  });

  vm.runInContext(transpiled, ctx);
  return moduleObj.exports;
}

const decaCsvService = loadTsModule("decaCsvService.ts");
const decaCsvIdentity = loadTsModule("decaCsvIdentity.ts");
const decaSupabaseService = loadTsModule("decaSupabaseService.ts");

const { previewDecasCsv, decaTemplateCsv, DECA_CSV_HEADERS, REQUIRED_DECA_CSV_HEADERS, OPTIONAL_DECA_CSV_HEADERS } = decaCsvService;
const {
  decaCsvIdentityProfileSnapshotKey,
  revalidateDeCACsvIdentityGroups,
  resolveDeCACsvIdentityGroups,
  resolveDeCACsvRows,
} = decaCsvIdentity;
const { mapSupabaseDecaToLocal } = decaSupabaseService;

console.log("Iniciando pruebas de regresión para importación CSV de DeCAs...\n");

// 1. CSV Antiguo de 7 columnas
{
  const oldCsv = [
    "fecha;cargador;destinatario;ciudad_destino;mercancia;bultos;peso_kg",
    "2026-10-10;Cargador Antiguo S.L.;Cliente 1 S.A.;Madrid;Palets;10;500.25",
  ].join("\r\n");

  const preview = previewDecasCsv(oldCsv);
  assert.equal(preview.headerError, undefined, "CSV antiguo no debe tener error de cabecera");
  assert.equal(preview.detectedRows, 1, "Debe detectar 1 fila");
  assert.equal(preview.rows.length, 1, "Debe procesar 1 fila");
  assert.equal(preview.rows[0].reason, undefined, "La fila antigua debe ser válida");

  const deca = preview.rows[0].deca;
  assert.ok(deca, "Debe generar un objeto DeCA");
  assert.equal(deca.fecha, "2026-10-10");
  assert.equal(deca.cargador, "Cargador Antiguo S.L.");
  assert.equal(deca.destinatario, "Cliente 1 S.A.");
  assert.equal(deca.ciudadDestino, "Madrid");
  assert.equal(deca.mercancia, "Palets");
  assert.equal(deca.numeroBultos, "10");
  assert.equal(deca.pesoKg, "500.25");
  // Los 4 campos nuevos deben inicializarse como cadenas vacías sin fallar
  assert.equal(deca.direccionDestino, "");
  assert.equal(deca.transportista, "");
  assert.equal(deca.matriculaVehiculo, "");
  assert.equal(deca.referenciaAlbaran, "");
  console.log("PASS 1: CSV antiguo de 7 columnas compatible y funcional.");
}

// 2. CSV Nuevo con las 11 columnas completas
{
  const newCsv = [
    "fecha;cargador;destinatario;direccion_destino;ciudad_destino;mercancia;bultos;peso_kg;transportista;matricula;referencia_albaran",
    "2026-10-15;Logística Express;Distribuciones Norte;Avda. Industria 45;Zaragoza;Electrodomésticos;8;420.0;Transportes Sur S.L.;5678-CD;ALB-2026-999",
  ].join("\r\n");

  const preview = previewDecasCsv(newCsv);
  assert.equal(preview.headerError, undefined);
  assert.equal(preview.rows.length, 1);
  const deca = preview.rows[0].deca;
  assert.ok(deca);
  assert.equal(deca.fecha, "2026-10-15");
  assert.equal(deca.cargador, "Logística Express");
  assert.equal(deca.destinatario, "Distribuciones Norte");
  assert.equal(deca.direccionDestino, "Avda. Industria 45");
  assert.equal(deca.ciudadDestino, "Zaragoza");
  assert.notEqual(deca.direccionDestino, deca.ciudadDestino, "Dirección y ciudad deben mantenerse separadas");
  assert.equal(deca.mercancia, "Electrodomésticos");
  assert.equal(deca.numeroBultos, "8");
  assert.equal(deca.pesoKg, "420");
  assert.equal(deca.transportista, "Transportes Sur S.L.");
  assert.equal(deca.matriculaVehiculo, "5678-CD");
  assert.equal(deca.referenciaAlbaran, "ALB-2026-999");
  console.log("PASS 2: CSV nuevo con los cuatro campos mapeados y dirección/ciudad separadas.");
}

// 3. Dos albaranes diferentes para el mismo cliente y fecha
{
  const multipleAlbaranesCsv = [
    "fecha;cargador;destinatario;ciudad_destino;mercancia;bultos;peso_kg;referencia_albaran",
    "2026-10-20;Mismo Cargador;Mismo Destinatario;Valencia;Cajas;2;50;ALB-001",
    "2026-10-20;Mismo Cargador;Mismo Destinatario;Valencia;Cajas;3;75;ALB-002",
  ].join("\r\n");

  const preview = previewDecasCsv(multipleAlbaranesCsv);
  assert.equal(preview.detectedRows, 2);
  assert.equal(preview.rows.length, 2);
  assert.equal(preview.rows[0].reason, undefined, "Primer albarán válido");
  assert.equal(preview.rows[1].reason, undefined, "Segundo albarán válido y no descartado");
  assert.notEqual(preview.rows[0].deca.id, preview.rows[1].deca.id, "Cada DeCA debe tener un ID único");
  assert.equal(preview.rows[0].deca.referenciaAlbaran, "ALB-001");
  assert.equal(preview.rows[1].deca.referenciaAlbaran, "ALB-002");
  console.log("PASS 3: Dos albaranes diferentes para el mismo cliente y fecha no se bloquean ni fusionan.");
}

// 4. Dos filas idénticas: ambas deben conservarse con IDs distintos
{
  const identicalRowsCsv = [
    "fecha;cargador;destinatario;ciudad_destino;mercancia;bultos;peso_kg;referencia_albaran",
    "2026-10-22;Cargador A;Destinatario B;Sevilla;Paquetería;1;10;ALB-SAME",
    "2026-10-22;Cargador A;Destinatario B;Sevilla;Paquetería;1;10;ALB-SAME",
  ].join("\r\n");

  const preview = previewDecasCsv(identicalRowsCsv);
  assert.equal(preview.detectedRows, 2);
  assert.equal(preview.rows.length, 2);
  assert.equal(preview.rows[0].reason, undefined);
  assert.equal(preview.rows[1].reason, undefined);
  assert.ok(preview.rows[0].deca?.id);
  assert.ok(preview.rows[1].deca?.id);
  assert.notEqual(preview.rows[0].deca.id, preview.rows[1].deca.id, "Dos filas idénticas deben recibir IDs distintos");
  console.log("PASS 4: Dos filas idénticas se conservan como DeCAs independientes con IDs distintos.");
}

// 5. Coincidencia con un DeCA existente: no debe bloquear la fila
{
  const existingDecas = [
    {
      id: "existing-uuid-1",
      fecha: "2026-10-25",
      cargador: "Empresa Repetida",
      destinatario: "Cliente Repetido",
      direccionDestino: "",
      ciudadDestino: "Bilbao",
      mercancia: "Hierro",
      numeroBultos: "5",
      pesoKg: "200",
      referenciaAlbaran: "ALB-EXISTING",
      matriculaVehiculo: "",
      transportista: "",
      notas: "",
      estado: "borrador",
      createdAt: "2026-10-25T00:00:00Z",
      updatedAt: "2026-10-25T00:00:00Z",
    },
  ];

  const matchingCsv = [
    "fecha;cargador;destinatario;ciudad_destino;mercancia;bultos;peso_kg;referencia_albaran",
    "2026-10-25;Empresa Repetida;Cliente Repetido;Bilbao;Hierro;5;200;ALB-EXISTING",
  ].join("\r\n");

  const preview = previewDecasCsv(matchingCsv, existingDecas);
  assert.equal(preview.detectedRows, 1);
  assert.equal(preview.rows.length, 1);
  assert.equal(preview.rows[0].reason, undefined, "La coincidencia con un DeCA existente no debe bloquear la fila");
  assert.notEqual(preview.rows[0].deca.id, "existing-uuid-1", "Debe generarse un nuevo ID independiente");
  console.log("PASS 5: Coincidencia con un DeCA existente no bloquea ni omite la fila.");
}

// 6. Referencias y matrículas con ceros iniciales
{
  const leadingZerosCsv = [
    "fecha;cargador;destinatario;ciudad_destino;mercancia;bultos;peso_kg;matricula;referencia_albaran",
    "2026-10-25;Cargador Zero;Destino Zero;Alicante;Tuberías;4;120;0042-XYZ;0008451",
  ].join("\r\n");

  const preview = previewDecasCsv(leadingZerosCsv);
  assert.equal(preview.rows.length, 1);
  const deca = preview.rows[0].deca;
  assert.ok(deca);
  assert.equal(deca.matriculaVehiculo, "0042-XYZ", "Matrícula debe conservar los ceros iniciales");
  assert.equal(deca.referenciaAlbaran, "0008451", "Referencia de albarán debe conservar los ceros iniciales como string");
  console.log("PASS 6: Matrículas y referencias con ceros iniciales conservadas intactas como string.");
}

// 7. Generación y lectura de la propia plantilla CSV
{
  const template = decaTemplateCsv();
  assert.ok(template.startsWith("\uFEFF"), "La plantilla debe comenzar con BOM UTF-8");

  const preview = previewDecasCsv(template);
  assert.equal(preview.headerError, undefined, "La plantilla debe tener todas las cabeceras requeridas");
  assert.equal(preview.detectedRows, 1, "La plantilla contiene 1 fila de ejemplo");
  assert.equal(preview.rows.length, 1, "Debe interpretar la fila de ejemplo");
  assert.equal(preview.rows[0].reason, undefined, "La fila de ejemplo debe ser válida");

  const deca = preview.rows[0].deca;
  assert.ok(deca);
  assert.equal(deca.fecha, "2026-10-04");
  assert.equal(deca.cargador, "Empresa Ejemplo S.L.");
  assert.equal(deca.destinatario, "Cliente Ejemplo S.L.");
  assert.equal(deca.direccionDestino, "Calle Mayor 12");
  assert.equal(deca.ciudadDestino, "Valencia");
  assert.equal(deca.transportista, "Transportes Rápidos S.A.");
  assert.equal(deca.matriculaVehiculo, "1234-BBB");
  assert.equal(deca.referenciaAlbaran, "ALB-2026-001");
  console.log("PASS 7: Generación y lectura cíclica de la plantilla CSV superada.");
}

// 8. Verificación del mapeo hasta el modelo de base de datos Supabase
{
  const localDeca = {
    id: "uuid-test-mapping",
    fecha: "2026-10-25",
    cargador: "Empresa Remitente",
    transportista: "Transportes Integrales",
    destinatario: "Receptor Final",
    direccionDestino: "Polígono Industrial Nave 3",
    ciudadDestino: "Castellón",
    mercancia: "Bobinas",
    numeroBultos: "6",
    pesoKg: "850.5",
    referenciaAlbaran: "009988",
    destinatarioCodigoPostal: "08001",
    destinatarioPais: "ES",
    matriculaVehiculo: "0011-JKL",
    notas: "Prueba mapeo",
    estado: "borrador",
    createdAt: "2026-10-25T12:00:00Z",
    updatedAt: "2026-10-25T12:00:00Z",
  };

  // Simulación del contrato de inserción en tabla 'decas' de Supabase
  const supabaseRowSimulated = {
    id: localDeca.id,
    user_id: "user-123",
    deleted_at: null,
    estado: "BORRADOR",
    fecha: localDeca.fecha,
    empresa_habitual_id: null,
    cargador: localDeca.cargador,
    cargador_nif: null,
    destinatario: localDeca.destinatario,
    destinatario_nif: null,
    destinatario_codigo_postal: localDeca.destinatarioCodigoPostal,
    destinatario_pais: localDeca.destinatarioPais,
    transportista: localDeca.transportista,
    transportista_nif: null,
    transportista_direccion: null,
    transportista_ciudad: null,
    transportista_codigo_postal: null,
    transportista_provincia: null,
    transportista_pais: null,
    transportista_telefono: null,
    transportista_email: null,
    transportista_notas: null,
    mercancia: localDeca.mercancia,
    bultos: 6,
    peso_bruto: 850.5,
    matricula: localDeca.matriculaVehiculo,
    origen: null,
    destino: localDeca.direccionDestino,
    ciudad_destino: localDeca.ciudadDestino,
    referencia_albaran: localDeca.referenciaAlbaran,
    observaciones: localDeca.notas,
    created_at: localDeca.createdAt,
    updated_at: localDeca.updatedAt,
    emitted_at: null,
    pdf_path: null,
    pdf_public_url: null,
    pdf_version: null,
    pdf_sha256: null,
    emission_request_id: null,
    emission_started_at: null,
  };

  // Mapeo inverso de la fila Supabase a modelo local
  const mappedBack = mapSupabaseDecaToLocal(supabaseRowSimulated);
  assert.equal(mappedBack.direccionDestino, localDeca.direccionDestino);
  assert.equal(mappedBack.ciudadDestino, localDeca.ciudadDestino);
  assert.equal(mappedBack.destinatarioCodigoPostal, localDeca.destinatarioCodigoPostal);
  assert.equal(mappedBack.destinatarioPais, localDeca.destinatarioPais);
  {
    const optionalDraftCsv = [
      "fecha;cargador;destinatario;ciudad_destino;mercancia",
      "2026-10-30;Cargador;Destino;Valencia;Cajas",
    ].join("\r\n");
    const optionalDraft = previewDecasCsv(optionalDraftCsv).rows[0].deca;
    assert.ok(optionalDraft);
    assert.equal(optionalDraft.numeroBultos, undefined);
    assert.equal(optionalDraft.pesoKg, undefined);
    assert.equal(optionalDraft.destinatarioCodigoPostal, undefined);
    assert.equal(optionalDraft.destinatarioPais, undefined);
    console.log("PASS 9: CP, país, bultos y peso pueden omitirse en un borrador CSV.");

    const valuesCsv = [
      "fecha;cargador;destinatario;ciudad_destino;mercancia;bultos;peso_kg;destinatario_codigo_postal;destinatario_pais",
      "2026-10-30;Cargador;Destino;Valencia;Cajas;0;0;46001;ES",
    ].join("\r\n");
    const values = previewDecasCsv(valuesCsv).rows[0].deca;
    assert.equal(values.numeroBultos, "0");
    assert.equal(values.pesoKg, "0");
    assert.equal(values.destinatarioCodigoPostal, "46001");
    assert.equal(values.destinatarioPais, "ES");
    console.log("PASS 10: los valores cero y los datos explícitos del destinatario se conservan.");

    const invalidMeasuresCsv = [
      "fecha;cargador;destinatario;ciudad_destino;mercancia;bultos;peso_kg",
      "2026-10-30;Cargador;Destino;Valencia;Cajas;bad;bad",
    ].join("\r\n");
    assert.match(previewDecasCsv(invalidMeasuresCsv).rows[0].reason, /bultos/);
    console.log("PASS 11: valores informados inválidos de bultos/peso se rechazan.");
  }
  assert.equal(mappedBack.transportista, localDeca.transportista);
  assert.equal(mappedBack.matriculaVehiculo, localDeca.matriculaVehiculo);
  assert.equal(mappedBack.referenciaAlbaran, localDeca.referenciaAlbaran);
  console.log("PASS 8: Mapeo bidireccional DeCA <-> Supabase DecaRow verificado para todos los nuevos campos.");
}

// 12. Identidades opcionales y resolución por grupo con fichas completas
void (async () => {
  const identityCsv = [
    "fecha;cargador;cargador_id;cargador_nif;destinatario;ciudad_destino;mercancia;transportista;transportista_id;transportista_nif",
    "2026-10-30;Cargador Ágil;loader-1;L-111;Destino 1;Valencia;Cajas;Transporte Norte;carrier-1;T-111",
    "2026-10-31;CARGADOR AGIL;loader-1;L-111;Destino 2;Madrid;Palets;Transporte Norte;carrier-1;T-111",
  ].join("\r\n");
  const preview = previewDecasCsv(identityCsv);
  assert.equal(preview.headerError, undefined);
  assert.equal(preview.rows[0].deca.cargadorId, "loader-1");
  assert.equal(preview.rows[0].deca.transportistaNif, "T-111");

  const company = {
    id: "loader-1",
    nombre: "Cargador Ágil",
    nif: "L-111",
    direccion: "Calle Uno 1",
    ciudad: "Valencia",
    codigoPostal: "46001",
  };
  const carrier = {
    id: "carrier-1",
    nombre: "Transporte Norte",
    nif: "T-111",
    direccion: "Avenida Dos 2",
    ciudad: "Madrid",
    codigoPostal: "28001",
    provincia: "Madrid",
    pais: "España",
    telefono: "600000001",
    email: "info@example.test",
    notas: "Ficha completa",
  };
  const groups = resolveDeCACsvIdentityGroups(preview, [company], [carrier]);
  assert.equal(groups.length, 2, "Las identidades repetidas se agrupan.");
  assert.ok(groups.every((group) => group.status === "resolved"));
  const resolvedRows = resolveDeCACsvRows(preview, groups);
  assert.equal(resolvedRows.length, 2);
  assert.equal(resolvedRows[0].cargadorId, company.id);
  assert.equal(resolvedRows[0].cargadorNif, company.nif);
  assert.equal(resolvedRows[1].cargadorNif, company.nif);
  assert.equal(resolvedRows[0].transportistaId, carrier.id);
  assert.equal(resolvedRows[0].transportistaNif, carrier.nif);
  assert.equal(resolvedRows[0].transportistaDireccion, carrier.direccion);
  assert.equal(resolvedRows[0].transportistaCiudad, carrier.ciudad);
  assert.equal(resolvedRows[0].transportistaCodigoPostal, carrier.codigoPostal);
  assert.equal(resolvedRows[0].transportistaProvincia, carrier.provincia);
  assert.equal(resolvedRows[0].transportistaPais, carrier.pais);
  assert.equal(resolvedRows[0].transportistaTelefono, carrier.telefono);
  assert.equal(resolvedRows[1].transportistaEmail, carrier.email);
  assert.equal(resolvedRows[1].transportistaNotas, carrier.notas);
  console.log("PASS 12: una resolución por grupo completa las filas con ficha e identificación.");

  const currentTemplatePreview = previewDecasCsv(decaTemplateCsv());
  const currentTemplateGroups = resolveDeCACsvIdentityGroups(
    currentTemplatePreview,
    [{
      ...company,
      id: "template-loader",
      nombre: "Empresa Ejemplo S.L.",
      nif: "E-111",
    }],
    [{
      ...carrier,
      id: "template-carrier",
      nombre: "Transportes Rápidos S.A.",
      nif: "TR-111",
    }],
  );
  const currentTemplateRows = resolveDeCACsvRows(
    currentTemplatePreview,
    currentTemplateGroups,
  );
  assert.equal(currentTemplateRows.length, 1);
  assert.equal(currentTemplateRows[0].cargadorId, "template-loader");
  assert.equal(currentTemplateRows[0].transportistaId, "template-carrier");
  assert.ok(!DECA_CSV_HEADERS.includes("cargador_id"));
  assert.ok(!DECA_CSV_HEADERS.includes("transportista_id"));
  console.log("PASS 13: la plantilla CSV actual no cambia y se resuelve por nombre único.");

  const ambiguousPreview = previewDecasCsv(
    [
      "fecha;cargador;destinatario;ciudad_destino;mercancia;transportista",
      "2026-10-30;Cargador;Destino;Valencia;Cajas;Transporte",
    ].join("\r\n"),
  );
  const duplicateCarriers = [
    { ...carrier, id: "carrier-a", nombre: "Transporte" },
    { ...carrier, id: "carrier-b", nombre: "Transporte", nif: "T-222" },
  ];
  const ambiguousGroups = resolveDeCACsvIdentityGroups(
    ambiguousPreview,
    [{ ...company, nombre: "Cargador" }],
    duplicateCarriers,
  );
  const ambiguousGroup = ambiguousGroups.find(
    (group) => group.role === "transportista",
  );
  assert.equal(ambiguousGroup.status, "ambiguous");
  assert.equal(resolveDeCACsvRows(ambiguousPreview, ambiguousGroups).length, 0);
  const selectedGroups = resolveDeCACsvIdentityGroups(
    ambiguousPreview,
    [{ ...company, nombre: "Cargador" }],
    duplicateCarriers,
    { [ambiguousGroup.key]: "carrier-b" },
  );
  const selectedRows = resolveDeCACsvRows(ambiguousPreview, selectedGroups);
  assert.equal(selectedRows.length, 1);
  assert.equal(selectedRows[0].transportistaId, "carrier-b");
  console.log("PASS 14: grupo ambiguo requiere selección explícita y se resuelve en sus filas.");

  const contradictoryPreview = previewDecasCsv(
    [
      "fecha;cargador;cargador_id;cargador_nif;destinatario;ciudad_destino;mercancia;transportista",
      "2026-10-30;Cargador;loader-a;L-222;Destino;Valencia;Cajas;Transporte",
    ].join("\r\n"),
  );
  const contradictoryGroups = resolveDeCACsvIdentityGroups(
    contradictoryPreview,
    [{ ...company, id: "loader-a", nombre: "Cargador", nif: "L-111" }],
    [{ ...carrier, nombre: "Transporte" }],
  );
  assert.equal(
    contradictoryGroups.find((group) => group.role === "cargador").status,
    "contradictory",
  );
  assert.equal(resolveDeCACsvRows(contradictoryPreview, contradictoryGroups).length, 0);
  console.log("PASS 15: contradicción entre ID y NIF se bloquea sin sobrescribir.");

  const incompleteGroups = resolveDeCACsvIdentityGroups(
    ambiguousPreview,
    [{ ...company, nombre: "Cargador", direccion: "" }],
    [{ ...carrier, nombre: "Transporte" }],
  );
  assert.equal(
    incompleteGroups.find((group) => group.role === "cargador").status,
    "incomplete",
  );
  const missingGroups = resolveDeCACsvIdentityGroups(
    ambiguousPreview,
    [],
    [],
  );
  assert.ok(missingGroups.every((group) => group.status === "missing"));
  console.log("PASS 16: fichas incompletas o inexistentes no se usan para importar.");

  const emptyTransportistaPreview = previewDecasCsv(
    [
      "fecha;cargador;destinatario;ciudad_destino;mercancia;transportista",
      "2026-10-30;Cargador;Destino;Valencia;Cajas;",
      "2026-10-31;Cargador;Destino 2;Madrid;Palets;",
    ].join("\r\n"),
  );
  const singleEmptyIdentityGroups = resolveDeCACsvIdentityGroups(
    emptyTransportistaPreview,
    [{ ...company, nombre: "Cargador" }],
    [carrier],
  );
  const singleEmptyCarrierGroup = singleEmptyIdentityGroups.find(
    (group) => group.role === "transportista",
  );
  assert.equal(singleEmptyCarrierGroup.status, "needs_selection");
  assert.equal(singleEmptyCarrierGroup.selectableCandidates.length, 1);
  const selectedEmptyIdentityGroups = resolveDeCACsvIdentityGroups(
    emptyTransportistaPreview,
    [{ ...company, nombre: "Cargador" }],
    [carrier],
    { [singleEmptyCarrierGroup.key]: carrier.id },
  );
  assert.equal(
    selectedEmptyIdentityGroups.find((group) => group.role === "transportista")
      .status,
    "resolved",
  );

  const multipleEmptyIdentityGroups = resolveDeCACsvIdentityGroups(
    emptyTransportistaPreview,
    [{ ...company, nombre: "Cargador" }],
    [
      carrier,
      { ...carrier, id: "carrier-2", nombre: "Transporte Alternativo" },
    ],
  );
  assert.equal(
    multipleEmptyIdentityGroups.find((group) => group.role === "transportista")
      .status,
    "needs_selection",
  );
  console.log("PASS 17: identidad vacía requiere selección explícita con una o varias fichas.");

  const completeGroups = resolveDeCACsvIdentityGroups(preview, [company], [carrier]);
  const completeSnapshots = {
    [decaCsvIdentityProfileSnapshotKey("cargador", company.id)]: company,
    [decaCsvIdentityProfileSnapshotKey("transportista", carrier.id)]: carrier,
  };
  const deletedLoaderErrors = await revalidateDeCACsvIdentityGroups(
    completeGroups,
    completeSnapshots,
    {
      cargador: async () => null,
      transportista: async () => carrier,
    },
  );
  assert.match(deletedLoaderErrors.join("\n"), /cargador.*ya no está activa/);

  const archivedCarrierErrors = await revalidateDeCACsvIdentityGroups(
    completeGroups,
    completeSnapshots,
    {
      cargador: async () => company,
      transportista: async () => null,
    },
  );
  assert.match(archivedCarrierErrors.join("\n"), /transportista.*ya no está activa/);

  const missingAddressErrors = await revalidateDeCACsvIdentityGroups(
    completeGroups,
    completeSnapshots,
    {
      cargador: async () => ({ ...company, direccion: "" }),
      transportista: async () => carrier,
    },
  );
  assert.match(missingAddressErrors.join("\n"), /cargador.*cambió o está incompleta/);

  const missingPostalCodeErrors = await revalidateDeCACsvIdentityGroups(
    completeGroups,
    completeSnapshots,
    {
      cargador: async () => ({ ...company, codigoPostal: "" }),
      transportista: async () => carrier,
    },
  );
  assert.match(missingPostalCodeErrors.join("\n"), /cargador.*cambió o está incompleta/);

  const changedCarrierErrors = await revalidateDeCACsvIdentityGroups(
    completeGroups,
    completeSnapshots,
    {
      cargador: async () => company,
      transportista: async () => ({ ...carrier, direccion: "Nueva dirección" }),
    },
  );
  assert.match(changedCarrierErrors.join("\n"), /transportista.*cambió/);

  let loaderFetchCount = 0;
  let carrierFetchCount = 0;
  const duplicateIdentityGroups = resolveDeCACsvIdentityGroups(
    previewDecasCsv(
      [
        "fecha;cargador;cargador_id;cargador_nif;destinatario;ciudad_destino;mercancia;transportista;transportista_id;transportista_nif",
        "2026-10-30;Cargador Ágil;loader-1;L-111;Destino 1;Valencia;Cajas;Transporte Norte;carrier-1;T-111",
        "2026-10-31;CARGADOR AGIL;loader-1;L-111;Destino 2;Madrid;Palets;Transporte Norte;carrier-1;T-111",
      ].join("\r\n"),
    ),
    [company],
    [carrier],
  );
  await revalidateDeCACsvIdentityGroups(duplicateIdentityGroups, completeSnapshots, {
    cargador: async () => {
      loaderFetchCount += 1;
      return company;
    },
    transportista: async () => {
      carrierFetchCount += 1;
      return carrier;
    },
  });
  assert.equal(loaderFetchCount, 1);
  assert.equal(carrierFetchCount, 1);
  console.log("PASS 18: fichas eliminadas/archivadas, incompletas o modificadas bloquean antes de importar; cada ficha se revalida una vez.");

  console.log("\nTodas las pruebas de regresión de CSV pasaron satisfactoriamente (18/18).");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
