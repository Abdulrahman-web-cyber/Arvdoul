-- supabase/migrations/20261229000001_product_analytics.sql
--
-- Server-authoritative product analytics for Arvdoul.
--
-- `user_events` (Firestore) remains the client-personalisation signal. This
-- migration adds a separate, service-role-only event ledger whose rows are
-- written only after an Edge handler has verified the underlying domain state.
-- It also adds stable referral codes and the aggregate tables used by the admin
-- growth report. No client role can read or write any of these tables.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Canonical event ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.product_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key text NOT NULL UNIQUE CHECK (char_length(event_key) BETWEEN 3 AND 300),
  user_id text NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 128),
  event_type text NOT NULL CHECK (event_type IN (
    'registration_completed',
    'profile_completed',
    'referral_attributed',
    'referral_received',
    'post_created',
    'vibe_created',
    'comment_created',
    'conversation_started',
    'meaningful_message_sent',
    'community_joined',
    'live_session_attended',
    'creator_followed',
    'content_saved',
    'creator_interaction'
  )),
  activity_date date NOT NULL,
  target_type text CHECK (target_type IS NULL OR char_length(target_type) <= 40),
  target_id text CHECK (target_id IS NULL OR char_length(target_id) <= 200),
  source text NOT NULL DEFAULT 'server_verified' CHECK (source IN ('server_verified', 'server_backfill')),
  properties jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(properties) <= 4096),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_product_events_activity_type
  ON public.product_events (activity_date, event_type);
