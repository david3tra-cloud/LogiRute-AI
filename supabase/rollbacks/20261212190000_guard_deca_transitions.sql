BEGIN;

DROP TRIGGER zzzz_guard_deca_insert_v1 ON public.decas;
DROP TRIGGER zzzz_guard_deca_transitions_v1 ON public.decas;
DROP FUNCTION public.guard_deca_insert_v1();
DROP FUNCTION public.guard_deca_transitions_v1();

COMMIT;
