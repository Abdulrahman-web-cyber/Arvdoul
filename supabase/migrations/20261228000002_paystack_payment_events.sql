-- Paystack is a first-class payment provider. The original payment_events
-- constraints only admitted stripe/manual/internal and had no `initialized`
-- state, so an actual Paystack checkout could not record its audit row.
ALTER TABLE public.payment_events
  DROP CONSTRAINT IF EXISTS payment_events_provider_check;
ALTER TABLE public.payment_events
  ADD CONSTRAINT payment_events_provider_check
  CHECK (provider IN ('stripe', 'paystack', 'manual', 'internal'));

ALTER TABLE public.payment_events
  DROP CONSTRAINT IF EXISTS payment_events_status_check;
ALTER TABLE public.payment_events
  ADD CONSTRAINT payment_events_status_check
  CHECK (status IN ('initialized', 'received', 'processed', 'ignored', 'failed', 'disputed'));