CREATE INDEX IF NOT EXISTS idx_product_events_user_time
  ON public.product_events (user_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_product_events_type_time
  ON public.product_events (event_type, occurred_at DESC);

-- The activity date is deliberately Africa/Lagos. Nigeria is the launch market;
-- a future international expansion changes this one function and re-aggregates.
CREATE OR REPLACE FUNCTION public.arvdoul_product_activity_date(p_at timestamptz)
RETURNS date
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT (p_at AT TIME ZONE 'Africa/Lagos')::date
$$;

CREATE OR REPLACE FUNCTION public.arvdoul_is_meaningful_product_event(p_event_type text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_event_type IN (
    'post_created',
    'vibe_created',
    'comment_created',
    'conversation_started',
    'meaningful_message_sent',
    'community_joined',
    'live_session_attended',
    'creator_followed',
    'content_saved',
    'creator_interaction'
  )
$$;

-- Service-role-only writer. The Edge handler decides whether the underlying
-- Firestore document proves the event; this function owns the timestamp,
-- idempotency key and activity date. It never accepts a client timestamp.
CREATE OR REPLACE FUNCTION public.arvdoul_record_product_event(
  p_event_key text,
  p_user_id text,
  p_event_type text,
  p_target_type text DEFAULT NULL,
  p_target_id text DEFAULT NULL,
  p_properties jsonb DEFAULT '{}'::jsonb,
  p_source text DEFAULT 'server_verified'
)
RETURNS TABLE(recorded boolean, event_id uuid, occurred_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_id uuid;
  v_existing_id uuid;
  v_existing_time timestamptz;
BEGIN
  IF p_event_key IS NULL OR char_length(trim(p_event_key)) < 3 THEN
    RAISE EXCEPTION 'event_key is required';
  END IF;
  IF p_user_id IS NULL OR char_length(trim(p_user_id)) < 1 THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;
  IF p_event_type IS NULL OR NOT EXISTS (
    SELECT 1 FROM unnest(ARRAY[
      'registration_completed','profile_completed','referral_attributed','referral_received',
      'post_created','vibe_created','comment_created','conversation_started',
      'meaningful_message_sent','community_joined','live_session_attended',
      'creator_followed','content_saved','creator_interaction'
    ]) AS t(type) WHERE t.type = p_event_type
  ) THEN
    RAISE EXCEPTION 'unsupported product event type';
  END IF;
  IF p_source NOT IN ('server_verified', 'server_backfill') THEN
    RAISE EXCEPTION 'invalid event source';
  END IF;

  INSERT INTO public.product_events (
    event_key, user_id, event_type, activity_date, target_type, target_id,
    source, properties, occurred_at
  ) VALUES (
    left(trim(p_event_key), 300), left(trim(p_user_id), 128), p_event_type,
    public.arvdoul_product_activity_date(v_now), p_target_type, p_target_id,
    p_source, COALESCE(p_properties, '{}'::jsonb), v_now
  )
  ON CONFLICT (event_key) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT true, v_id, v_now;
    RETURN;
  END IF;

  SELECT id, occurred_at INTO v_existing_id, v_existing_time
  FROM public.product_events WHERE event_key = left(trim(p_event_key), 300);
  RETURN QUERY SELECT false, v_existing_id, v_existing_time;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Daily activity, lifecycle and cohort aggregates
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.product_daily_activity (
  activity_date date NOT NULL,
  user_id text NOT NULL,
  event_count integer NOT NULL DEFAULT 0 CHECK (event_count >= 0),
  meaningful_event_count integer NOT NULL DEFAULT 0 CHECK (meaningful_event_count >= 0),
  first_event_at timestamptz NOT NULL,
  last_event_at timestamptz NOT NULL,
  PRIMARY KEY (activity_date, user_id)
);

CREATE INDEX IF NOT EXISTS idx_product_daily_activity_date
  ON public.product_daily_activity (activity_date, user_id);
CREATE INDEX IF NOT EXISTS idx_product_daily_activity_user
  ON public.product_daily_activity (user_id, activity_date);

CREATE TABLE IF NOT EXISTS public.product_user_lifecycle (
  user_id text PRIMARY KEY,
  registered_at timestamptz NOT NULL,
  cohort_date date NOT NULL,
  activated_at timestamptz,
  first_meaningful_at timestamptz,
  last_meaningful_at timestamptz,
  acquisition_source text NOT NULL DEFAULT 'organic',
  referrer_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_product_lifecycle_cohort
  ON public.product_user_lifecycle (cohort_date, user_id);
CREATE INDEX IF NOT EXISTS idx_product_lifecycle_referrer
  ON public.product_user_lifecycle (referrer_id) WHERE referrer_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.product_cohort_retention (
  cohort_date date NOT NULL,
  day_number integer NOT NULL CHECK (day_number IN (1, 7, 30)),
  cohort_size integer NOT NULL CHECK (cohort_size >= 0),
  retained_users integer NOT NULL CHECK (retained_users >= 0),
  observed boolean NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cohort_date, day_number)
);

CREATE TABLE IF NOT EXISTS public.product_daily_metrics (
  metric_date date PRIMARY KEY,
  registrations integer NOT NULL DEFAULT 0 CHECK (registrations >= 0),
  activated_users integer NOT NULL DEFAULT 0 CHECK (activated_users >= 0),
  meaningful_events integer NOT NULL DEFAULT 0 CHECK (meaningful_events >= 0),
  creator_events integer NOT NULL DEFAULT 0 CHECK (creator_events >= 0),
  community_events integer NOT NULL DEFAULT 0 CHECK (community_events >= 0),
  referrals_attributed integer NOT NULL DEFAULT 0 CHECK (referrals_attributed >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.arvdoul_refresh_product_daily(p_days integer DEFAULT 7)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today date := public.arvdoul_product_activity_date(now());
  v_from date := v_today - (GREATEST(1, LEAST(365, COALESCE(p_days, 7))) - 1);
  v_rows integer := 0;
BEGIN
  DELETE FROM public.product_daily_activity
  WHERE activity_date BETWEEN v_from AND v_today;

  INSERT INTO public.product_daily_activity (
    activity_date, user_id, event_count, meaningful_event_count, first_event_at, last_event_at
  )
  SELECT
    e.activity_date,
    e.user_id,
    count(*)::integer,
    count(*) FILTER (WHERE public.arvdoul_is_meaningful_product_event(e.event_type))::integer,
    min(e.occurred_at),
    max(e.occurred_at)
  FROM public.product_events e
  WHERE e.activity_date BETWEEN v_from AND v_today
  GROUP BY e.activity_date, e.user_id;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.arvdoul_refresh_product_lifecycle(p_days integer DEFAULT 400)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today date := public.arvdoul_product_activity_date(now());
  v_from date := v_today - (GREATEST(1, LEAST(3650, COALESCE(p_days, 400))) - 1);
  v_rows integer := 0;
BEGIN
  DELETE FROM public.product_user_lifecycle
  WHERE cohort_date BETWEEN v_from AND v_today;

  WITH registered AS (
    SELECT
      e.user_id,
      min(e.occurred_at) AS registered_at,
      (array_agg(e.properties->>'acquisitionSource' ORDER BY e.occurred_at DESC))[1] AS raw_source
    FROM public.product_events e
    WHERE e.event_type = 'registration_completed'
      AND e.activity_date BETWEEN v_from AND v_today
    GROUP BY e.user_id
  ),
  meaningful AS (
    SELECT
      e.user_id,
      min(e.occurred_at) AS first_meaningful_at,
      max(e.occurred_at) AS last_meaningful_at
    FROM public.product_events e
    JOIN registered r ON r.user_id = e.user_id
    WHERE public.arvdoul_is_meaningful_product_event(e.event_type)
    GROUP BY e.user_id
  ),
  referral AS (
    SELECT
      e.user_id,
      (array_agg(e.properties->>'referrerId' ORDER BY e.occurred_at DESC))[1] AS referrer_id
    FROM public.product_events e
    JOIN registered r ON r.user_id = e.user_id
    WHERE e.event_type = 'referral_attributed'
    GROUP BY e.user_id
  )
  INSERT INTO public.product_user_lifecycle (
    user_id, registered_at, cohort_date, activated_at, first_meaningful_at,
    last_meaningful_at, acquisition_source, referrer_id, updated_at
  )
  SELECT
    r.user_id,
    r.registered_at,
    public.arvdoul_product_activity_date(r.registered_at),
    CASE
      WHEN m.first_meaningful_at IS NOT NULL
        AND m.first_meaningful_at <= r.registered_at + interval '7 days'
      THEN m.first_meaningful_at
      ELSE NULL
    END,
    m.first_meaningful_at,
    m.last_meaningful_at,
    CASE
      WHEN ref.referrer_id IS NOT NULL AND ref.referrer_id <> '' THEN 'referral'
      WHEN r.raw_source IS NOT NULL AND r.raw_source <> '' THEN left(r.raw_source, 80)
      ELSE 'organic'
    END,
    NULLIF(ref.referrer_id, ''),
    now()
  FROM registered r
  LEFT JOIN meaningful m ON m.user_id = r.user_id
  LEFT JOIN referral ref ON ref.user_id = r.user_id
  ON CONFLICT (user_id) DO UPDATE SET
    registered_at = EXCLUDED.registered_at,
    cohort_date = EXCLUDED.cohort_date,
    activated_at = EXCLUDED.activated_at,
    first_meaningful_at = EXCLUDED.first_meaningful_at,
    last_meaningful_at = EXCLUDED.last_meaningful_at,
    acquisition_source = EXCLUDED.acquisition_source,
    referrer_id = EXCLUDED.referrer_id,
    updated_at = now();

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.arvdoul_refresh_product_cohorts(p_days integer DEFAULT 90)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today date := public.arvdoul_product_activity_date(now());
  v_from date := v_today - (GREATEST(1, LEAST(3650, COALESCE(p_days, 90))) - 1);
  v_rows integer := 0;
BEGIN
  DELETE FROM public.product_cohort_retention
  WHERE cohort_date BETWEEN v_from AND v_today;

  INSERT INTO public.product_cohort_retention (
    cohort_date, day_number, cohort_size, retained_users, observed, computed_at
  )
  SELECT
    l.cohort_date,
    d.day_number,
    count(*)::integer AS cohort_size,
    count(a.user_id)::integer AS retained_users,
    (l.cohort_date + d.day_number) <= v_today AS observed,
    now()
  FROM public.product_user_lifecycle l
  CROSS JOIN (VALUES (1), (7), (30)) AS d(day_number)
  LEFT JOIN public.product_daily_activity a
    ON a.user_id = l.user_id
   AND a.activity_date = l.cohort_date + d.day_number
  WHERE l.cohort_date BETWEEN v_from AND v_today
  GROUP BY l.cohort_date, d.day_number;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.arvdoul_refresh_product_metrics(p_days integer DEFAULT 90)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today date := public.arvdoul_product_activity_date(now());
  v_from date := v_today - (GREATEST(1, LEAST(365, COALESCE(p_days, 90))) - 1);
  v_rows integer := 0;
BEGIN
  DELETE FROM public.product_daily_metrics
  WHERE metric_date BETWEEN v_from AND v_today;

  INSERT INTO public.product_daily_metrics (
    metric_date, registrations, activated_users, meaningful_events,
    creator_events, community_events, referrals_attributed, updated_at
  )
  SELECT
    d.metric_date,
    COALESCE(r.registrations, 0),
    COALESCE(a.activated_users, 0),
    COALESCE(e.meaningful_events, 0),
    COALESCE(e.creator_events, 0),
    COALESCE(e.community_events, 0),
    COALESCE(e.referrals_attributed, 0),
    now()
  FROM (
    SELECT generate_series(v_from, v_today, interval '1 day')::date AS metric_date
  ) d
  LEFT JOIN (
    SELECT cohort_date, count(*)::integer AS registrations
    FROM public.product_user_lifecycle
    WHERE cohort_date BETWEEN v_from AND v_today
    GROUP BY cohort_date
  ) r ON r.cohort_date = d.metric_date
  LEFT JOIN (
    SELECT public.arvdoul_product_activity_date(activated_at) AS metric_date, count(*)::integer AS activated_users
    FROM public.product_user_lifecycle
    WHERE activated_at IS NOT NULL
      AND public.arvdoul_product_activity_date(activated_at) BETWEEN v_from AND v_today
    GROUP BY 1
  ) a ON a.metric_date = d.metric_date
  LEFT JOIN (
    SELECT
      activity_date AS metric_date,
      count(*) FILTER (WHERE public.arvdoul_is_meaningful_product_event(event_type))::integer AS meaningful_events,
      count(*) FILTER (WHERE event_type IN ('post_created', 'vibe_created'))::integer AS creator_events,
      count(*) FILTER (WHERE event_type = 'community_joined')::integer AS community_events,
      count(*) FILTER (WHERE event_type = 'referral_attributed')::integer AS referrals_attributed
    FROM public.product_events
    WHERE activity_date BETWEEN v_from AND v_today
    GROUP BY activity_date
  ) e ON e.metric_date = d.metric_date;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Report read model
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.arvdoul_get_growth_report(p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_days integer := GREATEST(1, LEAST(90, COALESCE(p_days, 30)));
  v_today date := public.arvdoul_product_activity_date(now());
  v_from date := v_today - (v_days - 1);
  v_cohort_from date := v_today - 89;
  v_summary jsonb;
  v_daily jsonb;
  v_cohorts jsonb;
  v_sources jsonb;
  v_coverage jsonb;
BEGIN
  SELECT jsonb_build_object(
    'registeredUsers', (SELECT count(*) FROM public.product_user_lifecycle),
    'activatedUsers', (SELECT count(*) FROM public.product_user_lifecycle WHERE activated_at IS NOT NULL),
    'returningUsers', (
      SELECT count(*) FROM public.product_user_lifecycle l
      WHERE EXISTS (
        SELECT 1 FROM public.product_daily_activity a
        WHERE a.user_id = l.user_id AND a.activity_date > l.cohort_date
      )
    ),
    'creators', (
      SELECT count(DISTINCT user_id) FROM public.product_events
      WHERE event_type IN ('post_created', 'vibe_created')
    ),
    'communityParticipants', (
      SELECT count(DISTINCT user_id) FROM public.product_events
      WHERE event_type = 'community_joined'
    ),
    'dau', (
      SELECT count(DISTINCT user_id) FROM public.product_daily_activity
      WHERE activity_date = v_today
    ),
    'wau', (
      SELECT count(DISTINCT user_id) FROM public.product_daily_activity
      WHERE activity_date > v_today - 7
    ),
    'mau', (
      SELECT count(DISTINCT user_id) FROM public.product_daily_activity
      WHERE activity_date > v_today - 30
    ),
    'referralsAttributed', (
      SELECT count(*) FROM public.product_events WHERE event_type = 'referral_attributed'
    ),
    'referredActivated', (
      SELECT count(*) FROM public.product_user_lifecycle
      WHERE referrer_id IS NOT NULL AND activated_at IS NOT NULL
    ),
    'referredRetained', (
      SELECT count(*) FROM public.product_user_lifecycle l
      WHERE l.referrer_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.product_daily_activity a
          WHERE a.user_id = l.user_id AND a.activity_date >= l.cohort_date + 7
        )
    )
  ) INTO v_summary;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'date', metric_date,
    'registrations', registrations,
    'activatedUsers', activated_users,
    'meaningfulEvents', meaningful_events,
    'creatorEvents', creator_events,
    'communityEvents', community_events,
    'referralsAttributed', referrals_attributed
  ) ORDER BY metric_date), '[]'::jsonb)
  INTO v_daily
  FROM public.product_daily_metrics
  WHERE metric_date BETWEEN v_from AND v_today;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'cohortDate', cohort_date,
    'dayNumber', day_number,
    'cohortSize', cohort_size,
    'retainedUsers', retained_users,
    'observed', observed
  ) ORDER BY cohort_date, day_number), '[]'::jsonb)
  INTO v_cohorts
  FROM public.product_cohort_retention
  WHERE cohort_date BETWEEN v_cohort_from AND v_today;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'source', acquisition_source,
    'users', users,
    'activated', activated
  ) ORDER BY users DESC), '[]'::jsonb)
  INTO v_sources
  FROM (
    SELECT
      acquisition_source,
      count(*)::integer AS users,
      count(*) FILTER (WHERE activated_at IS NOT NULL)::integer AS activated
    FROM public.product_user_lifecycle
    GROUP BY acquisition_source
  ) s;

  SELECT jsonb_build_object(
    'firstEventDate', (SELECT min(activity_date) FROM public.product_events),
    'lastAggregatedAt', (SELECT max(updated_at) FROM public.product_daily_metrics),
    'lastEventAt', (SELECT max(occurred_at) FROM public.product_events),
    'incompleteCohorts', (
      SELECT count(*) FROM public.product_cohort_retention
      WHERE cohort_date BETWEEN v_cohort_from AND v_today AND observed = false
    )
  ) INTO v_coverage;

  RETURN jsonb_build_object(
    'success', true,
    'timezone', 'Africa/Lagos',
    'period', jsonb_build_object('from', v_from, 'to', v_today, 'days', v_days),
    'summary', v_summary,
    'daily', v_daily,
    'cohorts', v_cohorts,
    'acquisitionSources', v_sources,
    'coverage', v_coverage,
    'generatedAt', now()
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Stable referral codes (raw uid remains a backwards-compatible input)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.referral_codes (
  code text PRIMARY KEY CHECK (code ~ '^[A-Z0-9]{6,12}$'),
  user_id text NOT NULL UNIQUE CHECK (char_length(user_id) BETWEEN 1 AND 128),
  source text NOT NULL DEFAULT 'profile' CHECK (char_length(source) <= 40),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.arvdoul_ensure_referral_code(p_user_id text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id text := left(trim(COALESCE(p_user_id, '')), 128);
  v_code text;
  v_existing text;
  v_attempt integer;
BEGIN
  IF char_length(v_user_id) < 1 THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  SELECT code INTO v_existing
  FROM public.referral_codes
  WHERE user_id = v_user_id AND is_active = true;
  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  FOR v_attempt IN 1..10 LOOP
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text || v_user_id || v_attempt::text), 1, 8));
    INSERT INTO public.referral_codes (code, user_id)
    VALUES (v_code, v_user_id)
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
      RETURN v_code;
    END IF;
    SELECT code INTO v_existing
    FROM public.referral_codes
    WHERE user_id = v_user_id AND is_active = true;
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;
  END LOOP;

  RAISE EXCEPTION 'could not allocate a referral code';
