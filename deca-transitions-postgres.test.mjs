import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import EmbeddedPostgres from "embedded-postgres";

const userId = randomUUID();
const otherUserId = randomUUID();
const requestId = randomUUID();
const startedAt = "2026-12-12T12:00:00Z";
const hash = "a".repeat(64);
const loginPassword = randomUUID();
let directory;
let postgres;
let admin;
let client;

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()),
  );
  return port;
}

async function authenticate(connection, id = userId, role = "authenticated") {
  await connection.query(`SET ROLE ${role}`);
  await connection.query("SELECT set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ sub: id, role }),
  ]);
}

async function seed(state = "BORRADOR", options = {}) {
  const id = randomUUID();
  await admin.query("SET ROLE service_role");
  try {
    await admin.query(
      `INSERT INTO public.decas
         (id, user_id, estado, emission_request_id, emission_started_at,
          empresa_habitual_id, transportista_habitual_id, deleted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id, options.userId ?? userId, state,
        state === "BORRADOR" ? null : requestId,
        state === "BORRADOR" ? null : startedAt,
        options.empresaId ?? null, options.transportistaId ?? null,
        options.deletedAt ?? null,
      ],
    );
  } finally {
    await admin.query("RESET ROLE");
  }
  return id;
}

const reserveSql = `UPDATE public.decas
  SET estado = 'EMITIENDO', emission_request_id = $2,
      emission_started_at = $3, emission_error = NULL
  WHERE id = $1 AND estado = 'BORRADOR' RETURNING *`;

const finalizeSql = `UPDATE public.decas
  SET estado = 'EMITIDO', emitted_at = emission_started_at,
      pdf_path = user_id::text || '/' || id::text || '/v1-' ||
                 emission_request_id::text || '.pdf',
      pdf_public_url = 'https://storage.invalid/test.pdf',
      pdf_version = 1, pdf_sha256 = $3, emission_error = NULL
  WHERE id = $1 AND estado = 'EMITIENDO' AND emission_request_id = $2
  RETURNING *`;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "logiroute-deca-pg-"));
  postgres = new EmbeddedPostgres({
    databaseDir: join(directory, "data"),
    user: "postgres",
    password: randomUUID(),
    port: await unusedPort(),
    persistent: true,
    postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
    onLog: () => {},
    onError: (error) => console.error(error),
  });
  await postgres.initialise();
  await postgres.start();
  admin = postgres.getPgClient("postgres", "127.0.0.1");
  await admin.connect();
  const version = await admin.query("SHOW server_version_num");
  assert.equal(Math.floor(Number(version.rows[0].server_version_num) / 10000), 17);
  await admin.query(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE ROLE supabase_auth_admin LOGIN BYPASSRLS PASSWORD '${loginPassword}';
    CREATE ROLE guard_test_login LOGIN PASSWORD '${loginPassword}';
    GRANT authenticated TO guard_test_login;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb
              ->> 'sub')::uuid
    $$;
  `);
  await admin.query(`
    CREATE TABLE public.users (
      id uuid PRIMARY KEY REFERENCES auth.users(id),
      email text, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.empresas_habituales (
      id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users(id), nombre text NOT NULL
    );
    CREATE TABLE public.transportistas_habituales (
      id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users(id),
      nombre text NOT NULL, nif text NOT NULL, deleted_at timestamptz,
      UNIQUE (user_id, id)
    );
    CREATE TABLE public.decas (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
      estado text NOT NULL DEFAULT 'BORRADOR'
        CONSTRAINT decas_estado_check CHECK (estado = ANY (ARRAY['BORRADOR','EMITIENDO','EMITIDO'])),
      cargador text, cargador_nif text, destinatario text, destinatario_nif text,
      transportista text, transportista_nif text, mercancia text, matricula text,
      origen text, destino text, observaciones text, ciudad_destino text,
      referencia_albaran text, bultos integer, peso_bruto numeric, fecha date,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      emitted_at timestamptz, deleted_at timestamptz, emission_started_at timestamptz,
      empresa_habitual_id uuid REFERENCES public.empresas_habituales(id) ON DELETE SET NULL,
      transportista_habitual_id uuid,
      transportista_direccion text, transportista_ciudad text,
      transportista_codigo_postal text, transportista_provincia text,
      transportista_pais text, transportista_telefono text,
      transportista_email text, transportista_notas text,
      destinatario_codigo_postal text, destinatario_pais text, destinatario_telefono text,
      pdf_path text, pdf_public_url text, pdf_sha256 text,
      pdf_version integer CONSTRAINT decas_pdf_version_check
        CHECK (pdf_version IS NULL OR pdf_version >= 1),
      emission_request_id uuid, emission_error text,
      tipo_parada text CONSTRAINT decas_tipo_parada_check
        CHECK (tipo_parada IS NULL OR tipo_parada = ANY (ARRAY['entrega','recogida'])),
      CONSTRAINT decas_transportista_habitual_owner_fkey
        FOREIGN KEY (user_id, transportista_habitual_id)
        REFERENCES public.transportistas_habituales(user_id, id)
        ON DELETE SET NULL (transportista_habitual_id)
    );
    CREATE TABLE public.deca_versions (
      id uuid PRIMARY KEY, deca_id uuid NOT NULL REFERENCES public.decas(id) ON DELETE CASCADE,
      version integer, pdf_path text, pdf_public_url text, created_at timestamptz
    );
    CREATE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
    CREATE TRIGGER set_decas_updated_at BEFORE UPDATE ON public.decas
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
    CREATE FUNCTION public.soft_delete_deca(p_deca_id uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
    DECLARE v_count integer;
    BEGIN
      UPDATE public.decas SET deleted_at = now(), updated_at = now()
      WHERE id = p_deca_id AND user_id = auth.uid() AND deleted_at IS NULL;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      RETURN v_count > 0;
    END $$;
    ALTER TABLE public.decas ENABLE ROW LEVEL SECURITY;
    CREATE POLICY deca_select ON public.decas FOR SELECT TO authenticated
      USING (user_id = (SELECT auth.uid()));
    CREATE POLICY deca_insert ON public.decas FOR INSERT TO authenticated
      WITH CHECK (user_id = (SELECT auth.uid()));
    CREATE POLICY deca_update ON public.decas FOR UPDATE TO authenticated
      USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
    CREATE POLICY deca_delete ON public.decas FOR DELETE TO authenticated
      USING (user_id = (SELECT auth.uid()));
    GRANT USAGE ON SCHEMA public, auth TO authenticated, service_role, supabase_auth_admin;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.decas TO authenticated, service_role, supabase_auth_admin;
    GRANT SELECT, DELETE ON public.users, public.empresas_habituales,
      public.transportistas_habituales TO authenticated, service_role;
    GRANT SELECT, DELETE ON public.users TO supabase_auth_admin;
  `);
  const oldMigration = await readFile(new URL(
    "./supabase/migrations/20261111190000_deca_identity_and_emission_recovery.sql",
    import.meta.url,
  ), "utf8");
  const rpc = oldMigration.match(/CREATE OR REPLACE FUNCTION public\.record_deca_emission_failure\([\s\S]*?\$function\$;/)?.[0];
  assert.ok(rpc, "La definición de la RPC debe existir en la migración anterior");
  await admin.query(rpc);
  await admin.query("REVOKE ALL ON FUNCTION public.record_deca_emission_failure(uuid, uuid, text) FROM PUBLIC");
  await admin.query("GRANT EXECUTE ON FUNCTION public.record_deca_emission_failure(uuid, uuid, text) TO authenticated, service_role");
  await admin.query(await readFile(new URL(
    "./supabase/migrations/20261212190000_guard_deca_transitions.sql",
    import.meta.url,
  ), "utf8"));
  await admin.query("INSERT INTO auth.users VALUES ($1), ($2)", [userId, otherUserId]);
  await admin.query("INSERT INTO public.users (id) VALUES ($1), ($2)", [userId, otherUserId]);
  client = postgres.getPgClient("postgres", "127.0.0.1");
  await client.connect();
  await authenticate(client);
});

after(async () => {
  try {
    if (client) await client.end();
    if (admin) await admin.end();
  } finally {
    try {
      if (postgres) await postgres.stop();
    } finally {
      if (directory) {
        await rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 20,
          retryDelay: 200,
        });
      }
    }
  }
});

