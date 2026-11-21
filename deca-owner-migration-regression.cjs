const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const migrationPath = resolve(
  __dirname,
  "supabase/migrations/20261111190000_deca_identity_and_emission_recovery.sql",
);
const sql = readFileSync(migrationPath, "utf8").replace(/\s+/g, " ").trim();

assert.match(
  sql,
  /ADD CONSTRAINT transportistas_habituales_user_id_id_key UNIQUE \(user_id, id\)/i,
);
assert.match(
  sql,
  /ADD COLUMN transportista_habitual_id uuid, ADD COLUMN emission_error text/i,
);
assert.match(
  sql,
  /ADD CONSTRAINT decas_transportista_habitual_owner_fkey FOREIGN KEY \(user_id, transportista_habitual_id\) REFERENCES public\.transportistas_habituales \(user_id, id\) ON DELETE SET NULL \(transportista_habitual_id\)/i,
);
assert.doesNotMatch(
  sql,
  /ADD COLUMN transportista_habitual_id uuid NOT NULL/i,
);

console.log(
  "PASS: la migración exige que el vínculo opcional pertenezca al mismo user_id y solo lo limpia al borrar físicamente la ficha.",
);