END;
$$;

CREATE OR REPLACE FUNCTION public.arvdoul_resolve_referral_code(p_code text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT user_id
  FROM public.referral_codes
  WHERE code = upper(trim(COALESCE(p_code, '')))
    AND is_active = true
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.arvdoul_get_referral_summary(p_user_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id text := left(trim(COALESCE(p_user_id, '')), 128);
  v_code text;
  v_attributed integer;
  v_activated integer;
  v_retained integer;
BEGIN
  SELECT code INTO v_code
  FROM public.referral_codes
  WHERE user_id = v_user_id AND is_active = true;

  -- Attributed is read from the event ledger so a just-attributed invite is
  -- visible before the hourly lifecycle refresh catches up.
  SELECT count(*)::integer INTO v_attributed
  FROM public.product_events
  WHERE user_id = v_user_id AND event_type = 'referral_received';

  SELECT count(*) FILTER (WHERE activated_at IS NOT NULL)::integer,
         count(*) FILTER (
           WHERE EXISTS (
             SELECT 1 FROM public.product_daily_activity a
             WHERE a.user_id = l.user_id AND a.activity_date >= l.cohort_date + 7
           )
         )::integer
  INTO v_activated, v_retained
  FROM public.product_user_lifecycle l
  WHERE l.referrer_id = v_user_id;

  RETURN jsonb_build_object(
    'code', v_code,
    'attributed', COALESCE(v_attributed, 0),
    'activated', COALESCE(v_activated, 0),
    'retained', COALESCE(v_retained, 0),
    'opened', NULL,
    'openedTracked', false
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Privileges and RLS: service role only
-- ---------------------------------------------------------------------------
ALTER TABLE public.product_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_daily_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_user_lifecycle ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_cohort_retention ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_daily_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.product_events, public.product_daily_activity,
  public.product_user_lifecycle, public.product_cohort_retention,
  public.product_daily_metrics, public.referral_codes
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.product_events TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_daily_activity,
  public.product_user_lifecycle, public.product_cohort_retention,
  public.product_daily_metrics TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.referral_codes TO service_role;

REVOKE ALL ON FUNCTION public.arvdoul_product_activity_date(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_is_meaningful_product_event(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_record_product_event(text, text, text, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_refresh_product_daily(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_refresh_product_lifecycle(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_refresh_product_cohorts(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_refresh_product_metrics(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_get_growth_report(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_get_referral_summary(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_ensure_referral_code(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_resolve_referral_code(text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.arvdoul_product_activity_date(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_is_meaningful_product_event(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_record_product_event(text, text, text, text, text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_refresh_product_daily(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_refresh_product_lifecycle(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_refresh_product_cohorts(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_refresh_product_metrics(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_get_growth_report(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_get_referral_summary(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_ensure_referral_code(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_resolve_referral_code(text) TO service_role;

INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('product_analytics_aggregation', '15 * * * *', 'outbox-worker', true),
  ('user_event_retention', '30 4 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;

COMMIT;
