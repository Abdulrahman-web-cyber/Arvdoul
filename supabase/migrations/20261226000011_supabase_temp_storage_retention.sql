-- Six-hour Supabase temp-bucket cleanup. Firebase Storage legacy temp cleanup remains separate.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('supabase_temp_storage_retention', '0 */6 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
