use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Match {
    pub id: Uuid,
    pub tournament_id: Option<Uuid>, // None for casual matches
    pub round_id: Option<Uuid>,
    pub match_type: MatchType,
    pub status: MatchStatus,
    pub player1_id: Uuid,
    pub player2_id: Option<Uuid>, // None for bye matches
    pub winner_id: Option<Uuid>,
    pub player1_score: Option<i32>,
    pub player2_score: Option<i32>,
    pub player1_elo_before: Option<i32>,
    pub player2_elo_before: Option<i32>,
    pub player1_elo_after: Option<i32>,
    pub player2_elo_after: Option<i32>,
    pub scheduled_time: Option<DateTime<Utc>>,
    pub scheduled_at: Option<DateTime<Utc>>,
    pub started_at: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub game_mode: String,
    pub map: Option<String>,
    pub match_duration: Option<i32>, // in seconds
    pub round_number: Option<i32>,
    pub match_number: Option<i32>,
    // --- Conflict & Reaper fields (migration 20250325000001) ---
    /// Deadline by which both players must submit a score report.
    /// Set automatically when the match moves to in_progress.
    pub report_deadline: Option<DateTime<Utc>>,
    /// The player who was auto-forfeited by the Reaper for not reporting in time.
    pub forfeited_by: Option<Uuid>,
    /// Human-readable description of the score discrepancy that caused a conflict.
    pub conflict_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct MatchScore {
    pub id: Uuid,
    pub match_id: Uuid,
    pub player_id: Uuid,
    pub score: i32,
    /// What this player claims their opponent scored.
    /// Combined with `score`, this lets the system determine each player's
    /// claimed winner without requiring a separate "winner" field.
    pub opponent_score: Option<i32>,
    pub proof_url: Option<String>,      // URL to screenshot/video proof
    pub telemetry_data: Option<String>, // JSON string of game telemetry
    pub submitted_at: DateTime<Utc>,
    pub verified: bool,
    pub verified_by: Option<Uuid>, // Admin who verified
    pub verified_at: Option<DateTime<Utc>>,
    pub dispute_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct MatchDispute {
    pub id: Uuid,
    pub match_id: Uuid,
    pub disputing_player_id: Uuid,
    pub reason: String,
    pub evidence_urls: Option<String>, // JSON array of URLs
    /// SHA-256 hex digest of the uploaded evidence file, computed server-side
    /// at upload time (#1081). Returned to the player so they can re-hash
    /// their local copy and confirm the stored file was never swapped.
    pub evidence_hash: Option<String>,
    /// S3 object key the evidence file was stored under, namespaced
    /// `{user_id}/{match_id}/{hash}.{ext}`.
    pub evidence_s3_key: Option<String>,
    /// Content-addressed IPFS CID for tamper-evidence (#1423).
    pub ipfs_cid: Option<String>,
    pub status: DisputeStatus,
    pub admin_reviewer_id: Option<Uuid>,
    pub admin_notes: Option<String>,
    pub resolution: Option<String>,
    pub resolved_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
    pub resolved_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct MatchmakingQueue {
    pub id: Uuid,
    pub user_id: Uuid,
    pub game: String,
    pub game_mode: String,
    pub current_elo: i32,
    pub min_elo: i32,
    pub max_elo: i32,
    pub joined_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub status: QueueStatus,
    pub matched_at: Option<DateTime<Utc>>,
    pub match_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct UserElo {
    pub id: Uuid,
    pub user_id: Uuid,
    pub game: String,
    pub current_rating: i32,
    pub peak_rating: i32,
    pub games_played: i32,
    pub wins: i32,
    pub losses: i32,
    pub draws: i32,
    pub win_streak: i32,
    pub loss_streak: i32,
    pub last_updated: DateTime<Utc>,
    pub created_at: Option<DateTime<Utc>>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct EloHistory {
    pub id: Uuid,
    pub user_id: Uuid,
    pub game: String,
    pub match_id: Uuid,
    pub rating_before: i32,
    pub rating_after: i32,
    pub rating_change: i32,
    pub opponent_id: Uuid,
    pub opponent_rating: i32,
    pub result: MatchResult,
    pub created_at: DateTime<Utc>,
}

// Enums
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, sqlx::Type)]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum MatchType {
    Tournament,
    Casual,
    Ranked,
    Practice,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, sqlx::Type)]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum MatchStatus {
    Pending,
    Scheduled,
    InProgress,
    Completed,
    /// Automatically set when both players submit contradictory score reports.
    /// Requires manual or oracle-based resolution before the match can be finalized.
    Conflict,
    Disputed,
    Cancelled,
    Abandoned,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, sqlx::Type)]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum DisputeStatus {
    Pending,
    UnderReview,
    Resolved,
    Rejected,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, sqlx::Type)]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum QueueStatus {
    Waiting,
    Matched,
    Expired,
    Cancelled,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, sqlx::Type)]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum MatchResult {
    Win,
    Loss,
    Draw,
}

