import { ApiResponse, ApiError } from "../types";
import {
  Tournament,
  CreateTournamentRequest,
  TournamentFilters,
} from "../types/tournament";
import {
  Match,
  MatchFilters,
  ReportScoreRequest,
  MatchInvite,
} from "../types/match";
import {
  Proposal,
  CreateProposalDto,
} from "../types/governance";
import {
  Dispute,
  ResolveDisputePayload,
  AuditLog,
  AuditLogFilters,
  PaginatedAuditLogs,
  KycReview,
  KycFilters,
  ProcessKycPayload,
} from "../types/admin";
import {
  Achievement,
  PlayerAchievementsResponse,
  AchievementStats,
  AchievementUnlockedEvent,
  ShareAchievementResponse,
} from "../types/achievement";
import {
  LeaderboardResponse,
  PlayerRankResponse,
  RankHistory,
  SeasonalLeaderboard,
  LeaderboardStats,
} from "../types/leaderboard";
import {
  Friend,
  FriendRequest,
  Message,
  Conversation,
  Party,
  PartyInvite,
  OnlineStatus,
  FriendsListResponse,
  SocialUser,
} from "../types/social";
import { AuthApiError } from "./authErrors";
import { API_BASE } from "./constants";
import { pinnedFetch } from "../api/certificatePinning";

// ---------------------------------------------------------------------------
// ApiClient
//
// Tokens are stored exclusively in httpOnly cookies set by the server.
// This file never reads or writes localStorage / sessionStorage for auth.
// All fetch calls use `credentials: "include"` so the browser automatically
// attaches the auth_token and auth_refresh_token cookies.
// ---------------------------------------------------------------------------

/** An active login session as returned by `GET /auth/sessions`. */
export interface AuthSession {
  id: string;
  device_name: string | null;
  ip_address: string | null;
  location: string | null;
  last_active_at: string;
  is_current: boolean;
}

interface GovernanceProposalsPage {
  data: Proposal[];
  total: number;
  page: number;
  pageSize?: number;
  limit?: number;
  totalPages: number;
}

class ApiClient {
  private baseURL: string;

  // Shared in-flight refresh promise so parallel 401s share a single call.
  private refreshPromise: Promise<number> | null = null;
  public isRefreshing = false;

  // Callback set by useAuth so the client can trigger logout + redirect when
  // a refresh attempt itself fails.
  private onAuthFailure?: () => void;

  constructor(baseURL: string = "/api") {
    this.baseURL = baseURL;
  }

  /** Called once by AuthProvider so the client knows how to log the user out. */
  setOnAuthFailure(callback: () => void): void {
    this.onAuthFailure = callback;
  }

