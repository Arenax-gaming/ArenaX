//! Database-backed match microservice HTTP surface (Issue #1280).
//!
//! Handles match creation/assignment, score reporting & validation, dispute
//! handling, Elo rating reads, and matchmaking-queue management on top of
//! [`MatchService`].
//!
//! The routes declared here are registered *inside* the existing `/matches`
//! scope owned by [`crate::http::match_authority_handler`] (see its
//! `configure_routes`), so all paths are relative to `/api/matches`. Every
//! path must stay distinct from the on-chain authority routes
//! (`""`, `/{id}`, `/{id}/start`, `/{id}/complete`, `/{id}/finalize`,
//! `/{id}/reconcile`). The database-backed dispute paths are documented here.

use crate::api_error::ApiError;
use crate::auth::middleware::ClaimsExt;
use crate::models::{CreateDisputeRequest, JoinMatchmakingRequest, MatchType, ReportScoreRequest};
use crate::service::match_service::MatchService;
use actix_web::{web, HttpRequest, HttpResponse};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use uuid::Uuid;

// =============================================================================
// REQUEST / RESPONSE TYPES
// =============================================================================

/// Body for `POST /api/matches/create`.
#[derive(Debug, Deserialize)]
pub struct CreateMatchBody {
    pub player1_id: Uuid,
    pub player2_id: Option<Uuid>,
    /// `tournament` | `casual` | `ranked` | `practice` (defaults to `casual`).
    pub match_type: Option<String>,
    pub game_mode: String,
    pub tournament_id: Option<Uuid>,
    pub round_id: Option<Uuid>,
}

/// Body for `POST /api/matches/{id}/report`.
#[derive(Debug, Deserialize)]
pub struct ReportScoreBody {
    pub score: i32,
    pub opponent_score: i32,
    pub proof_url: Option<String>,
    pub telemetry_data: Option<String>,
    /// Optional unrounded scores from the game integration.
    #[serde(default)]
    pub raw_score: Option<f64>,
    #[serde(default)]
    pub raw_opponent_score: Option<f64>,
}

/// Body for `POST /api/matches/{id}/disputes`.
#[derive(Debug, Deserialize)]
pub struct CreateMatchDisputeBody {
    pub reason: String,
    pub evidence_urls: Option<Vec<String>>,
}

/// Body for `POST /api/matches/{id}/disputes/{dispute_id}/resolve`.
#[derive(Debug, Deserialize)]
pub struct ResolveMatchDisputeBody {
    pub resolution: String,
    pub winner_id: Option<Uuid>,
}

/// Body for `POST /api/matches/{id}/disputes/{dispute_id}/reject`.
#[derive(Debug, Deserialize)]
pub struct RejectMatchDisputeBody {
    pub reason: String,
}

/// Body for `POST /api/matches/{id}/cancel`.
#[derive(Debug, Deserialize)]
pub struct CancelMatchBody {
    pub reason: Option<String>,
}

/// Body for `POST /api/matches/queue/join`.
#[derive(Debug, Deserialize)]
pub struct JoinQueueBody {
    pub game: String,
    pub game_mode: String,
    pub max_wait_time: Option<i32>,
}

/// Query parameters for Elo / history endpoints.
#[derive(Debug, Deserialize)]
pub struct GameQuery {
    pub game: String,
}

/// Query parameters for match history.
#[derive(Debug, Deserialize)]
pub struct HistoryQuery {
    pub page: Option<i32>,
    pub per_page: Option<i32>,
    pub game: Option<String>,
}

/// Query parameters for admin dispute queues.
#[derive(Debug, Deserialize)]
pub struct PaginationQuery {
    pub page: Option<i32>,
    pub per_page: Option<i32>,
}

#[derive(Debug, Serialize)]
pub struct MatchMessageResponse {
    pub message: String,
}

// =============================================================================
// HELPERS
// =============================================================================

/// Map the free-form `match_type` string onto the typed enum, defaulting to
/// `Casual` for unknown/absent values.
fn parse_match_type(raw: Option<&str>) -> MatchType {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("tournament") => MatchType::Tournament,
        Some("ranked") => MatchType::Ranked,
        Some("practice") => MatchType::Practice,
        _ => MatchType::Casual,
    }
}

fn authenticated_user(req: &HttpRequest) -> Result<Uuid, ApiError> {
    req.user_id()
        .ok_or_else(|| ApiError::unauthorized("Authentication required"))
}

fn is_admin(req: &HttpRequest) -> bool {
    req.claims()
        .map(|c| c.roles.iter().any(|r| r == "admin"))
        .unwrap_or(false)
}

fn require_admin(req: &HttpRequest) -> Result<Uuid, ApiError> {
    let user_id = authenticated_user(req)?;
    if !is_admin(req) {
        return Err(ApiError::forbidden("Admin role required"));
    }
    Ok(user_id)
}

