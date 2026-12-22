-- Campaign analytics limited delivery events to the newest 5000 rows and used
-- that page to compute "reach". A busy campaign under-reported reach and the
-- number looked like an authoritative total. Count distinct viewers in SQL so
-- the total is independent of the analytics page size.

CREATE OR REPLACE FUNCTION public.arvdoul_ad_campaign_reach(p_campaign_id uuid)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COUNT(DISTINCT viewer_uid)::bigint
  FROM public.ad_delivery_events
  WHERE campaign_id = p_campaign_id
    AND event_type = 'impression'
    AND viewer_uid IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_ad_campaign_reach(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_ad_campaign_reach(uuid) TO service_role;
