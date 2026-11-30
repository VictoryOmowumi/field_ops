import type { SupabaseClient } from "@supabase/supabase-js";

import { DEFAULT_ORGANIZATION_TIME_ZONE } from "@/lib/server/query-window";

/** The organisation's configured IANA time zone (organizations.timezone), used for date filters. */
export async function getOrganizationTimeZone(supabase: SupabaseClient, organizationId: string) {
  const { data } = await supabase.from("organizations").select("timezone").eq("id", organizationId).maybeSingle();
  return (data?.timezone as string | null | undefined) || DEFAULT_ORGANIZATION_TIME_ZONE;
}
