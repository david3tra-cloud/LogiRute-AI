ALTER TABLE public.decas
  ADD COLUMN destinatario_telefono text,
  ADD COLUMN tipo_parada text CHECK (tipo_parada IS NULL OR tipo_parada IN ('entrega', 'recogida'));