test("INSERT solo permite borrador y limpia metadatos de emisión", async () => {
  for (const state of ["EMITIENDO", "EMITIDO"]) {
    await assert.rejects(client.query(
      "INSERT INTO public.decas (user_id, estado) VALUES ($1, $2)", [userId, state],
    ), /debe ser BORRADOR/);
  }
  const result = await client.query(`
    INSERT INTO public.decas
      (user_id, emission_request_id, emission_started_at, emission_error, emitted_at,
       pdf_path, pdf_public_url, pdf_sha256, pdf_version)
    VALUES ($1, $2, now(), 'error', now(), 'path', 'url', $3, 1)
    RETURNING *`, [userId, requestId, hash]);
  assert.equal(result.rows[0].estado, "BORRADOR");
  for (const field of ["emission_request_id", "emission_started_at", "emission_error",
    "emitted_at", "pdf_path", "pdf_public_url", "pdf_sha256", "pdf_version"]) {
    assert.equal(result.rows[0][field], null, field);
  }
});

test("transiciones permitidas y bajas lógicas", async () => {
  const draft = await seed();
  assert.equal((await client.query(
    "UPDATE public.decas SET cargador = 'Ejemplo', emission_error = 'error' WHERE id = $1 RETURNING *", [draft],
  )).rowCount, 1);
  assert.equal((await client.query(reserveSql, [draft, requestId, startedAt])).rowCount, 1);
  assert.equal((await client.query(
    "UPDATE public.decas SET emission_error = 'error' WHERE id = $1 RETURNING *", [draft],
  )).rowCount, 1);
  assert.equal((await client.query(finalizeSql, [draft, requestId, hash])).rowCount, 1);
  assert.equal((await client.query(
    "SELECT public.soft_delete_deca($1) AS deleted", [draft],
  )).rows[0].deleted, true);
  const another = await seed();
  assert.equal((await client.query(
    "SELECT public.soft_delete_deca($1) AS deleted", [another],
  )).rows[0].deleted, true);
  assert.equal((await client.query(
    "SELECT public.soft_delete_deca($1) AS deleted", [another],
  )).rows[0].deleted, false);
  await assert.rejects(client.query(
    "UPDATE public.decas SET deleted_at = NULL WHERE id = $1", [another],
  ), /eliminada/);
});

