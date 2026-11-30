"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";

import { supabaseClient } from "@/lib/supabase/client";
import {
  buildCreateRepPayload,
  createDefaultRepFormValues,
  type RepFormValues,
  validateRepForm,
} from "@/lib/admin/rep-form";
import type {
  CampaignAnalyticsSummary,
  CampaignEvidenceItem,
  CampaignEvidencePagination,
  CampaignMapPoint,
  CampaignShareLink,
} from "@/types/campaign-intelligence";

type Campaign = {
  id: string;
  organization_id: string;
  name: string;
  campaign_type: string | null;
  description: string | null;
  start_date: string | null;
  end_date: string | null;
  status: "draft" | "active" | "completed" | "archived" | "cancelled";
  state: string | null;
  lga: string | null;
  target_outlets: number | null;
  target_conversions: number | null;
  expected_reps: number | null;
  outlet_types: string[];
  products: Array<{ sku?: string; name?: string; price?: number | null }>;
  form_requirements: Record<string, boolean>;
  runtime_form_config?: Record<string, unknown>;
  campaign_tasks?: string[];
  supervisor_user_ids?: string[];
  created_at: string;
};

type AdminUser = {
  id: string;
  name: string;
  displayName?: string;
  email?: string | null;
  organizationRole?: "org_admin" | "supervisor" | "agent";
  status?: "active" | "inactive" | "invited" | "suspended";
};

type CampaignAssignment = {
  id: string;
  user_id: string;
  role: "agent" | "supervisor";
  status: string;
};

type CampaignActivity = {
  id: string;
  type: "visit" | "sale";
  taskType?: string;
  status: string;
  customer?: string;
  outlet: string;
  area?: string;
  products?: string;
  location?: string;
  actor: string;
  createdAt: string;
  taskPayload?: Record<string, unknown> | null;
  saleCount?: number;
  saleLines?: Array<{ id: string; product_name: string | null; quantity: number | null }>;
};

