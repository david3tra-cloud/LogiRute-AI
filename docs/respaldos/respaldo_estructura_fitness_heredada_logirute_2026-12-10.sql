-- ============================================================================
-- RESPALDO DE ESTRUCTURA: elementos heredados de TitanTrack en logirute-ai
-- Proyecto: logirute-ai (naepquyhfuubwsigtadb), region eu-west-1
-- Extraido en solo lectura el 10-12-2026 (catalogos del sistema de Postgres)
-- Contenido: 3 funciones, 4 tablas, 16 politicas RLS, 3 triggers
-- NO contiene datos: las 4 tablas tenian 0 filas (COUNT(*) exacto, 10-12-2026)
-- Orden de restauracion: funciones -> tablas -> politicas -> triggers
-- Uso previsto: referencia de recuperacion antes de la retirada. No ejecutar
-- salvo para restaurar, y solo con autorizacion expresa.
-- No incluye: usuarios de Auth, public.users, handle_new_user, set_updated_at,
-- bucket deca-pdf, tablas de Facturacion y kilometraje.
-- Los privilegios originales de las tablas (arwdDxtm para postgres, anon,
-- authenticated y service_role) coinciden con los de una tabla nueva de
-- Supabase en public; se indican como comentario en cada tabla.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. FUNCIONES (sin argumentos; solo las usan los triggers de las 4 tablas)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_routines_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  new.updated_at = now();
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.handle_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  new.updated_at = now();
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.handle_workouts_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  new.updated_at = now();
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. TABLAS (con RLS habilitado)
-- ---------------------------------------------------------------------------
-- Tabla public.profiles
CREATE TABLE public.profiles (
  id uuid NOT NULL DEFAULT auth.uid(),
  full_name text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  display_name text,
  plan text DEFAULT 'free'::text,
  sex text,
  birth_year integer,
  height_cm numeric,
  weight_kg numeric,
  goal text,
  level text,
  training_days_per_week integer,
  session_minutes integer,
  preferred_style text,
  equipment text[] DEFAULT '{}'::text[],
  limitations text,
  measurements jsonb DEFAULT '{}'::jsonb,
  updated_at timestamp with time zone DEFAULT now(),
  CONSTRAINT profiles_pkey PRIMARY KEY (id)
);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
-- ACL original: {postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}

-- Tabla public.routines
CREATE TABLE public.routines (
  id text NOT NULL,
  user_id uuid NOT NULL,
  name text NOT NULL,
  description text,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT routines_pkey PRIMARY KEY (id),
  CONSTRAINT routines_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.routines ENABLE ROW LEVEL SECURITY;
-- ACL original: {postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}

-- Tabla public.weight_records
CREATE TABLE public.weight_records (
  id text NOT NULL,
  user_id uuid NOT NULL,
  date timestamp with time zone NOT NULL DEFAULT now(),
  weight numeric NOT NULL,
  CONSTRAINT weight_records_pkey PRIMARY KEY (id),
  CONSTRAINT weight_records_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.weight_records ENABLE ROW LEVEL SECURITY;
-- ACL original: {postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}

-- Tabla public.workouts
CREATE TABLE public.workouts (
  id text NOT NULL,
  user_id uuid NOT NULL,
  name text NOT NULL,
  date timestamp with time zone NOT NULL DEFAULT now(),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT workouts_pkey PRIMARY KEY (id),
  CONSTRAINT workouts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.workouts ENABLE ROW LEVEL SECURITY;
-- ACL original: {postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}

-- ---------------------------------------------------------------------------
-- 3. POLITICAS RLS (16)
-- ---------------------------------------------------------------------------
CREATE POLICY "Users can manage own profile" ON public.profiles AS PERMISSIVE FOR ALL TO authenticated USING ((auth.uid() = id)) WITH CHECK ((auth.uid() = id));
CREATE POLICY profiles_insert_own ON public.profiles AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = id));
CREATE POLICY profiles_select_own ON public.profiles AS PERMISSIVE FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = id));
CREATE POLICY profiles_update_own ON public.profiles AS PERMISSIVE FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = id)) WITH CHECK ((( SELECT auth.uid() AS uid) = id));
CREATE POLICY routines_delete_own ON public.routines AS PERMISSIVE FOR DELETE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY routines_insert_own ON public.routines AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY routines_select_own ON public.routines AS PERMISSIVE FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY routines_update_own ON public.routines AS PERMISSIVE FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY weight_delete_own ON public.weight_records AS PERMISSIVE FOR DELETE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY weight_insert_own ON public.weight_records AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY weight_select_own ON public.weight_records AS PERMISSIVE FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY weight_update_own ON public.weight_records AS PERMISSIVE FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY workouts_delete_own ON public.workouts AS PERMISSIVE FOR DELETE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY workouts_insert_own ON public.workouts AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY workouts_select_own ON public.workouts AS PERMISSIVE FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY workouts_update_own ON public.workouts AS PERMISSIVE FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

-- ---------------------------------------------------------------------------
-- 4. TRIGGERS (3)
-- ---------------------------------------------------------------------------
CREATE TRIGGER set_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER set_routines_updated_at BEFORE UPDATE ON public.routines FOR EACH ROW EXECUTE FUNCTION public.handle_routines_updated_at();
CREATE TRIGGER set_workouts_updated_at BEFORE UPDATE ON public.workouts FOR EACH ROW EXECUTE FUNCTION public.handle_workouts_updated_at();