test("transiciones prohibidas y columnas protegidas", async () => {
  for (const [from, to] of [
    ["BORRADOR", "EMITIDO"], ["EMITIENDO", "BORRADOR"],
    ["EMITIDO", "BORRADOR"], ["EMITIDO", "EMITIENDO"],
  ]) {
    const id = await seed(from);
    await assert.rejects(client.query(
      "UPDATE public.decas SET estado = $2 WHERE id = $1", [id, to],
    ), /no permitida/, `${from} -> ${to}`);
  }
  for (const [state, change] of [
    ["BORRADOR", "id = gen_random_uuid()"],
    ["BORRADOR", "user_id = gen_random_uuid()"],
    ["BORRADOR", "created_at = now() - interval '1 day'"],
    ["BORRADOR", "pdf_path = 'fake'"],
    ["BORRADOR", "estado = 'EMITIENDO'"],
    ["EMITIENDO", "deleted_at = now()"],
    ["EMITIENDO", "cargador = 'otro'"],
    ["EMITIENDO", "emission_request_id = gen_random_uuid()"],
    ["EMITIDO", "cargador = 'otro'"],
    ["EMITIDO", "pdf_path = 'otro'"],
  ]) {
    const id = await seed(state);
    await assert.rejects(client.query(
      `UPDATE public.decas SET ${change} WHERE id = $1`, [id],
    ), /inmutable|no permitid/, `${state}: ${change}`);
  }
  const emitting = await seed("EMITIENDO");
  await assert.rejects(client.query(
    "SELECT public.soft_delete_deca($1)", [emitting],
  ), /Baja lógica no permitida/);
  await assert.rejects(client.query(`
    UPDATE public.decas SET estado = 'EMITIDO', emitted_at = now(),
      pdf_path = 'incorrecta', pdf_public_url = 'url', pdf_version = 1, pdf_sha256 = $2
    WHERE id = $1`, [emitting, hash]), /no permitida/);
  await assert.rejects(client.query("DELETE FROM public.decas WHERE id = $1", [emitting]), /borrado físico/);
});

test("finalización rechaza cada metadato inválido de forma independiente", async () => {
  const id = await seed("EMITIENDO");
  for (const [valid, invalid] of [
    ["emitted_at = emission_started_at", "emitted_at = emission_started_at + interval '1 second'"],
    ["pdf_path = user_id::text || '/' || id::text || '/v1-' ||\n                 emission_request_id::text || '.pdf'", "pdf_path = 'incorrecta'"],
    ["pdf_public_url = 'https://storage.invalid/test.pdf'", "pdf_public_url = '  '"],
    ["pdf_version = 1", "pdf_version = 2"],
    ["pdf_sha256 = $3", "pdf_sha256 = left($3, 63)"],
    ["emission_error = NULL", "emission_error = 'error'"],
  ]) {
    assert.ok(finalizeSql.includes(valid), valid);
    await assert.rejects(client.query(finalizeSql.replace(valid, invalid), [id, requestId, hash]), /no permitida/, invalid);
  }
  assert.equal((await client.query(finalizeSql, [id, requestId, hash])).rowCount, 1);
});