export function useCampaignDetailsPage(campaignId?: string) {
  const router = useRouter();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [markingComplete, setMarkingComplete] = useState(false);
  const [assignments, setAssignments] = useState<CampaignAssignment[]>([]);
  const [activities, setActivities] = useState<CampaignActivity[]>([]);
  const [activitiesTotal, setActivitiesTotal] = useState(0);
  const [activityPage, setActivityPage] = useState(1);
  const [activitySearch, setActivitySearch] = useState("");
  const [activityStatusFilter, setActivityStatusFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [savingAssignments, setSavingAssignments] = useState(false);
  const [registerRepOpen, setRegisterRepOpen] = useState(false);
  const [registerRepSubmitting, setRegisterRepSubmitting] = useState(false);
  const [registerRepError, setRegisterRepError] = useState<string | null>(null);
  const [registerRepForm, setRegisterRepForm] = useState<RepFormValues>(createDefaultRepFormValues);
  const [exportingActivities, setExportingActivities] = useState(false);
  const [summary, setSummary] = useState<CampaignAnalyticsSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [mapPoints, setMapPoints] = useState<CampaignMapPoint[]>([]);
  type DateWindow = { dateFrom: string | null; dateTo: string | null; isDefaultWindow: boolean };
  const [activitiesDateWindow, setActivitiesDateWindow] = useState<DateWindow | null>(null);
  const [mapDateWindow, setMapDateWindow] = useState<DateWindow | null>(null);
  const [pendingRequests, setPendingRequests] = useState(0);
  const refreshing = pendingRequests > 0;
  // Responses can arrive out of order when the filters change quickly. Only the latest request
  // may update state, so an older response (e.g. before a date was set) never overwrites it.
  const latestActivitiesRequest = useRef(0);
  const latestIntelligenceRequest = useRef(0);
  const [evidence, setEvidence] = useState<CampaignEvidenceItem[]>([]);
  const [evidencePagination, setEvidencePagination] = useState<CampaignEvidencePagination>({
    page: 1,
    pageSize: 20,
    total: 0,
    hasMore: false,
  });
  const [loadingMoreEvidence, setLoadingMoreEvidence] = useState(false);
  const [shareLinks, setShareLinks] = useState<CampaignShareLink[]>([]);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [shareExpiresAt, setShareExpiresAt] = useState(() => {
    const value = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
    return value.toISOString().slice(0, 10);
  });
  const [shareRecipientEmail, setShareRecipientEmail] = useState("");
  const [generatedShareUrl, setGeneratedShareUrl] = useState<string | null>(null);
  const [creatingShareLink, setCreatingShareLink] = useState(false);
  const [sendingShareLink, setSendingShareLink] = useState(false);
  const [deletingCampaign, setDeletingCampaign] = useState(false);
  const [deletingEvidenceId, setDeletingEvidenceId] = useState<string | null>(null);
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [selectedSupervisors, setSelectedSupervisors] = useState<string[]>([]);

  const supervisors = useMemo(
    () => users.filter((user) => user.organizationRole === "supervisor" || user.organizationRole === "org_admin"),
    [users]
  );
  const agents = useMemo(() => users.filter((user) => user.organizationRole === "agent"), [users]);
  const registerCampaignOptions = useMemo(
    () => (campaign && campaign.status !== "completed" ? [{ id: campaign.id, name: campaign.name }] : []),
    [campaign]
  );

  const loadActivities = useCallback(
    async (token: string, nextPage: number, nextSearch: string, nextStatus: string) => {
      if (!campaignId) return;
      const requestId = ++latestActivitiesRequest.current;
      setPendingRequests((n) => n + 1);
      try {
        const params = new URLSearchParams({
          page: String(nextPage),
          pageSize: "20",
        });
        if (nextSearch.trim()) params.set("search", nextSearch.trim());
        if (nextStatus !== "all") params.set("status", nextStatus);
        if (dateFrom) params.set("dateFrom", dateFrom);
        if (dateTo) params.set("dateTo", dateTo);
        const response = await fetch(`/api/admin/campaigns/${campaignId}/activities?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const result = (await response.json()) as {
          success: boolean;
          activities?: CampaignActivity[];
          total?: number;
          message?: string;
          appliedDateWindow?: DateWindow;
        };
        if (requestId !== latestActivitiesRequest.current) return;
        if (!response.ok || !result.success) {
          toast.error(result.message ?? "Failed to load campaign activities.");
          return;
        }
        setActivities(result.activities ?? []);
        setActivitiesTotal(result.total ?? 0);
        setActivitiesDateWindow(result.appliedDateWindow ?? null);
      } finally {
        setPendingRequests((n) => n - 1);
      }
    },
    [campaignId, dateFrom, dateTo]
  );

  const loadCampaignIntelligence = useCallback(
    async (token: string) => {
      if (!campaignId) return;
      const requestId = ++latestIntelligenceRequest.current;
      setPendingRequests((n) => n + 1);
      try {
      const [analyticsResponse, evidenceResponse, shareLinksResponse] = await Promise.all([
        fetch(`/api/admin/campaigns/${campaignId}/analytics?${new URLSearchParams({
          ...(dateFrom ? { dateFrom } : {}),
          ...(dateTo ? { dateTo } : {}),
          mapPage: "1",
          mapPageSize: "200",
        }).toString()}`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`/api/admin/campaigns/${campaignId}/evidence?${new URLSearchParams({
          page: "1",
          pageSize: "20",
          ...(dateFrom ? { dateFrom } : {}),
          ...(dateTo ? { dateTo } : {}),
        }).toString()}`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`/api/admin/campaigns/${campaignId}/share-links`, { headers: { Authorization: `Bearer ${token}` } }),
      ]);

      const analyticsResult = (await analyticsResponse.json()) as {
        success: boolean;
        message?: string;
        summary?: CampaignAnalyticsSummary;
        mapPoints?: CampaignMapPoint[];
        mapAppliedDateWindow?: DateWindow;
      };
      if (requestId !== latestIntelligenceRequest.current) return;
      if (analyticsResponse.ok && analyticsResult.success) {
        setSummary(analyticsResult.summary ?? null);
        setMapPoints(analyticsResult.mapPoints ?? []);
        setMapDateWindow(analyticsResult.mapAppliedDateWindow ?? null);
        setSummaryError(null);
      } else {
        setSummaryError(analyticsResult.message ?? "Failed to load campaign analytics.");
        toast.error(analyticsResult.message ?? "Failed to load campaign analytics.");
      }

      const evidenceResult = (await evidenceResponse.json()) as {
        success: boolean;
        evidence?: CampaignEvidenceItem[];
        pagination?: CampaignEvidencePagination;
      };
      if (evidenceResponse.ok && evidenceResult.success) {
        setEvidence(evidenceResult.evidence ?? []);
        setEvidencePagination(
          evidenceResult.pagination ?? { page: 1, pageSize: 20, total: evidenceResult.evidence?.length ?? 0, hasMore: false }
        );
      }

      const shareLinksResult = (await shareLinksResponse.json()) as { success: boolean; shareLinks?: CampaignShareLink[] };
      if (shareLinksResponse.ok && shareLinksResult.success) setShareLinks(shareLinksResult.shareLinks ?? []);
      } finally {
        setPendingRequests((n) => n - 1);
      }
    },
    [campaignId, dateFrom, dateTo]
  );

  async function loadMoreEvidence() {
    if (!campaignId || !evidencePagination.hasMore || loadingMoreEvidence) return;
    const { data } = await supabaseClient.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;

    setLoadingMoreEvidence(true);
    try {
      const nextPage = evidencePagination.page + 1;
      const response = await fetch(
        `/api/admin/campaigns/${campaignId}/evidence?${new URLSearchParams({
          page: String(nextPage),
          pageSize: String(evidencePagination.pageSize),
          ...(dateFrom ? { dateFrom } : {}),
          ...(dateTo ? { dateTo } : {}),
        }).toString()}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const result = (await response.json()) as {
        success: boolean;
        evidence?: CampaignEvidenceItem[];
        pagination?: CampaignEvidencePagination;
        message?: string;
      };
      if (!response.ok || !result.success) {
        toast.error(result.message ?? "Failed to load more evidence.");
        return;
      }
      const nextItems = result.evidence ?? [];
      setEvidence((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const merged = [...prev];
        for (const item of nextItems) {
          if (seen.has(item.id)) continue;
          merged.push(item);
          seen.add(item.id);
        }
        return merged;
      });
      if (result.pagination) setEvidencePagination(result.pagination);
    } finally {
      setLoadingMoreEvidence(false);
    }
  }

  useEffect(() => {
    async function loadCampaign() {
      if (!campaignId) {
        setLoading(false);
        return;
      }
      const { data } = await supabaseClient.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setLoading(false);
        toast.error("Session expired. Please sign in again.");
        return;
      }

      const [campaignResponse, usersResponse, assignmentsResponse] = await Promise.all([
        fetch(`/api/admin/campaigns/${campaignId}`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/admin/users?pageSize=all", { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`/api/admin/campaigns/${campaignId}/assignments`, { headers: { Authorization: `Bearer ${token}` } }),
      ]);

      const campaignResult = (await campaignResponse.json()) as { success: boolean; message?: string; campaign?: Campaign };
      const usersResult = (await usersResponse.json()) as { success: boolean; users?: AdminUser[] };
      const assignmentsResult = (await assignmentsResponse.json()) as {
        success: boolean;
        assignments?: CampaignAssignment[];
      };

      setLoading(false);
      if (!campaignResponse.ok || !campaignResult.success || !campaignResult.campaign) {
        toast.error(campaignResult.message ?? "Failed to load campaign.");
        return;
      }

      setCampaign(campaignResult.campaign);
      if (usersResponse.ok && usersResult.success) setUsers(usersResult.users ?? []);
      if (assignmentsResponse.ok && assignmentsResult.success) {
        const nextAssignments = assignmentsResult.assignments ?? [];
        setAssignments(nextAssignments);
        setSelectedAgents(nextAssignments.filter((row) => row.role === "agent").map((row) => row.user_id));
        setSelectedSupervisors(nextAssignments.filter((row) => row.role === "supervisor").map((row) => row.user_id));
      }
      // Activities and analytics are loaded by the filter effect below, which also runs on mount.
      // Loading them here too re-fetched the whole campaign on every date change.
    }

    void loadCampaign();
  }, [campaignId]);

  useEffect(() => {
    async function reloadForDateRange() {
      if (!campaignId) return;
      const { data } = await supabaseClient.auth.getSession();
      const token = data.session?.access_token;
      if (!token) return;
      await Promise.all([loadActivities(token, 1, activitySearch, activityStatusFilter), loadCampaignIntelligence(token)]);
      setActivityPage(1);
    }
    void reloadForDateRange();
  }, [campaignId, dateFrom, dateTo, loadActivities, loadCampaignIntelligence, activitySearch, activityStatusFilter]);

  async function refreshAssignableUsersAndAssignments(token: string) {
    if (!campaignId) return;
    const [usersResponse, assignmentsResponse] = await Promise.all([
      fetch("/api/admin/users?pageSize=all", { headers: { Authorization: `Bearer ${token}` } }),
      fetch(`/api/admin/campaigns/${campaignId}/assignments`, { headers: { Authorization: `Bearer ${token}` } }),
    ]);

    const usersResult = (await usersResponse.json()) as { success: boolean; users?: AdminUser[] };
    const assignmentsResult = (await assignmentsResponse.json()) as { success: boolean; assignments?: CampaignAssignment[] };

    if (usersResponse.ok && usersResult.success) {
      setUsers(usersResult.users ?? []);
    }
    if (assignmentsResponse.ok && assignmentsResult.success) {
      const nextAssignments = assignmentsResult.assignments ?? [];
      setAssignments(nextAssignments);
    }
  }

  async function launchCampaign() {
    if (!campaign) return;
    setLaunching(true);
    const { data } = await supabaseClient.auth.getSession();
    const token = data.session?.access_token;
    if (!token) {
      setLaunching(false);
      toast.error("Session expired. Please sign in again.");
      return;
    }

    const response = await fetch(`/api/admin/campaigns/${campaign.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "launch" }),
    });
    const result = (await response.json()) as { success: boolean; message?: string; campaign?: Campaign };
    setLaunching(false);
    if (!response.ok || !result.success || !result.campaign) {
      toast.error(result.message ?? "Failed to launch campaign.");
      return;
    }
    setCampaign(result.campaign);
    toast.success("Campaign is now live.");
  }

  async function markCampaignComplete() {
    if (!campaign) return;
    setMarkingComplete(true);
    const { data } = await supabaseClient.auth.getSession();
    const token = data.session?.access_token;
    if (!token) {
      setMarkingComplete(false);
      toast.error("Session expired. Please sign in again.");
      return;
    }

    const response = await fetch(`/api/admin/campaigns/${campaign.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: "completed" }),
    });
    const result = (await response.json()) as { success: boolean; message?: string; campaign?: Campaign };
    setMarkingComplete(false);
    if (!response.ok || !result.success || !result.campaign) {
      toast.error(result.message ?? "Failed to mark campaign complete.");
      return;
    }
    setCampaign(result.campaign);
    toast.success("Campaign marked as completed.");
  }

  async function deleteCampaign() {
    if (!campaignId) return;
    setDeletingCampaign(true);
    const { data } = await supabaseClient.auth.getSession();
    const token = data.session?.access_token;
    if (!token) {
      setDeletingCampaign(false);
      toast.error("Session expired. Please sign in again.");
      return;
    }
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = (await response.json()) as { success: boolean; message?: string };
      if (!response.ok || !result.success) {
        toast.error(result.message ?? "Failed to delete campaign.");
        return;
      }
      toast.success("Campaign deleted.");
      router.push("/admin/campaigns");
    } finally {
      setDeletingCampaign(false);
    }
  }

  async function downloadCampaignActivitiesExport() {
    if (!campaign?.id) return;
    setExportingActivities(true);
    try {
      const { data } = await supabaseClient.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Session expired. Please sign in again.");

      const params = new URLSearchParams({
        type: "campaign-activities",
        campaignId: campaign.id,
      });
      // The export endpoint defaults to a 30-day window when no dates are given — fine for an
      // in-progress campaign, but a raw-data export of a completed/archived one should cover its
      // full lifetime by default, not silently get truncated to the last 30 days.
      const isFinished = campaign.status === "completed" || campaign.status === "archived";
      const effectiveDateFrom = dateFrom || (isFinished ? campaign.start_date : null);
      const effectiveDateTo = dateTo || (isFinished ? new Date().toISOString().slice(0, 10) : null);
      if (effectiveDateFrom) params.set("dateFrom", effectiveDateFrom);
      if (effectiveDateTo) params.set("dateTo", effectiveDateTo);
      const response = await fetch(`/api/admin/reports/export?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message ?? "Failed to export campaign activities.");
      }
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "campaign-activities.csv";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.URL.revokeObjectURL(url);
      toast.success("Export downloaded.");
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setExportingActivities(false);
    }
  }

  async function refreshShareLinks() {
    if (!campaignId) return;
    const { data } = await supabaseClient.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;
    const response = await fetch(`/api/admin/campaigns/${campaignId}/share-links`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const result = (await response.json()) as { success: boolean; shareLinks?: CampaignShareLink[] };
    if (response.ok && result.success) setShareLinks(result.shareLinks ?? []);
  }

  async function createShareLink(sendEmail: boolean) {
    if (!campaignId) return;
    if (sendEmail && !shareRecipientEmail.trim()) {
      toast.error("Recipient email is required when sending.");
      return;
    }
    if (sendEmail) setSendingShareLink(true);
    else setCreatingShareLink(true);

    try {
      const { data } = await supabaseClient.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Session expired. Please sign in again.");

      const response = await fetch(`/api/admin/campaigns/${campaignId}/share-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          expiresAt: `${shareExpiresAt}T23:59:59.999Z`,
          recipientEmail: shareRecipientEmail.trim() || null,
          sendEmail,
        }),
      });
      const result = (await response.json()) as { success: boolean; message?: string; shareLink?: CampaignShareLink };
      if (!response.ok || !result.success || !result.shareLink) throw new Error(result.message ?? "Failed to create share link.");
      if (result.shareLink.shareUrl) setGeneratedShareUrl(result.shareLink.shareUrl);
      setShareLinks((prev) => [result.shareLink as CampaignShareLink, ...prev]);
      toast.success(sendEmail ? "Share link sent successfully." : "Share link generated.");
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setCreatingShareLink(false);
      setSendingShareLink(false);
    }
  }

  async function revokeShareLink(shareId: string) {
    if (!campaignId) return;
    const { data } = await supabaseClient.auth.getSession();
    const token = data.session?.access_token;
    if (!token) {
      toast.error("Session expired. Please sign in again.");
      return;
    }
    const response = await fetch(`/api/admin/campaigns/${campaignId}/share-links/${shareId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "revoke" }),
    });
    const result = (await response.json()) as { success: boolean; message?: string; shareLink?: CampaignShareLink };
    if (!response.ok || !result.success || !result.shareLink) {
      toast.error(result.message ?? "Failed to revoke link.");
      return;
    }
    setShareLinks((prev) => prev.map((item) => (item.id === shareId ? (result.shareLink as CampaignShareLink) : item)));
    toast.success("Share link revoked.");
  }

  async function copyShareUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Share link copied.");
    } catch {
      toast.error("Could not copy share link.");
    }
  }

  async function deleteEvidence(evidenceId: string) {
    const { data } = await supabaseClient.auth.getSession();
    const token = data.session?.access_token;
    if (!token) {
      toast.error("Session expired. Please sign in again.");
      return;
    }
    setDeletingEvidenceId(evidenceId);
    try {
      const response = await fetch(`/api/admin/evidence/${evidenceId}`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ reason: "Removed by admin from campaign evidence gallery" }),
      });
      const result = (await response.json()) as { success: boolean; message?: string; storageWarning?: string | null };
      if (!response.ok || !result.success) {
        toast.error(result.message ?? "Failed to delete evidence.");
        return;
      }
      setEvidence((prev) => prev.filter((item) => item.id !== evidenceId));
      if (result.storageWarning) {
        toast.warning(`Evidence hidden. Storage cleanup warning: ${result.storageWarning}`);
      } else {
        toast.success("Evidence deleted.");
      }
    } finally {
      setDeletingEvidenceId(null);
    }
  }

  function resetAssignDialogFromCurrent() {
    setSelectedAgents(assignments.filter((row) => row.role === "agent").map((row) => row.user_id));
    setSelectedSupervisors(assignments.filter((row) => row.role === "supervisor").map((row) => row.user_id));
  }

  function openAssignDialog() {
    resetAssignDialogFromCurrent();
    setAssignDialogOpen(true);
  }

  function openRegisterRepDialog() {
    setRegisterRepForm(createDefaultRepFormValues());
    setRegisterRepError(null);
    setRegisterRepOpen(true);
  }

  async function submitRegisterRepFromAssignDialog() {
    const validationError = validateRepForm(registerRepForm);
    if (validationError) {
      setRegisterRepError(validationError);
      return;
    }

    setRegisterRepSubmitting(true);
    setRegisterRepError(null);
    try {
      const { data } = await supabaseClient.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Session expired. Please sign in again.");

      const response = await fetch("/api/admin/reps", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(buildCreateRepPayload(registerRepForm)),
      });
      const result = (await response.json()) as {
        success: boolean;
        message?: string;
        rep?: { id: string; userId: string };
      };
      if (!response.ok || !result.success || !result.rep?.userId) {
        throw new Error(result.message ?? "Failed to register rep.");
      }

      await refreshAssignableUsersAndAssignments(token);
      setSelectedAgents((prev) => (prev.includes(result.rep!.userId) ? prev : [...prev, result.rep!.userId]));
      setRegisterRepOpen(false);
      toast.success("Rep registered. Invite sent.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to register rep.";
      setRegisterRepError(message);
      toast.error(message);
    } finally {
      setRegisterRepSubmitting(false);
    }
  }

  function toggleAgent(userId: string) {
    setSelectedAgents((previous) =>
      previous.includes(userId) ? previous.filter((id) => id !== userId) : [...previous, userId]
    );
  }

  function toggleSupervisor(userId: string) {
    setSelectedSupervisors((previous) =>
      previous.includes(userId) ? previous.filter((id) => id !== userId) : [...previous, userId]
    );
  }

  async function saveAssignments() {
    if (!campaignId) return;
    setSavingAssignments(true);
    const { data } = await supabaseClient.auth.getSession();
    const token = data.session?.access_token;
    if (!token) {
      setSavingAssignments(false);
      toast.error("Session expired. Please sign in again.");
      return;
    }

    const response = await fetch(`/api/admin/campaigns/${campaignId}/assignments`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        supervisorUserIds: selectedSupervisors,
        agentUserIds: selectedAgents,
      }),
    });
    const result = (await response.json()) as { success: boolean; message?: string };
    setSavingAssignments(false);
    if (!response.ok || !result.success) {
      toast.error(result.message ?? "Failed to save assignments.");
      return;
    }

    const nextAssignments: CampaignAssignment[] = [
      ...selectedAgents.map((userId, index) => ({
        id: `local-${userId}-${index}`,
        user_id: userId,
        role: "agent" as const,
        status: "active",
      })),
      ...selectedSupervisors.map((userId, index) => ({
        id: `local-supervisor-${userId}-${index}`,
        user_id: userId,
        role: "supervisor" as const,
        status: "active",
      })),
    ];
    setAssignments(nextAssignments);
    setCampaign((previous) => (previous ? { ...previous, supervisor_user_ids: selectedSupervisors } : previous));
    setAssignDialogOpen(false);
    toast.success("Assignments updated.");
  }

  const supervisorNames = useMemo(() => {
    const supervisorIds = assignments
      .filter((row) => row.role === "supervisor")
      .map((row) => row.user_id);
    if (supervisorIds.length === 0) return "-";
    return supervisorIds
      .map((id) => {
        const found = users.find((user) => user.id === id);
        return found?.displayName ?? found?.name ?? id;
      })
      .join(", ");
  }, [assignments, users]);

  const assignedRepRows = useMemo(
    () =>
      assignments
        .filter((row) => row.role === "agent")
        .map((row) => {
          const user = users.find((candidate) => candidate.id === row.user_id);
          return {
            id: row.id,
            userId: row.user_id,
            name: user?.displayName ?? user?.name ?? row.user_id,
            email: user?.email ?? "-",
            role: user?.organizationRole ?? "agent",
            status: user?.status ?? row.status,
          };
        }),
    [assignments, users]
  );

  const supervisorRows = useMemo(
    () =>
      assignments
        .filter((row) => row.role === "supervisor")
        .map((row, index) => {
          const user = users.find((candidate) => candidate.id === row.user_id);
          return {
            id: row.id || `supervisor-${row.user_id}-${index}`,
            userId: row.user_id,
            name: user?.displayName ?? user?.name ?? row.user_id,
            email: user?.email ?? "-",
            status: user?.status ?? row.status,
          };
        }),
    [assignments, users]
  );

  return {
    campaign,
    loading,
    launching,
    markingComplete,
    exportingActivities,
    refreshing,
    summary,
    summaryError,
    mapPoints,
    activitiesDateWindow,
    mapDateWindow,
    supervisorNames,
    supervisorRows,
    assignedRepRows,
    evidence,
    activities,
    activitiesTotal,
    activityPage,
    activitySearch,
    activityStatusFilter,
    dateFrom,
    dateTo,
    assignDialogOpen,
    selectedSupervisors,
    supervisors,
    agents,
    selectedAgents,
    savingAssignments,
    registerRepOpen,
    registerRepSubmitting,
    registerRepError,
    registerRepForm,
    registerCampaignOptions,
    shareDialogOpen,
    shareExpiresAt,
    shareRecipientEmail,
    creatingShareLink,
    sendingShareLink,
    deletingCampaign,
    evidencePagination,
    loadingMoreEvidence,
    deletingEvidenceId,
    generatedShareUrl,
    shareLinks,
    setActivityPage,
    setActivitySearch,
    setActivityStatusFilter,
    setDateFrom,
    setDateTo,
    setAssignDialogOpen,
    toggleSupervisor,
    setShareDialogOpen,
    setShareExpiresAt,
    setShareRecipientEmail,
    loadActivities,
    launchCampaign,
    markCampaignComplete,
    deleteCampaign,
    downloadCampaignActivitiesExport,
    createShareLink,
    copyShareUrl,
    revokeShareLink,
    deleteEvidence,
    loadMoreEvidence,
    refreshShareLinks,
    openAssignDialog,
    openRegisterRepDialog,
    setRegisterRepOpen,
    setRegisterRepForm,
    submitRegisterRepFromAssignDialog,
    resetAssignDialogFromCurrent,
    toggleAgent,
    saveAssignments,
  };
}
