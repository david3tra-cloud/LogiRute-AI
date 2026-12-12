CREATE OR REPLACE FUNCTION public.guard_deca_insert_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_pdf_nulls jsonb;
BEGIN
  -- SET ROLE is checked by PostgreSQL, unlike JWT claims or a missing UID.
  IF session_user = 'service_role'
     OR current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF NEW.estado IS DISTINCT FROM 'BORRADOR' THEN
    RAISE EXCEPTION 'Una DeCA nueva debe ser BORRADOR';
  END IF;

  NEW.emission_request_id := NULL;
  NEW.emission_started_at := NULL;
  NEW.emission_error := NULL;
  NEW.emitted_at := NULL;

  SELECT coalesce(jsonb_object_agg(column_name, 'null'::jsonb), '{}'::jsonb)
    INTO v_pdf_nulls
  FROM jsonb_object_keys(to_jsonb(NEW)) AS fields(column_name)
  WHERE left(column_name, 4) = 'pdf_';

  NEW := jsonb_populate_record(NEW, v_pdf_nulls);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_deca_transitions_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_old jsonb;
  v_new jsonb;
  v_fk_changed boolean;
BEGIN
  IF session_user = 'service_role'
     OR current_setting('role', true) = 'service_role' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF session_user = 'supabase_auth_admin'
       OR current_setting('role', true) = 'supabase_auth_admin' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'No se permite el borrado físico de DeCAs';
  END IF;

  IF ROW(NEW.id, NEW.user_id, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.user_id, OLD.created_at) THEN
    RAISE EXCEPTION 'La identidad de la DeCA es inmutable';
  END IF;

  v_fk_changed :=
    NEW.empresa_habitual_id IS DISTINCT FROM OLD.empresa_habitual_id
    OR NEW.transportista_habitual_id
       IS DISTINCT FROM OLD.transportista_habitual_id;

  IF OLD.estado IS DISTINCT FROM 'BORRADOR'
     OR NEW.estado IS DISTINCT FROM 'BORRADOR'
     OR OLD.deleted_at IS NOT NULL
     OR NEW.deleted_at IS NOT NULL THEN
    IF (NEW.empresa_habitual_id IS DISTINCT FROM OLD.empresa_habitual_id
        AND NEW.empresa_habitual_id IS NOT NULL)
       OR (NEW.transportista_habitual_id
           IS DISTINCT FROM OLD.transportista_habitual_id
           AND NEW.transportista_habitual_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Cambio de referencia no permitido';
    END IF;
  END IF;

  v_old := to_jsonb(OLD) - ARRAY[
    'empresa_habitual_id', 'transportista_habitual_id'
  ];
  v_new := to_jsonb(NEW) - ARRAY[
    'empresa_habitual_id', 'transportista_habitual_id'
  ];

  IF v_fk_changed
     AND (NEW.empresa_habitual_id IS NOT DISTINCT FROM OLD.empresa_habitual_id
          OR NEW.empresa_habitual_id IS NULL)
     AND (NEW.transportista_habitual_id
          IS NOT DISTINCT FROM OLD.transportista_habitual_id
          OR NEW.transportista_habitual_id IS NULL)
     AND (v_new - ARRAY['updated_at']) = (v_old - ARRAY['updated_at']) THEN
    RETURN NEW;
  END IF;

  IF OLD.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'No se permite modificar una DeCA eliminada';
  END IF;

  IF NEW.deleted_at IS NOT NULL THEN
    IF OLD.estado IN ('BORRADOR', 'EMITIDO')
       AND NEW.estado = OLD.estado
       AND (v_new - ARRAY['deleted_at', 'updated_at'])
           = (v_old - ARRAY['deleted_at', 'updated_at']) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Baja lógica no permitida';
  END IF;

  IF OLD.estado = 'BORRADOR' AND NEW.estado = 'BORRADOR' THEN
    IF (v_new - ARRAY[
      'fecha', 'cargador', 'cargador_nif',
      'destinatario', 'destinatario_nif', 'destinatario_codigo_postal',
      'destinatario_pais', 'destinatario_telefono',
      'transportista', 'transportista_nif', 'transportista_direccion',
      'transportista_ciudad', 'transportista_codigo_postal',
      'transportista_provincia', 'transportista_pais',
      'transportista_telefono', 'transportista_email', 'transportista_notas',
      'mercancia', 'bultos', 'peso_bruto', 'matricula', 'origen',
      'destino', 'ciudad_destino', 'referencia_albaran', 'observaciones',
      'tipo_parada', 'emission_error', 'updated_at'
    ]) = (v_old - ARRAY[
      'fecha', 'cargador', 'cargador_nif',
      'destinatario', 'destinatario_nif', 'destinatario_codigo_postal',
      'destinatario_pais', 'destinatario_telefono',
      'transportista', 'transportista_nif', 'transportista_direccion',
      'transportista_ciudad', 'transportista_codigo_postal',
      'transportista_provincia', 'transportista_pais',
      'transportista_telefono', 'transportista_email', 'transportista_notas',
      'mercancia', 'bultos', 'peso_bruto', 'matricula', 'origen',
      'destino', 'ciudad_destino', 'referencia_albaran', 'observaciones',
      'tipo_parada', 'emission_error', 'updated_at'
    ]) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF OLD.estado = 'BORRADOR' AND NEW.estado = 'EMITIENDO' THEN
    IF OLD.emission_request_id IS NULL
       AND OLD.emission_started_at IS NULL
       AND NEW.emission_request_id IS NOT NULL
       AND NEW.emission_started_at IS NOT NULL
       AND NEW.emission_error IS NULL
       AND NEW.emitted_at IS NULL
       AND NEW.pdf_path IS NULL
       AND NEW.pdf_public_url IS NULL
       AND NEW.pdf_version IS NULL
       AND NEW.pdf_sha256 IS NULL
       AND (v_new - ARRAY[
         'estado', 'emission_request_id', 'emission_started_at',
         'emission_error', 'updated_at'
       ]) = (v_old - ARRAY[
         'estado', 'emission_request_id', 'emission_started_at',
         'emission_error', 'updated_at'
       ]) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF OLD.estado = 'EMITIENDO' AND NEW.estado = 'EMITIENDO' THEN
    IF (v_new - ARRAY['emission_error', 'updated_at'])
       = (v_old - ARRAY['emission_error', 'updated_at']) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF OLD.estado = 'EMITIENDO' AND NEW.estado = 'EMITIDO' THEN
    IF OLD.emission_request_id IS NOT NULL
       AND OLD.emission_started_at IS NOT NULL
       AND NEW.emitted_at = OLD.emission_started_at
       AND NEW.pdf_path =
         NEW.user_id::text || '/' || NEW.id::text || '/v1-' ||
         NEW.emission_request_id::text || '.pdf'
       AND NULLIF(btrim(NEW.pdf_public_url), '') IS NOT NULL
       AND NEW.pdf_version = 1
       AND NEW.pdf_sha256 ~* '^[a-f0-9]{64}$'
       AND NEW.emission_error IS NULL
       AND (v_new - ARRAY[
         'estado', 'emitted_at', 'pdf_path', 'pdf_public_url',
         'pdf_version', 'pdf_sha256', 'emission_error', 'updated_at'
       ]) = (v_old - ARRAY[
         'estado', 'emitted_at', 'pdf_path', 'pdf_public_url',
         'pdf_version', 'pdf_sha256', 'emission_error', 'updated_at'
       ]) THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'Transición o modificación de DeCA no permitida';
END;
$$;

CREATE TRIGGER zzzz_guard_deca_insert_v1
BEFORE INSERT ON public.decas
FOR EACH ROW EXECUTE FUNCTION public.guard_deca_insert_v1();

CREATE TRIGGER zzzz_guard_deca_transitions_v1
BEFORE UPDATE OR DELETE ON public.decas
FOR EACH ROW EXECUTE FUNCTION public.guard_deca_transitions_v1();