// =============================================================================
// HANDLERS
// =============================================================================

/// `POST /api/matches/create` — create a database-backed match.
///
/// Only a participant named in the payload, or an admin acting on their
/// behalf, may create the match.
pub async fn create_match(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    body: web::Json<CreateMatchBody>,
) -> Result<HttpResponse, ApiError> {
    let caller = authenticated_user(&req)?;
    let involves_caller = caller == body.player1_id || body.player2_id == Some(caller);
    if !involves_caller && !is_admin(&req) {
        return Err(ApiError::forbidden(
            "Only a match participant or an admin may create a match",
        ));
    }

    let match_record = service
        .create_match(
            body.player1_id,
            body.player2_id,
            parse_match_type(body.match_type.as_deref()),
            body.game_mode.clone(),
            body.tournament_id,
            body.round_id,
        )
        .await?;

    Ok(HttpResponse::Created().json(match_record))
}

/// `GET /api/matches/{id}/details` — fetch a database match with players.
pub async fn get_match_details(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    path: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    let details = service.get_match(path.into_inner(), req.user_id()).await?;
    Ok(HttpResponse::Ok().json(details))
}

/// `POST /api/matches/{id}/report` — submit a score report (validated).
pub async fn report_score(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    path: web::Path<Uuid>,
    body: web::Json<ReportScoreBody>,
) -> Result<HttpResponse, ApiError> {
    let user_id = authenticated_user(&req)?;
    let request = ReportScoreRequest {
        score: body.score,
        opponent_score: body.opponent_score,
        proof_url: body.proof_url.clone(),
        telemetry_data: body.telemetry_data.clone(),
        raw_score: body.raw_score,
        raw_opponent_score: body.raw_opponent_score,
    };

    let score = service
        .report_score(path.into_inner(), user_id, request)
        .await?;

    Ok(HttpResponse::Created().json(score))
}

/// `POST /api/matches/{id}/cancel` — cancel a match.
///
/// Allowed for a participant or an admin.
pub async fn cancel_match(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    path: web::Path<Uuid>,
    body: web::Json<CancelMatchBody>,
) -> Result<HttpResponse, ApiError> {
    let match_id = path.into_inner();
    let caller = authenticated_user(&req)?;

    if !is_admin(&req) {
        let existing = service.get_match(match_id, Some(caller)).await?;
        let is_participant =
            existing.player1.id == caller || existing.player2.as_ref().map(|p| p.id) == Some(caller);
        if !is_participant {
            return Err(ApiError::forbidden(
                "Only a match participant or an admin may cancel a match",
            ));
        }
    }

    let cancelled = service.cancel_match(match_id, body.reason.clone()).await?;
    Ok(HttpResponse::Ok().json(cancelled))
}

/// `POST /api/matches/{id}/dispute` — file a dispute for a match.
///
/// This singular route is the public issue #1219 API. The plural
/// `/disputes` route remains supported for existing clients.
pub async fn create_match_dispute_singular(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    path: web::Path<Uuid>,
    body: web::Json<CreateMatchDisputeBody>,
) -> Result<HttpResponse, ApiError> {
    create_match_dispute(service, req, path, body).await
}

/// `POST /api/matches/{id}/disputes` — file a dispute for a match.
pub async fn create_match_dispute(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    path: web::Path<Uuid>,
    body: web::Json<CreateMatchDisputeBody>,
) -> Result<HttpResponse, ApiError> {
    let user_id = authenticated_user(&req)?;
    let request = CreateDisputeRequest {
        reason: body.reason.clone(),
        evidence_urls: body.evidence_urls.clone(),
    };

    let dispute = service
        .create_dispute(path.into_inner(), user_id, request)
        .await?;

    Ok(HttpResponse::Created().json(dispute))
}

/// `GET /api/matches/disputes` — admin queue of pending match disputes.
pub async fn list_pending_match_disputes(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    query: web::Query<PaginationQuery>,
) -> Result<HttpResponse, ApiError> {
    require_admin(&req)?;
    let page = query.page.unwrap_or(1).max(1);
    let per_page = query.per_page.unwrap_or(20).clamp(1, 100);
    let response = service.get_pending_disputes(page, per_page).await?;
    Ok(HttpResponse::Ok().json(response))
}

/// `GET /api/matches/{id}/disputes` — list a match's disputes.
pub async fn list_match_disputes(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    path: web::Path<Uuid>,
) -> Result<HttpResponse, ApiError> {
    require_admin(&req)?;
    let disputes = service.get_match_disputes(path.into_inner()).await?;
    Ok(HttpResponse::Ok().json(disputes))
}

