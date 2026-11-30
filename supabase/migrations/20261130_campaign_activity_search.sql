-- Server-side search for a campaign's activity list. Previously the search ran in the API after
-- a page of 20 visits had been fetched, so it only searched that page and the total ignored it.
--
-- Read-only: this creates one function and changes no data. Apply it before deploying the code
-- that calls it; until then the API falls back to the previous (page-only) search.
--
-- Matches the same fields the old search did: outlet name, customer (contact person), area,
-- products (sale lines and task products), agent name and status (converted / onboarded).
-- Location coordinates are no longer searchable.

create or replace function public.search_campaign_visit_ids(
  p_organization_id uuid,
  p_campaign_id uuid,
  p_search text,
  p_date_from timestamptz default null,
  p_date_to timestamptz default null,
  p_outcome text default null,
  p_area text default null,
  p_limit int default 20,
  p_offset int default 0
)
returns table (visit_id uuid, total_count bigint)
language sql
stable
security invoker
set search_path = public
as $$
  with params as (
    select '%' || replace(replace(replace(trim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pattern
  ),
  -- The campaign's sales are scanned once each and matched by hash below. Checking sales per
  -- visit with EXISTS cost one index lookup per visit per check (about 9 s on a 30k-visit
  -- campaign). Sales without a campaign_id are not searched by product.
  product_match_visits as (
    select distinct s.visit_id
    from public.sales s, params
    where s.organization_id = p_organization_id
      and s.campaign_id = p_campaign_id
      and s.visit_id is not null
      and s.product_name ilike params.pattern
  ),
  converted_visits as (
    select distinct s.visit_id
    from public.sales s, params
    where s.organization_id = p_organization_id
      and s.campaign_id = p_campaign_id
      and s.visit_id is not null
      and (s.quantity > 0 or coalesce(s.sales_value, 0) > 0)
      and ('converted' ilike params.pattern or 'onboarded' ilike params.pattern)
  ),
  matches as (
    select v.id, v.created_at
    from public.visits v
    cross join params
    left join public.outlets o on o.id = v.outlet_id
    left join public.profiles p on p.user_id = v.agent_id
    where v.organization_id = p_organization_id
      and v.campaign_id = p_campaign_id
      and (p_date_from is null or v.created_at >= p_date_from)
      and (p_date_to is null or v.created_at <= p_date_to)
      and (p_outcome is null or v.outcome = p_outcome)
      and (p_area is null or v.lga = p_area)
      and (
        o.name ilike params.pattern
        or o.contact_person ilike params.pattern
        or coalesce(v.lga, o.lga) ilike params.pattern
        or p.full_name ilike params.pattern
        or v.id in (select visit_id from product_match_visits)
        or exists (
          select 1
          from jsonb_array_elements(
            case when jsonb_typeof(v.task_payload -> 'activities') = 'array'
              then v.task_payload -> 'activities' else '[]'::jsonb end
          ) as activity
          where coalesce(activity -> 'payload' ->> 'productName', activity -> 'payload' ->> 'product') ilike params.pattern
        )
        or ('converted' ilike params.pattern and v.id in (select visit_id from converted_visits))
        or ('onboarded' ilike params.pattern and v.id not in (select visit_id from converted_visits))
      )
  )
  select m.id, count(*) over () as total_count
  from matches m
  order by m.created_at desc, m.id desc
  limit greatest(1, least(p_limit, 100))
  offset greatest(0, p_offset);
$$;

revoke execute on function public.search_campaign_visit_ids(uuid, uuid, text, timestamptz, timestamptz, text, text, int, int)
  from public, anon, authenticated;
grant execute on function public.search_campaign_visit_ids(uuid, uuid, text, timestamptz, timestamptz, text, text, int, int)
  to service_role;