  /**
   * Silently refresh the access token.
   *
   * The browser sends the `auth_refresh_token` cookie automatically.
   * The server validates it, rotates both cookies (access + refresh), and
   * returns `{ expires_in }`.
   *
   * Returns the new access token TTL in seconds (useful for scheduling the
   * next proactive refresh).  Multiple concurrent callers share one request.
   */
  async refreshAccessToken(): Promise<number> {
    if (this.refreshPromise) return this.refreshPromise;

    this.isRefreshing = true;
    this.refreshPromise = (async () => {
      const url = `${this.baseURL}/auth/refresh`;
      const response = await pinnedFetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        // No body needed — the refresh token arrives as a cookie.
        body: JSON.stringify({}),
      });

      if (!response.ok) {
        throw new Error("Refresh failed");
      }

      const data = await response.json() as { expires_in: number };
      return data.expires_in ?? 900;
    })().finally(() => {
      this.isRefreshing = false;
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
    _isRetry = false,
  ): Promise<T> {
    const url = `${this.baseURL}${endpoint}`;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string>),
    };

    const response = await pinnedFetch(url, {
      ...options,
      headers,
      // Always include cookies — the httpOnly auth_token cookie carries the
      // JWT; no Authorization header is needed.
      credentials: "include",
    });

    // Intercept 401 — attempt a silent token refresh and retry once.
    if (response.status === 401 && !_isRetry) {
      try {
        await this.refreshAccessToken();
      } catch {
        // Refresh itself failed — session is unrecoverable.
        this.onAuthFailure?.();
        throw new Error("SESSION_EXPIRED");
      }
      return this.request<T>(endpoint, options, true);
    }

    if (!response.ok) {
      const errorData: ApiError = await response.json().catch(() => ({
        error: "Request failed",
        message: `HTTP ${response.status}`,
        code: "REQUEST_FAILED",
      }));
      // Preserve the server error code/details so callers can branch on them
      // (e.g. WALLET_INSUFFICIENT_FUNDS, #1703). Message is unchanged.
      throw Object.assign(new Error(errorData.message), {
        code: errorData.code,
        status: response.status,
        details: (errorData as unknown as { details?: unknown }).details,
      });
    }

    const data: ApiResponse<T> = await response.json();
    return data.data;
  }

  /**
   * Auth endpoints return `{ user, expires_in }` directly (no `.data` wrapper).
   * Tokens are delivered as httpOnly cookies — this method never sees them.
   */
  private async authRequest<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    const url = `${this.baseURL}${endpoint}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string>),
    };
    const response = await pinnedFetch(url, {
      ...options,
      headers,
      credentials: "include",
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message =
        (json as { error?: { message?: string } })?.error?.message ??
        (json as { message?: string })?.message ??
        `HTTP ${response.status}`;
      const code =
        (json as { error?: { code?: string } })?.error?.code ??
        (json as { code?: string })?.code ??
        "UNKNOWN";
      throw new AuthApiError(message, code);
    }
    return json as T;
  }

  // ── Auth ────────────────────────────────────────────────────────────────────

  /**
   * POST /api/auth/login
   *
   * Server sets `auth_token` + `auth_refresh_token` httpOnly cookies.
   * Response body: `{ user, expires_in }`.
   */
  async login(credentials: { email: string; password: string }) {
    return this.authRequest<{
      user: unknown;
      expires_in: number;
    }>("/auth/login", { method: "POST", body: JSON.stringify(credentials) });
  }

  /**
   * POST /api/auth/register
   *
   * Same cookie behaviour as login.
   * Response body: `{ user, expires_in }`.
   */
  async register(userData: {
    username: string;
    email: string;
    password: string;
  }) {
    return this.authRequest<{
      user: unknown;
      expires_in: number;
    }>("/auth/register", {
      method: "POST",
      body: JSON.stringify(userData),
    });
  }

  /**
   * POST /api/auth/logout
   *
   * Server blacklists the current access token and clears both cookies.
   */
  async logout() {
    return this.authRequest<{ message: string }>("/auth/logout", {
      method: "POST",
    });
  }

  /**
   * GET /api/auth/ws-token
   *
   * Returns a 60-second token for the initial WebSocket auth message.
   * Must be called immediately before opening the socket.
   */
  async getWsToken(): Promise<{ ws_token: string; expires_in: number }> {
    return this.authRequest<{ ws_token: string; expires_in: number }>(
      "/auth/ws-token",
    );
  }

  /** Check whether a username is available for registration/profile updates. */
  async checkUsernameAvailability(
    username: string,
    signal?: AbortSignal,
  ): Promise<{ available: boolean }> {
    return this.request<{ available: boolean }>(
      `/auth/check-username?username=${encodeURIComponent(username)}`,
      { signal },
    );
  }

  async verifyEmail(token: string) {
    return this.authRequest<{ message: string }>("/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  }

  async resendVerificationEmail(email: string) {
    return this.authRequest<{ message: string }>(
      "/auth/resend-verification-email",
      { method: "POST", body: JSON.stringify({ email }) },
    );
  }

  // ── Active sessions (#1705) ───────────────────────────────────────────────────

  /** GET /api/auth/sessions — every active session for the current user. */
  async getSessions(): Promise<AuthSession[]> {
    const res = await this.request<AuthSession[] | { sessions?: AuthSession[]; data?: AuthSession[] }>(
      "/auth/sessions",
    );
    if (Array.isArray(res)) return res;
    return res.sessions ?? res.data ?? [];
  }

  /** DELETE /api/auth/sessions/:id — terminate one session (remote logout). */
  async revokeSession(sessionId: string): Promise<void> {
    await this.request<unknown>(`/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
  }

  /** DELETE /api/auth/sessions — terminate every session except the current one. */
  async revokeOtherSessions(): Promise<void> {
    await this.request<unknown>("/auth/sessions?except=current", {
      method: "DELETE",
    });
  }

  // ── Two-factor authentication (#1560) ─────────────────────────────────────────

  /** GET /api/auth/2fa/status — whether 2FA is currently enabled for the user. */
  async get2FAStatus(): Promise<{ enabled: boolean }> {
    return this.request<{ enabled: boolean }>("/auth/2fa/status");
  }

  /**
   * POST /api/auth/2fa/setup
   *
   * Begins enrollment. Returns the TOTP secret and an `otpauth://` URI the
   * client renders as a QR code (scanned by an authenticator app). 2FA is
   * NOT active yet — the user must confirm a generated code first.
   */
  async setup2FA(): Promise<{ secret: string; otpauthUrl: string }> {
    return this.request<{ secret: string; otpauthUrl: string }>(
      "/auth/2fa/setup",
      { method: "POST" },
    );
  }

  /**
   * POST /api/auth/2fa/confirm
   *
   * Validates the TOTP code generated from the secret returned by
   * `setup2FA`. On success, 2FA becomes active and one-time backup recovery
   * codes are issued (shown to the user exactly once).
   */
  async confirm2FA(code: string): Promise<{ backupCodes: string[] }> {
    return this.request<{ backupCodes: string[] }>("/auth/2fa/confirm", {
      method: "POST",
      body: JSON.stringify({ code }),
    });
  }

  /**
   * POST /api/auth/2fa/disable
   *
   * Requires the current TOTP code to prove possession of the authenticator
   * before turning 2FA off.
   */
  async disable2FA(code: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/auth/2fa/disable", {
      method: "POST",
      body: JSON.stringify({ code }),
    });
  }

  /**
   * POST /api/auth/2fa/backup-codes
   *
   * Regenerates backup recovery codes, invalidating any previously issued
   * set. Requires an active 2FA session.
   */
  async regenerate2FABackupCodes(): Promise<{ backupCodes: string[] }> {
    return this.request<{ backupCodes: string[] }>(
      "/auth/2fa/backup-codes",
      { method: "POST" },
    );
  }

  // ── User / Profile ───────────────────────────────────────────────────────────

  async getProfile() {
    return this.request<{
      id: string;
      username: string;
      email: string | null;
      is_verified: boolean;
      created_at: string;
      elo?: number;
      bio?: string;
      avatar?: string;
      global_rank?: number;
      current_streak?: number;
      wins?: number;
      losses?: number;
    }>("/users/me");
  }

  async updateProfile(data: {
    username?: string;
    bio?: string;
    avatar?: string;
    socialLinks?: {
      twitter?: string;
      discord?: string;
      twitch?: string;
      github?: string;
    };
  }) {
    return this.request<{
      id: string;
      username: string;
      email: string | null;
      is_verified: boolean;
      created_at: string;
      elo?: number;
      bio?: string;
      avatar?: string;
    }>("/users/me", {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async getProfileStats() {
    return this.request<{
      elo: number;
      global_rank: number;
      wins: number;
      losses: number;
      win_rate: number;
      current_streak: number;
    }>("/users/me/stats");
  }

  async getJoinedTournaments() {
    return this.request<{ id: string }[]>("/users/me/tournaments");
  }

  /** Fetch the session detail used by the lobby page. */
  async getMatchSession(sessionId: string): Promise<{
    session_id: string;
    game_mode: string;
    status: string;
    players: Array<{
      id: string;
      username: string;
      elo_rating: number;
      avatar_url?: string;
      is_ready: boolean;
    }>;
    created_at: string;
  }> {
    return this.request(`/matchmaking/sessions/${sessionId}`);
  }

  /** Mark the current user as ready in a lobby session. */
  async readyUp(sessionId: string): Promise<{ success: boolean }> {
    return this.request(`/matchmaking/sessions/${sessionId}/ready`, {
      method: "POST",
    });
  }

  // ── Tournaments ──────────────────────────────────────────────────────────────

  async getTournaments(params?: TournamentFilters): Promise<Tournament[]> {
    const queryString = params
      ? "?" + new URLSearchParams(params as Record<string, string>)
      : "";
    return this.request<Tournament[]>(`/tournaments${queryString}`);
  }

  async getTournament(id: string): Promise<Tournament> {
    return this.request<Tournament>(`/tournaments/${id}`);
  }

  async createTournament(
    tournament: CreateTournamentRequest,
  ): Promise<Tournament> {
    return this.request<Tournament>("/tournaments", {
      method: "POST",
      body: JSON.stringify(tournament),
    });
  }

  async joinTournament(
    id: string,
    paymentMethod?: "fiat" | "arenax" | "xlm" | string,
    idempotencyKey?: string,
    /** Player IDs for a team roster (issue #1565) — omitted for solo entries. */
    roster?: string[],
  ): Promise<{ message: string; transactionHash?: string }> {
    return this.request<{ message: string; transactionHash?: string }>(
      `/tournaments/${id}/register`,
      {
        method: "POST",
        headers: {
          ...(idempotencyKey && { "Idempotency-Key": idempotencyKey }),
        },
        body: JSON.stringify({
          ...(paymentMethod && { paymentMethod, payment_method: paymentMethod }),
          ...(idempotencyKey && { idempotencyKey }),
          ...(roster && roster.length > 0 && { roster, teamRoster: roster }),
        }),
      },
    );
  }

  // ── Wallet / Payments ────────────────────────────────────────────────────────

  async initiateDeposit(
    data: {
      amount: number;
      currency: string;
      payment_method: string;
      idempotencyKey?: string;
    },
  ): Promise<{
    transaction_id: string;
    reference: string;
    status: string;
    amount: number;
    currency: string;
    payment_method: string;
    message: string;
    authorization_url?: string;
  }> {
    return this.request("/wallet/deposit", {
      method: "POST",
      headers: {
        ...(data.idempotencyKey && { "Idempotency-Key": data.idempotencyKey }),
      },
      body: JSON.stringify(data),
    });
  }

  async verifyDeposit(
    data: {
      reference: string;
      provider: string;
    },
  ): Promise<{
    status: "completed" | "failed" | "pending";
    verified: boolean;
    transaction?: unknown;
  }> {
    return this.request("/wallet/deposit/verify", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async initiateWithdrawal(
    data: {
      amount: number;
      currency: string;
      payment_method: string;
      destination: string;
      idempotencyKey?: string;
    },
  ): Promise<{
    transaction_id: string;
    reference: string;
    status: string;
    amount: number;
    currency: string;
    destination: string;
    payment_method: string;
    message: string;
  }> {
    return this.request("/wallet/withdraw", {
      method: "POST",
      headers: {
        ...(data.idempotencyKey && { "Idempotency-Key": data.idempotencyKey }),
      },
      body: JSON.stringify(data),
    });
  }

  /** Saves the admin-arranged bracket seed order (#1092). */
  async saveTournamentSeeding(
    id: string,
    seeding: { playerId: string; seed: number }[],
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/tournaments/${id}/seeding`, {
      method: "PUT",
      body: JSON.stringify({ seeding }),
    });
  }

  // ── Matches ──────────────────────────────────────────────────────────────────

  async getMatches(params?: MatchFilters): Promise<Match[]> {
    const queryString = params
      ? "?" + new URLSearchParams(params as Record<string, string>)
      : "";
    return this.request<Match[]>(`/matches${queryString}`);
  }

  async getMatch(id: string): Promise<Match> {
    return this.request<Match>(`/matches/${id}`);
  }

  async reportMatchScore(
    id: string,
    result: ReportScoreRequest,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/matches/${id}/report`, {
      method: "POST",
      body: JSON.stringify(result),
    });
  }

  // ── Match invites (issue #1562) ──────────────────────────────────────────────

  /**
   * Resolves a match-invite deep-link token to its invite details.
   * Throws on an invalid/expired token so the invite page can show a clear
   * error message instead of a blank/loading state.
   */
  async getMatchInvite(token: string): Promise<MatchInvite> {
    return this.request<MatchInvite>(
      `/matches/invites/${encodeURIComponent(token)}`,
    );
  }

  async respondToMatchInvite(
    token: string,
    response: "accept" | "decline",
  ): Promise<{ matchId: string }> {
    return this.request<{ matchId: string }>(
      `/matches/invites/${encodeURIComponent(token)}/respond`,
      {
        method: "POST",
        body: JSON.stringify({ response }),
      },
    );
  }

  // ── Health ───────────────────────────────────────────────────────────────────

  async healthCheck() {
    return this.request("/health");
  }

  // ── Notifications ─────────────────────────────────────────────────────────────

  async getNotifications(params?: {
    offset?: number;
    limit?: number;
  }): Promise<
    Array<{
      id: string;
      type: string;
      title: string;
      message: string;
      link?: string;
      linkLabel?: string;
      read: boolean;
      createdAt: string;
    }>
  > {
    try {
      const query = new URLSearchParams();
      if (params?.offset !== undefined)
        query.set("offset", String(params.offset));
      if (params?.limit !== undefined) query.set("limit", String(params.limit));
      const qs = query.toString();
      return await this.request(`/notifications${qs ? `?${qs}` : ""}`);
    } catch {
      return [];
    }
  }

  async createNotification(data: {
    type: string;
    title: string;
    message: string;
    link?: string;
    linkLabel?: string;
  }) {
    return this.request("/notifications", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async markNotificationRead(id: string) {
    return this.request(`/notifications/${id}/read`, { method: "PATCH" });
  }

  async markAllNotificationsRead() {
    return this.request("/notifications/read-all", { method: "PATCH" });
  }

  async deleteNotification(id: string) {
    return this.request(`/notifications/${id}`, { method: "DELETE" });
  }

  // ── Governance ───────────────────────────────────────────────────────────────

  getProposals(): Promise<Proposal[]>;
  getProposals(params: {
    status: string;
    page: number;
    limit: number;
  }): Promise<Proposal[] | GovernanceProposalsPage>;
  async getProposals(params?: {
    status: string;
    page: number;
    limit: number;
  }): Promise<Proposal[] | GovernanceProposalsPage> {
    if (!params) return this.request<Proposal[]>("/governance");
    const { status, page, limit } = params;
    const searchParams = new URLSearchParams({
      status,
      page: String(page),
      limit: String(limit),
    });
    return this.request<Proposal[] | GovernanceProposalsPage>(
      `/governance?${searchParams.toString()}`
    );
  }

  async getProposal(id: string): Promise<Proposal> {
    return this.request<Proposal>(`/governance/${id}`);
  }

  async createProposal(data: CreateProposalDto): Promise<Proposal> {
    return this.request<Proposal>("/governance", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async startVoting(id: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/governance/${id}/start-voting`,
      { method: "POST" },
    );
  }

  async voteOnProposal(
    id: string,
    signature?: string,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/governance/${id}/vote`, {
      method: "POST",
      body: JSON.stringify({ signature }),
    });
  }

  async executeProposal(id: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/governance/${id}/execute`, {
      method: "POST",
    });
  }

  // ── Admin / Disputes ──────────────────────────────────────────────────────────

  async getDisputes(): Promise<Dispute[]> {
    return this.request<Dispute[]>("/admin/disputes");
  }

  async resolveDispute(
    id: string,
    data: ResolveDisputePayload,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/admin/disputes/${id}/resolve`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async getActiveMatches(): Promise<
    import("../types/match").MatchWithPlayers[]
  > {
    try {
      return await this.request<import("../types/match").MatchWithPlayers[]>(
        "/matches?status=in_progress&mine=true",
      );
    } catch {
      return [];
    }
  }

  async getAuditLogs(params?: AuditLogFilters): Promise<PaginatedAuditLogs> {
    const queryString = params
      ? "?" + new URLSearchParams(params as Record<string, string>)
      : "";
    return this.request<PaginatedAuditLogs>(`/admin/audit-logs${queryString}`);
  }

  async getKycReviews(params?: KycFilters): Promise<KycReview[]> {
    const queryString = params
      ? "?" + new URLSearchParams(params as Record<string, string>)
      : "";
    return this.request<KycReview[]>(`/admin/kyc${queryString}`);
  }

  async getKycReview(id: string): Promise<KycReview> {
    return this.request<KycReview>(`/admin/kyc/${id}`);
  }

  async processKycReview(
    id: string,
    data: ProcessKycPayload,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/admin/kyc/${id}/process`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  // ── Social / Friends ──────────────────────────────────────────────────────────

  async getFriendsList(): Promise<FriendsListResponse> {
    return this.request<FriendsListResponse>("/v1/friends");
  }

  async getPendingFriendRequests(): Promise<FriendRequest[]> {
    return this.request<FriendRequest[]>("/v1/friends/requests");
  }

  async getSuggestedUsers(): Promise<SocialUser[]> {
    return this.request<SocialUser[]>("/v1/friends/suggested");
  }

  async addFriend(friendId: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/v1/friends/add", {
      method: "POST",
      body: JSON.stringify({ user_id: friendId }),
    });
  }

  /** Withdraw a pending outgoing friend request to `friendId`. */
  async cancelFriendRequest(friendId: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/v1/friends/requests/cancel", {
      method: "POST",
      body: JSON.stringify({ user_id: friendId }),
    });
  }

  async acceptFriendRequest(requestId: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/v1/friends/requests/accept", {
      method: "POST",
      body: JSON.stringify({ request_id: requestId }),
    });
  }

  async sendMessage(
    toUserId: string,
    content: string,
  ): Promise<Message> {
    return this.request<Message>("/v1/messages/send", {
      method: "POST",
      body: JSON.stringify({ to_user_id: toUserId, content }),
    });
  }

  async getConversations(): Promise<Conversation[]> {
    return this.request<Conversation[]>("/v1/messages/conversations");
  }

  async createParty(data: {
    name: string;
    description?: string;
    maxMembers?: number;
  }): Promise<Party> {
    return this.request<Party>("/v1/party/create", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  /**
   * GET /v1/party/me
   *
   * Returns the current user's active party, or `null` when they are not
   * in one. Swallows failures (e.g. endpoint not yet deployed) so callers
   * can treat "no party" as a normal state.
   */
  async getMyParty(): Promise<Party | null> {
    try {
      return await this.request<Party | null>("/v1/party/me");
    } catch {
      return null;
    }
  }

  /** GET /v1/party/invites — pending party invitations for the current user. */
  async getPartyInvites(): Promise<PartyInvite[]> {
    try {
      return await this.request<PartyInvite[]>("/v1/party/invites");
    } catch {
      return [];
    }
  }

  /** POST /v1/party/invites/:id/accept — accept a party invitation. */
  async acceptPartyInvite(inviteId: string): Promise<Party> {
    return this.request<Party>(`/v1/party/invites/${inviteId}/accept`, {
      method: "POST",
    });
  }

  /** POST /v1/party/invites/:id/decline — decline a party invitation. */
  async declinePartyInvite(inviteId: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/v1/party/invites/${inviteId}/decline`,
      { method: "POST" },
    );
  }

  /** POST /v1/party/:id/invite — invite a user to the party. */
  async inviteToParty(
    partyId: string,
    userId: string,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/v1/party/${partyId}/invite`,
      {
        method: "POST",
        body: JSON.stringify({ user_id: userId }),
      },
    );
  }

  /** POST /v1/party/:id/kick — kick a member from the party (leader only). */
  async kickFromParty(
    partyId: string,
    userId: string,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/v1/party/${partyId}/kick`,
      {
        method: "POST",
        body: JSON.stringify({ user_id: userId }),
      },
    );
  }

  /** POST /v1/party/:id/leave — leave the party. */
  async leaveParty(partyId: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/v1/party/${partyId}/leave`, {
      method: "POST",
    });
  }

  /** POST /v1/party/:id/disband — disband the party (leader only). */
  async disbandParty(partyId: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/v1/party/${partyId}/disband`, {
      method: "POST",
    });
  }

  /** POST /v1/party/:id/ready — set the current user's ready state. */
  async setPartyReady(
    partyId: string,
    isReady: boolean,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/v1/party/${partyId}/ready`, {
      method: "POST",
      body: JSON.stringify({ is_ready: isReady }),
    });
  }

  /** POST /v1/party/:id/voice-chat — toggle the party voice chat channel. */
  async togglePartyVoiceChat(partyId: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/v1/party/${partyId}/voice-chat`,
      { method: "POST" },
    );
  }

  async getOnlineStatus(userId: string): Promise<OnlineStatus> {
    return this.request<OnlineStatus>(`/v1/status/${userId}`);
  }

  // ── Achievements ───────────────────────────────────────────────────────────────

  async getAchievements(): Promise<Achievement[]> {
    return this.request<Achievement[]>("/v1/achievements");
  }

  async getPlayerAchievements(
    playerId: string,
  ): Promise<PlayerAchievementsResponse> {
    return this.request<PlayerAchievementsResponse>(
      `/v1/achievements/player/${playerId}`,
    );
  }

  async getAchievementStats(
    achievementId: string,
  ): Promise<AchievementStats> {
    return this.request<AchievementStats>(
      `/v1/achievements/${achievementId}/stats`,
    );
  }

  async updateAchievementProgress(
    achievementId: string,
    progress: number,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/v1/achievements/${achievementId}/progress`,
      {
        method: "POST",
        body: JSON.stringify({ progress }),
      },
    );
  }

  async shareAchievement(
    achievementId: string,
  ): Promise<ShareAchievementResponse> {
    return this.request<ShareAchievementResponse>(
      `/v1/achievements/${achievementId}/share`,
      { method: "POST" },
    );
  }

  async checkAchievements(
    eventType: string,
    eventData: Record<string, unknown>,
  ): Promise<AchievementUnlockedEvent[]> {
    return this.request<AchievementUnlockedEvent[]>("/v1/achievements/check", {
      method: "POST",
      body: JSON.stringify({ event_type: eventType, event_data: eventData }),
    });
  }

  // ── Matchmaking / ELO ────────────────────────────────────────────────────────────

  /** GET /api/matchmaking/elo/:game?from=X&to=Y (#1096). */
  async getEloHistory(
    game: string,
    from?: string,
    to?: string,
  ): Promise<{ date: string; elo: number }[]> {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const qs = params.toString();
    return this.request<{ date: string; elo: number }[]>(
      `/matchmaking/elo/${encodeURIComponent(game)}${qs ? `?${qs}` : ""}`,
    );
  }

  // ── Leaderboards ───────────────────────────────────────────────────────────────

  async getLeaderboard(
    category: string,
    limit = 100,
    offset = 0,
    season?: string,
    search?: string,
  ): Promise<LeaderboardResponse> {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    if (season) params.set("season", season);
    if (search) params.set("search", search);
    return this.request<LeaderboardResponse>(
      `/v1/leaderboards/${category}?${params.toString()}`,
    );
  }

  async getSeasonalLeaderboard(
    category: string,
    season: string,
    limit = 100,
    offset = 0,
  ): Promise<SeasonalLeaderboard> {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    return this.request<SeasonalLeaderboard>(
      `/v1/leaderboards/${category}/season/${season}?${params.toString()}`,
    );
  }

  async getPlayerRank(
    category: string,
    playerId: string,
  ): Promise<PlayerRankResponse> {
    return this.request<PlayerRankResponse>(
      `/v1/leaderboards/${category}/player/${playerId}`,
    );
  }

  async getRankHistory(
    category: string,
    playerId: string,
    days = 30,
  ): Promise<RankHistory> {
    return this.request<RankHistory>(
      `/v1/leaderboards/${category}/history/${playerId}?days=${days}`,
    );
  }

  async getLeaderboardStats(category: string): Promise<LeaderboardStats> {
    return this.request<LeaderboardStats>(
      `/v1/leaderboards/${category}/stats`,
    );
  }

  async refreshLeaderboard(category: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/v1/leaderboards/${category}/refresh`,
      { method: "POST" },
    );
  }

  // ── Currency / Exchange rates (#1263) ─────────────────────────────────────────

  /** GET /api/v1/currencies — supported currency catalogue. */
  async getSupportedCurrencies(): Promise<
    Array<{
      code: string;
      symbol: string;
      name: string;
      decimals: number;
      locales: string[];
      gateways: string[];
    }>
  > {
    try {
      return await this.request("/v1/currencies");
    } catch {
      return [];
    }
  }

  /** GET /api/v1/currencies/rates?base=NGN — exchange rates for a base currency. */
  async getExchangeRates(base = "NGN"): Promise<{
    base: string;
    rates: Record<string, number>;
    asOf: string;
  }> {
    return this.request(`/v1/currencies/rates?base=${encodeURIComponent(base)}`);
  }

  /** GET /api/v1/currencies/convert — convert between two currencies. */
  async convertCurrency(
    from: string,
    to: string,
    amount: number,
  ): Promise<{ converted: number; rate: number; formatted: string }> {
    const params = new URLSearchParams({
      from,
      to,
      amount: String(amount),
    });
    return this.request(`/v1/currencies/convert?${params.toString()}`);
  }

  // ── Player analytics (#1266) ──────────────────────────────────────────────────

  /**
   * GET /api/v1/analytics/player/{playerId}
   *
   * Advanced per-player analytics: win/loss trend, Elo progression, match
   * history, per-game and per-tournament breakdowns and peer comparison.
   * Swallows failures so the dashboard can fall back to its local demo data
   * while the backend endpoint rolls out.
   */
  async getPlayerAnalytics(
    playerId: string,
    filters?: {
      game?: string;
      result?: string;
      tournamentId?: string;
      from?: string;
      to?: string;
    },
  ): Promise<import("../types/playerAnalytics").PlayerAnalytics | null> {
    const params = new URLSearchParams();
    if (filters?.game) params.set("game", filters.game);
    if (filters?.result) params.set("result", filters.result);
    if (filters?.tournamentId) params.set("tournamentId", filters.tournamentId);
    if (filters?.from) params.set("from", filters.from);
    if (filters?.to) params.set("to", filters.to);
    const qs = params.toString();
    try {
      return await this.request(
        `/v1/analytics/player/${encodeURIComponent(playerId)}${qs ? `?${qs}` : ""}`,
      );
    } catch {
      return null;
    }
  }

  // ── Settings ──────────────────────────────────────────────────────────────────

  async getSettings(): Promise<any> {
    return this.request("/users/me/settings");
  }

  async updateSettings(data: any): Promise<any> {
    return this.request("/users/me/settings", {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  // ── Account deletion (#1634) ──────────────────────────────────────────────────

  /**
   * DELETE /api/users/me
   *
   * Permanently deletes the authenticated account.
   * `password` is required by the server to confirm intent.
   * `reason` is an optional free-text field for the deletion reason.
   */
  async deleteAccount(payload: {
    password: string;
    reason?: string;
  }): Promise<{ message: string }> {
    return this.request<{ message: string }>("/users/me", {
      method: "DELETE",
      body: JSON.stringify(payload),
    });
  }

  /**
   * GET /api/users/me/data-export
   *
   * Requests a full data export for the current user.
   * Returns a Blob that the caller can download directly.
   */
  async requestDataExport(): Promise<Blob> {
    const url = `${this.baseURL}/users/me/data-export`;
    const response = await pinnedFetch(url, {
      method: "GET",
      credentials: "include",
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(
        (err as { message?: string }).message ?? `HTTP ${response.status}`,
      );
    }
    return response.blob();
  }

  // ── Player Comparison (Issue #1398) ──────────────────────────────────────────

  /**
   * GET /api/stats/compare?player_ids=id1,id2
   *
   * Fetch comparison statistics for multiple players in a single batch API call.
   * Retrieves Win rate, Average ELO, Matches played, Tournament wins, Reputation score.
   */
  async getPlayerComparisonStats(
    playerIds: string[]
  ): Promise<import("../types/profile").BatchPlayerStatsResponse> {
    if (!playerIds.length) {
      return { players: {} };
    }
    const qs = new URLSearchParams({
      player_ids: playerIds.join(","),
    }).toString();
    const res = await this.request<
      | import("../types/profile").BatchPlayerStatsResponse
      | { success?: boolean; data?: import("../types/profile").BatchPlayerStatsResponse }
    >(`/stats/compare?${qs}`);

    if (res && "players" in res) {
      return res as import("../types/profile").BatchPlayerStatsResponse;
    }
    if (res && "data" in res && res.data && "players" in res.data) {
      return res.data;
    }
    return { players: {} };
  }
}

export const api = new ApiClient();
