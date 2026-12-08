CREATE TABLE public.billing_pricing_configs (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE public.billing_pricing_drafts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  period_type text NOT NULL CHECK (period_type IN ('day', 'week', 'month')),
  period_key text NOT NULL,
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT billing_pricing_drafts_period_key_check CHECK (
    (period_type IN ('day', 'week') AND period_key ~ '^\d{4}-\d{2}-\d{2}$') OR
    (period_type = 'month' AND period_key ~ '^\d{4}-\d{2}$')
  ),
  CONSTRAINT billing_pricing_drafts_user_period_unique
    UNIQUE (user_id, period_type, period_key)
);

ALTER TABLE public.billing_pricing_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_pricing_drafts ENABLE ROW LEVEL SECURITY;

CREATE POLICY billing_pricing_configs_select_own
  ON public.billing_pricing_configs FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
CREATE POLICY billing_pricing_configs_insert_own
  ON public.billing_pricing_configs FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY billing_pricing_configs_update_own
  ON public.billing_pricing_configs FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY billing_pricing_configs_delete_own
  ON public.billing_pricing_configs FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY billing_pricing_drafts_select_own
  ON public.billing_pricing_drafts FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
CREATE POLICY billing_pricing_drafts_insert_own
  ON public.billing_pricing_drafts FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY billing_pricing_drafts_update_own
  ON public.billing_pricing_drafts FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY billing_pricing_drafts_delete_own
  ON public.billing_pricing_drafts FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON public.billing_pricing_configs FROM anon;
REVOKE ALL ON public.billing_pricing_drafts FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.billing_pricing_configs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.billing_pricing_drafts TO authenticated;

CREATE OR REPLACE FUNCTION public.set_billing_pricing_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_billing_pricing_updated_at() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER billing_pricing_configs_updated_at
  BEFORE UPDATE ON public.billing_pricing_configs
  FOR EACH ROW EXECUTE FUNCTION public.set_billing_pricing_updated_at();

CREATE TRIGGER billing_pricing_drafts_updated_at
  BEFORE UPDATE ON public.billing_pricing_drafts
  FOR EACH ROW EXECUTE FUNCTION public.set_billing_pricing_updated_at();