/// `POST /api/matches/{id}/disputes/{dispute_id}/review` — move a ticket into review.
pub async fn review_match_dispute(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    path: web::Path<(Uuid, Uuid)>,
) -> Result<HttpResponse, ApiError> {
    require_admin(&req)?;
    let (match_id, dispute_id) = path.into_inner();
    let existing = service.get_dispute(dispute_id).await?;
    if existing.match_id != match_id {
        return Err(ApiError::not_found("Dispute not found for this match"));
    }
    let dispute = service.start_dispute_review(dispute_id).await?;
    Ok(HttpResponse::Ok().json(dispute))
}

/// `POST /api/matches/{id}/disputes/{dispute_id}/resolve` — admin resolution (uphold).
pub async fn resolve_match_dispute(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    path: web::Path<(Uuid, Uuid)>,
    body: web::Json<ResolveMatchDisputeBody>,
) -> Result<HttpResponse, ApiError> {
    let admin_id = require_admin(&req)?;
    let (match_id, dispute_id) = path.into_inner();

    // Guard against resolving a dispute that belongs to a different match.
    let existing = service.get_dispute(dispute_id).await?;
    if existing.match_id != match_id {
        return Err(ApiError::not_found("Dispute not found for this match"));
    }

    let dispute = service
        .resolve_dispute(dispute_id, admin_id, body.resolution.clone(), body.winner_id)
        .await?;

    Ok(HttpResponse::Ok().json(dispute))
}

/// `POST /api/matches/{id}/disputes/{dispute_id}/reject` — admin rejection.
pub async fn reject_match_dispute(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    path: web::Path<(Uuid, Uuid)>,
    body: web::Json<RejectMatchDisputeBody>,
) -> Result<HttpResponse, ApiError> {
    let admin_id = require_admin(&req)?;
    let (match_id, dispute_id) = path.into_inner();

    let existing = service.get_dispute(dispute_id).await?;
    if existing.match_id != match_id {
        return Err(ApiError::not_found("Dispute not found for this match"));
    }

    let dispute = service
        .reject_dispute(dispute_id, admin_id, body.reason.clone())
        .await?;

    Ok(HttpResponse::Ok().json(dispute))
}

/// `GET /api/matches/players/{user_id}/elo?game=...` — Elo rating.
pub async fn get_player_elo(
    service: web::Data<Arc<MatchService>>,
    path: web::Path<Uuid>,
    query: web::Query<GameQuery>,
) -> Result<HttpResponse, ApiError> {
    let elo = service
        .get_user_elo_rating(path.into_inner(), &query.game)
        .await?;
    Ok(HttpResponse::Ok().json(elo))
}

/// `GET /api/matches/players/{user_id}/history` — paginated match history.
pub async fn get_match_history(
    service: web::Data<Arc<MatchService>>,
    path: web::Path<Uuid>,
    query: web::Query<HistoryQuery>,
) -> Result<HttpResponse, ApiError> {
    let page = query.page.unwrap_or(1).max(1);
    let per_page = query.per_page.unwrap_or(20).clamp(1, 100);

    let history = service
        .get_user_match_history(path.into_inner(), page, per_page, query.game.clone())
        .await?;

    Ok(HttpResponse::Ok().json(history))
}

/// `POST /api/matches/queue/join` — join the matchmaking queue.
pub async fn join_queue(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    body: web::Json<JoinQueueBody>,
) -> Result<HttpResponse, ApiError> {
    let user_id = authenticated_user(&req)?;
    let request = JoinMatchmakingRequest {
        game: body.game.clone(),
        game_mode: body.game_mode.clone(),
        max_wait_time: body.max_wait_time,
    };

    let entry = service.join_matchmaking(user_id, request).await?;
    Ok(HttpResponse::Created().json(entry))
}

/// `POST /api/matches/queue/leave` — leave the matchmaking queue.
pub async fn leave_queue(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
) -> Result<HttpResponse, ApiError> {
    let user_id = authenticated_user(&req)?;
    service.leave_matchmaking(user_id).await?;

    Ok(HttpResponse::Ok().json(MatchMessageResponse {
        message: "Left matchmaking queue".to_string(),
    }))
}

/// `GET /api/matches/queue/status` — current queue status for the caller.
pub async fn queue_status(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
) -> Result<HttpResponse, ApiError> {
    let user_id = authenticated_user(&req)?;
    let status = service.get_matchmaking_status(user_id).await?;
    Ok(HttpResponse::Ok().json(status))
}