test("SET NULL de empresa y transportista en emitidos y eliminados", async () => {
  for (const deletedAt of [null, new Date().toISOString()]) {
    const empresaId = randomUUID();
    const transportistaId = randomUUID();
    await admin.query("INSERT INTO public.empresas_habituales VALUES ($1, $2, 'Empresa')", [empresaId, userId]);
    await admin.query("INSERT INTO public.transportistas_habituales (id, user_id, nombre, nif) VALUES ($1, $2, 'T', 'N')", [transportistaId, userId]);
    const id = await seed("EMITIDO", { empresaId, transportistaId, deletedAt });
    await client.query("DELETE FROM public.empresas_habituales WHERE id = $1", [empresaId]);
    await client.query("DELETE FROM public.transportistas_habituales WHERE id = $1", [transportistaId]);
    const { rows } = await admin.query("SELECT empresa_habitual_id, transportista_habitual_id, user_id FROM public.decas WHERE id = $1", [id]);
    assert.deepEqual(rows[0], { empresa_habitual_id: null, transportista_habitual_id: null, user_id: userId });
  }
});

test("cascada de usuario: bloqueada para authenticated y permitida para service_role", async () => {
  const id = await seed("EMITIDO", { userId: otherUserId });
  const versionId = randomUUID();
  await admin.query("INSERT INTO public.deca_versions (id, deca_id) VALUES ($1, $2)", [versionId, id]);
  await assert.rejects(client.query("DELETE FROM public.users WHERE id = $1", [otherUserId]), /borrado físico/);
  assert.equal((await admin.query("SELECT id FROM public.decas WHERE id = $1", [id])).rowCount, 1);
  assert.equal((await admin.query("SELECT id FROM public.deca_versions WHERE id = $1", [versionId])).rowCount, 1);
  await authenticate(client, null, "service_role");
  try {
    await client.query("DELETE FROM public.users WHERE id = $1", [otherUserId]);
    assert.equal((await admin.query("SELECT id FROM public.decas WHERE id = $1", [id])).rowCount, 0);
    assert.equal((await admin.query("SELECT id FROM public.deca_versions WHERE id = $1", [versionId])).rowCount, 0);
  } finally {
    await authenticate(client);
  }
});

test("supabase_auth_admin solo elude DELETE y permite la cascada de usuario", async () => {
  const ownerId = randomUUID();
  await admin.query("INSERT INTO auth.users VALUES ($1)", [ownerId]);
  await admin.query("INSERT INTO public.users (id) VALUES ($1)", [ownerId]);
  const id = await seed("EMITIDO", { userId: ownerId });
  const versionId = randomUUID();
  await admin.query("INSERT INTO public.deca_versions (id, deca_id) VALUES ($1, $2)", [versionId, id]);

  await assert.rejects(client.query("DELETE FROM public.users WHERE id = $1", [ownerId]), /borrado físico/);
  assert.equal((await admin.query("SELECT id FROM public.decas WHERE id = $1", [id])).rowCount, 1);
  assert.equal((await admin.query("SELECT id FROM public.deca_versions WHERE id = $1", [versionId])).rowCount, 1);

  const authAdmin = new admin.constructor({
    host: "127.0.0.1",
    port: postgres.options.port,
    database: "postgres",
    user: "supabase_auth_admin",
    password: loginPassword,
  });
  await authAdmin.connect();
  try {
    const identity = await authAdmin.query("SELECT session_user AS name, auth.uid() AS uid");
    assert.deepEqual(identity.rows[0], { name: "supabase_auth_admin", uid: null });
    await assert.rejects(authAdmin.query(
      "UPDATE public.decas SET cargador = 'modificado' WHERE id = $1", [id],
    ), /no permitida/);
    await assert.rejects(authAdmin.query(
      "INSERT INTO public.decas (user_id, estado) VALUES ($1, 'EMITIDO')", [ownerId],
    ), /debe ser BORRADOR/);
    assert.equal((await authAdmin.query("DELETE FROM public.users WHERE id = $1", [ownerId])).rowCount, 1);
    assert.equal((await admin.query("SELECT id FROM public.decas WHERE id = $1", [id])).rowCount, 0);
    assert.equal((await admin.query("SELECT id FROM public.deca_versions WHERE id = $1", [versionId])).rowCount, 0);
  } finally {
    await authAdmin.end();
  }
});