// DTOs for API requests/responses

/// Score report submitted by a player.
///
/// Both `score` (the reporter's own score) and `opponent_score` (what the reporter
/// claims the opponent scored) are required.  The server compares both players'
/// reports to detect conflicting claims about who won.
#[derive(Debug, Serialize, Deserialize)]
pub struct ReportScoreRequest {
    pub score: i32,
    /// What the reporter believes the opponent scored.
    /// Used alongside `score` for automatic conflict detection.
    pub opponent_score: i32,
    pub proof_url: Option<String>,
    pub telemetry_data: Option<String>,
    /// Unrounded score as reported by the game integration. When present it is
    /// rounded with the game type's rule and replaces `score`.
    #[serde(default)]
    pub raw_score: Option<f64>,
    /// Unrounded opponent score; rounded the same way as `raw_score`.
    #[serde(default)]
    pub raw_opponent_score: Option<f64>,
}

/// One attempt to submit a score report, recorded for anti-spam enforcement.
#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct ScoreReportAttempt {
    pub id: Uuid,
    pub match_id: Uuid,
    pub player_id: Uuid,
    pub attempted_at: DateTime<Utc>,
    /// Whether this attempt passed all validation and created a `match_scores` row.
    pub accepted: bool,
    pub rejection_reason: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CreateDisputeRequest {
    pub reason: String,
    pub evidence_urls: Option<Vec<String>>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct JoinMatchmakingRequest {
    pub game: String,
    pub game_mode: String,
    pub max_wait_time: Option<i32>, // in minutes
}

#[derive(Debug, Serialize, Deserialize)]
pub struct MatchResponse {
    pub id: Uuid,
    pub tournament_id: Option<Uuid>,
    pub match_type: MatchType,
    pub status: MatchStatus,
    pub player1: PlayerInfo,
    pub player2: Option<PlayerInfo>,
    pub winner_id: Option<Uuid>,
    pub player1_score: Option<i32>,
    pub player2_score: Option<i32>,
    pub scheduled_time: Option<DateTime<Utc>>,
    pub started_at: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    pub game_mode: String,
    pub map: Option<String>,
    pub match_duration: Option<i32>,
    pub can_report_score: bool,
    pub can_dispute: bool,
    pub dispute_status: Option<DisputeStatus>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PlayerInfo {
    pub id: Uuid,
    pub username: String,
    pub elo_rating: i32,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct MatchmakingStatusResponse {
    pub in_queue: bool,
    pub queue_position: Option<i32>,
    pub estimated_wait_time: Option<i32>, // in seconds
    pub current_match: Option<MatchResponse>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct EloResponse {
    pub game: String,
    pub current_rating: i32,
    pub peak_rating: i32,
    pub games_played: i32,
    pub wins: i32,
    pub losses: i32,
    pub draws: i32,
    pub win_rate: f64,
    pub win_streak: i32,
    pub loss_streak: i32,
    pub rank: Option<i32>,       // Global rank
    pub percentile: Option<f64>, // Top X% of players
}

// ===== Additional Response Types for Complete Match Management =====

#[derive(Debug, Serialize, Deserialize)]
pub struct DisputeListResponse {
    pub disputes: Vec<MatchDispute>,
    pub total: i64,
    pub page: i32,
    pub per_page: i32,
}

impl std::str::FromStr for MatchStatus {
    type Err = ();
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "pending" => Ok(MatchStatus::Pending),
            "scheduled" => Ok(MatchStatus::Scheduled),
            "in_progress" => Ok(MatchStatus::InProgress),
            "completed" => Ok(MatchStatus::Completed),
            "conflict" => Ok(MatchStatus::Conflict),
            "disputed" => Ok(MatchStatus::Disputed),
            "cancelled" => Ok(MatchStatus::Cancelled),
            "abandoned" => Ok(MatchStatus::Abandoned),
            _ => Ok(MatchStatus::Pending),
        }
    }
}

// ===== Bulk Match Ingestion (Issue #bulk-ingest) =====

/// A single match result submitted as part of a bulk ingestion request.
///
/// Each item carries everything needed to record one complete match outcome:
/// who played, who won, scores, and the game context.  The `game_id` field
/// drives the game-specific validation rules applied before persistence.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkMatchResultItem {
    /// Caller-assigned ordinal — echoed back in every per-item result so the
    /// caller can correlate failures without counting array positions.
    pub index: usize,
    pub player1_id: Uuid,
    pub player2_id: Uuid,
    /// Identifier of the game integration that produced this result.
    /// Used to select the appropriate validation ruleset (e.g. score-range
    /// limits, required fields per game).
    pub game_id: String,
    pub game_mode: String,
    pub player1_score: i32,
    pub player2_score: i32,
    /// UUID of the winner.  Must be `player1_id` or `player2_id` unless both
    /// scores are equal, in which case a draw is accepted and this field may
    /// be `None`.
    pub winner_id: Option<Uuid>,
    pub match_type: Option<String>,
    pub tournament_id: Option<Uuid>,
    pub round_id: Option<Uuid>,
    /// Optional proof artifact (screenshot URL, replay link, …).
    pub proof_url: Option<String>,
    /// Freeform telemetry blob from the game client (JSON string).
    pub telemetry_data: Option<String>,
    /// Unix timestamp (seconds) when the match ended, as reported by the
    /// game integration.  Stored as `completed_at` on the resulting row.
    pub completed_at: Option<i64>,
    /// How long the match lasted in seconds.
    pub match_duration: Option<i32>,
}

/// Payload for `POST /api/matches/bulk`.
///
/// Accepts 1–500 match results in a single request.  Items that pass
/// game-specific validation are persisted; items that fail are reported
/// individually but do not block the valid items.
#[derive(Debug, Deserialize)]
pub struct BulkMatchIngestRequest {
    pub results: Vec<BulkMatchResultItem>,
}

/// Per-item outcome returned by the bulk endpoint.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkMatchItemResult {
    /// Zero-based position within the original `results` array (or the caller-
    /// supplied `index` field when present).
    pub index: usize,
    /// `"ok"` on success, `"error"` on validation or persistence failure.
    pub status: BulkItemStatus,
    /// UUID of the newly-created match row.  `None` when `status` is `"error"`.
    pub match_id: Option<Uuid>,
    /// Human-readable explanation of the failure.  `None` when `status` is `"ok"`.
    pub reason: Option<String>,
}

/// Discriminant for [`BulkMatchItemResult::status`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BulkItemStatus {
    Ok,
    Error,
}

/// Top-level response body for `POST /api/matches/bulk`.
#[derive(Debug, Serialize)]
pub struct BulkMatchIngestResponse {
    /// Total items submitted.
    pub total: usize,
    /// Count of items that were persisted successfully.
    pub succeeded: usize,
    /// Count of items that failed validation or persistence.
    pub failed: usize,
    /// Per-item results, one entry per input item, in submission order.
    pub results: Vec<BulkMatchItemResult>,
}