/// `POST /api/matches/bulk` — ingest up to 500 completed match results.
///
/// Each item is validated against game-specific rules independently.
/// Valid items are persisted even when sibling items in the same batch fail.
/// The response body always contains a per-item result list regardless of
/// whether individual items succeeded or failed.
///
/// ## Request body
/// ```json
/// {
///   "results": [
///     {
///       "index": 0,
///       "player1_id": "<uuid>",
///       "player2_id": "<uuid>",
///       "game_id": "fps_pro",
///       "game_mode": "ranked",
///       "player1_score": 10,
///       "player2_score": 5,
///       "winner_id": "<player1_uuid>",
///       "proof_url": "https://cdn.example.com/proof.mp4"
///     }
///   ]
/// }
/// ```
///
/// ## Response (200 OK — even on partial failure)
/// ```json
/// {
///   "total": 1,
///   "succeeded": 1,
///   "failed": 0,
///   "results": [
///     { "index": 0, "status": "ok", "match_id": "<uuid>", "reason": null }
///   ]
/// }
/// ```
///
/// ## Error responses
/// - `400 Bad Request` — batch is empty or exceeds 500 items.
/// - `401 Unauthorized` — no valid auth token.
/// - `403 Forbidden` — caller does not hold the `game_integration` or
///   `admin` role.
pub async fn bulk_ingest_matches(
    service: web::Data<Arc<MatchService>>,
    req: HttpRequest,
    body: web::Json<crate::models::BulkMatchIngestRequest>,
) -> Result<HttpResponse, ApiError> {
    // Only game-integration service accounts and admins may bulk-ingest.
    let caller = authenticated_user(&req)?;
    let is_integration = req
        .claims()
        .map(|c| {
            c.roles
                .iter()
                .any(|r| r == "game_integration" || r == "admin")
        })
        .unwrap_or(false);
    if !is_integration {
        return Err(ApiError::forbidden(
            "Only game_integration or admin accounts may use the bulk ingest endpoint",
        ));
    }

    tracing::info!(
        caller = %caller,
        batch_size = body.results.len(),
        "bulk match ingestion requested",
    );

    let response = service.bulk_ingest_matches(body.into_inner().results).await?;

    tracing::info!(
        succeeded = response.succeeded,
        failed    = response.failed,
        total     = response.total,
        "bulk match ingestion complete",
    );

    // Always 200: a mix of successes and failures is not a server error.
    // The caller inspects per-item `status` fields.  A 400 is only returned
    // when the whole batch is structurally invalid (empty / >500 items).
    Ok(HttpResponse::Ok().json(response))
}

// =============================================================================
// ROUTES
// =============================================================================

/// Register the match-microservice routes relative to the `/matches` scope.
///
/// Called from [`crate::http::match_authority_handler::configure_routes`] so
/// both modules share a single `/matches` scope without path collisions.
pub fn configure_routes(cfg: &mut web::ServiceConfig) {
    cfg
        // ── Bulk ingestion ────────────────────────────────────────────────
        .route("/bulk", web::post().to(bulk_ingest_matches))
        // ── Single-match CRUD ─────────────────────────────────────────────
        .route("/create", web::post().to(create_match))
        .route("/{id}/details", web::get().to(get_match_details))
        .route("/{id}/report", web::post().to(report_score))
        .route("/{id}/cancel", web::post().to(cancel_match))
        // ── Disputes ──────────────────────────────────────────────────────
        .route("/{id}/dispute", web::post().to(create_match_dispute_singular))
        .route("/{id}/disputes", web::post().to(create_match_dispute))
        .route("/{id}/disputes", web::get().to(list_match_disputes))
        .route("/disputes", web::get().to(list_pending_match_disputes))
        .route(
            "/{id}/disputes/{dispute_id}/review",
            web::post().to(review_match_dispute),
        )
        .route(
            "/{id}/disputes/{dispute_id}/resolve",
            web::post().to(resolve_match_dispute),
        )
        .route(
            "/{id}/disputes/{dispute_id}/reject",
            web::post().to(reject_match_dispute),
        )
        // ── Elo & history ─────────────────────────────────────────────────
        .route("/players/{user_id}/elo", web::get().to(get_player_elo))
        .route(
            "/players/{user_id}/history",
            web::get().to(get_match_history),
        )
        // ── Matchmaking queue ─────────────────────────────────────────────
        .route("/queue/join", web::post().to(join_queue))
        .route("/queue/leave", web::post().to(leave_queue))
        .route("/queue/status", web::get().to(queue_status));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_match_type_defaults_to_casual() {
        assert!(matches!(parse_match_type(None), MatchType::Casual));
        assert!(matches!(parse_match_type(Some("nonsense")), MatchType::Casual));
        assert!(matches!(parse_match_type(Some("RANKED")), MatchType::Ranked));
        assert!(matches!(
            parse_match_type(Some(" tournament ")),
            MatchType::Tournament
        ));
        assert!(matches!(parse_match_type(Some("practice")), MatchType::Practice));
    }

    #[test]
    fn report_score_body_deserializes() {
        let json = r#"{"score":5,"opponent_score":3,"proof_url":null,"telemetry_data":null}"#;
        let body: ReportScoreBody = serde_json::from_str(json).unwrap();
        assert_eq!(body.score, 5);
        assert_eq!(body.opponent_score, 3);
    }
}