test("una sesión sin pertenencia a service_role no puede asumirlo", async () => {
  const limited = new admin.constructor({
    host: "127.0.0.1",
    port: postgres.options.port,
    database: "postgres",
    user: "guard_test_login",
    password: loginPassword,
  });
  await limited.connect();
  try {
    await limited.query("SET ROLE authenticated");
    await assert.rejects(limited.query("SET ROLE service_role"), /permission denied/);
  } finally {
    await limited.end();
  }
});

test("RPC SECURITY DEFINER y JWT manipulado no evitan el guard", async () => {
  const id = await seed("EMITIENDO");
  await assert.rejects(client.query(
    "SELECT * FROM public.record_deca_emission_failure($1, $2, 'fallo')", [id, requestId],
  ), /no permitida/);
  await client.query("SELECT set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ sub: userId, role: "service_role" }),
  ]);
  try {
    await assert.rejects(client.query(
      "UPDATE public.decas SET estado = 'BORRADOR' WHERE id = $1", [id],
    ), /no permitida/);
    await client.query("SELECT set_config('request.jwt.claims', $1, false)", [
      JSON.stringify({ role: "service_role" }),
    ]);
    await assert.rejects(client.query(
      "INSERT INTO public.decas (user_id, estado) VALUES ($1, 'EMITIDO')", [userId],
    ), /debe ser BORRADOR/);
  } finally {
    await authenticate(client);
  }
  await authenticate(client, null, "service_role");
  try {
    assert.equal((await client.query(`
      UPDATE public.decas SET estado = 'BORRADOR', emission_request_id = NULL,
        emission_started_at = NULL WHERE id = $1 RETURNING *`, [id])).rowCount, 1);
  } finally {
    await authenticate(client);
  }
});

test("dos conexiones concurrentes solo finalizan una vez", async () => {
  const id = await seed("EMITIENDO");
  const first = postgres.getPgClient("postgres", "127.0.0.1");
  const second = postgres.getPgClient("postgres", "127.0.0.1");
  await Promise.all([first.connect(), second.connect()]);
  try {
    await Promise.all([authenticate(first), authenticate(second)]);
    await first.query("BEGIN");
    await second.query("SET statement_timeout = '5s'");
    const winner = await first.query(finalizeSql, [id, requestId, hash]);
    const pid = (await second.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const pending = second.query(finalizeSql, [id, requestId, hash]);
    let blocked = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const status = await admin.query(
        "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1", [pid],
      );
      if (status.rows[0]?.wait_event_type === "Lock") {
        blocked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(blocked, "La segunda conexión debe esperar el bloqueo de la primera");
    await first.query("COMMIT");
    assert.equal(winner.rowCount, 1);
    assert.equal((await pending).rowCount, 0);
  } finally {
    await first.query("ROLLBACK");
    await Promise.all([first.end(), second.end()]);
  }
});

test("reversión elimina el guard y devuelve el UPDATE anterior a authenticated", async () => {
  const id = await seed("EMITIDO");
  const update = "UPDATE public.decas SET cargador = 'actualizado' WHERE id = $1 RETURNING cargador";
  await assert.rejects(client.query(update, [id]), /no permitida/);

  await admin.query(await readFile(new URL(
    "./supabase/rollbacks/20261212190000_guard_deca_transitions.sql",
    import.meta.url,
  ), "utf8"));
  const triggers = await admin.query(`
    SELECT tgname FROM pg_trigger
    WHERE tgrelid = 'public.decas'::regclass AND NOT tgisinternal
    ORDER BY tgname
  `);
  assert.deepEqual(triggers.rows.map((row) => row.tgname), ["set_decas_updated_at"]);
  const functions = await admin.query(`
    SELECT to_regprocedure('public.guard_deca_insert_v1()') AS insert_guard,
           to_regprocedure('public.guard_deca_transitions_v1()') AS transition_guard
  `);
  assert.deepEqual(functions.rows[0], { insert_guard: null, transition_guard: null });
  const result = await client.query(update, [id]);
  assert.equal(result.rowCount, 1);
  assert.equal(result.rows[0].cargador, "actualizado");
});
