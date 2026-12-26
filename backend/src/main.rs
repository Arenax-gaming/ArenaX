use actix_web::{web, App, HttpServer};
use std::io;
use std::sync::Arc;
use tokio::signal;

mod api_error;
mod auth;
mod config;
mod db;
mod http;
mod metrics;
mod middleware;
mod models;
mod realtime;
mod service;
mod orchestrator;
mod security;
mod telemetry;
mod transaction;
mod validators;

use crate::config::Config;
use crate::db::{create_pool, run_startup_migrations};
use crate::middleware::cors_middleware;
use crate::middleware::anti_bot::{AntiBotConfig, AntiBotMiddleware};
use crate::middleware::csrf::{csrf_protection, csrf_token_handler};
use crate::middleware::idempotency_middleware::IdempotencyMiddleware;
use crate::middleware::ip_list::IpListMiddleware;
use crate::middleware::metrics_middleware::RequestMetrics;
use crate::middleware::rate_limit::RateLimitMiddleware;
use crate::middleware::security::{SecurityConfig, SecurityMiddleware};
use crate::middleware::security_headers::security_headers;
use crate::middleware::tenant_context::TenantContextMiddleware;
use crate::middleware::tracing_middleware::RequestTracing;
use crate::models::idempotency::IdempotencyPolicy;
use crate::service::batch_service::BatchService;
use crate::service::evidence_storage::{EvidenceStore, S3EvidenceStore};
use crate::service::gameplay_analysis::GameplayAnalysis;
use crate::service::{AntiCheatService, LoggingStellarReporter};
use crate::service::match_authority_service::MatchAuthorityService;
use crate::service::ReaperService;
use crate::realtime::event_bus::EventBus;
use crate::realtime::session_registry::SessionRegistry;
use crate::realtime::ws_broadcaster::{WsAddressBook, WsBroadcaster};
use crate::service::matchmaker::{MatchmakerService, MatchmakingConfig, EloEngine};
use crate::service::match_service::MatchService;
use crate::service::soroban_service::{NetworkConfig, SorobanService};
use crate::service::stellar_service::StellarService;
use crate::service::{
    clamp_retention_days, PostgresTelemetryIndex, TelemetryRetentionService, TelemetryUploadService,
    DEFAULT_RETENTION_DAYS,
};
use crate::service::tournament_service::TournamentService;
use crate::telemetry::init_telemetry;

#[tokio::main]
async fn main() -> io::Result<()> {
    // Load configuration
    let config = Config::from_env().expect("Failed to load configuration");

    // Reject a misspelled PAYMENT_PROVIDER at startup instead of letting
    // WalletService fall back to a gateway nobody chose (#1069).
    crate::service::payment_provider::PaymentProviderKind::from_env()
        .expect("Invalid PAYMENT_PROVIDER");

    // Initialize telemetry — kept alive for the process lifetime so spans
    // are flushed to the OTLP exporter (Jaeger/Datadog) on shutdown.
    let _telemetry_guard = init_telemetry();

    // Register Prometheus collectors so they show up in /metrics even
    // before their first observation.
    crate::metrics::init_metrics();

    // Create database pool
    let db_pool = create_pool(&config)
        .await
        .expect("Failed to create database pool");

    run_startup_migrations(&config, &db_pool)
        .await
        .expect("Failed to run database migrations");

    // Periodically snapshot DB pool utilization into the
    // db_pool_connections_active / db_pool_connections_idle gauges.
    let pool_metrics_handle = db_pool.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(15));
        loop {
            interval.tick().await;
            crate::metrics::record_pool_stats(
                pool_metrics_handle.size(),
                pool_metrics_handle.num_idle(),
            );
        }
    });

    // Spawn the Reaper — forfeits players who miss the reporting deadline
    let reaper = Arc::new(ReaperService::new(db_pool.clone()));
    reaper.run();

    // Create Redis client (placeholder)
    // let redis_client = redis::Client::open(config.redis.url.clone()).unwrap();
    // Spawn tournament orchestrator polling worker
    let _orchestrator_handle = crate::orchestrator::TournamentOrchestrator::spawn_polling_worker(
        db_pool.clone(),
        60,
    );
    tracing::info!("Tournament orchestrator polling worker started");

    // Spawn the job queue worker for async tournament bracket/prize processing.
    let _job_worker_handle = crate::orchestrator::TournamentOrchestrator::spawn_job_worker(
        Arc::new(TournamentService::new(db_pool.clone())),
    );
    tracing::info!("Tournament job queue worker started");

    // Create Redis connection manager
    let redis_client = redis::Client::open(config.redis.url.clone())
        .expect("Failed to create Redis client");
    let redis_conn = redis::aio::ConnectionManager::new(redis_client.clone())
        .await
        .expect("Failed to create Redis connection manager");

    // Seed IP whitelist/blacklist from env vars
    {
        let mut seed_conn = redis_conn.clone();
        crate::middleware::ip_list::seed_from_env(&mut seed_conn).await;
    }

    // Initialize matchmaking service — pass the shared ConnectionManager so
    // the service never opens a new connection per request.
    let matchmaking_config = MatchmakingConfig::default();
    let matchmaker_service = Arc::new(MatchmakerService::new(
        db_pool.clone(),
        redis_conn.clone(),
        matchmaking_config,
    ));

    // Build idempotency middleware policy from config
    let idempotency_policy = IdempotencyPolicy {
        enabled: true,
        key_header_name: "Idempotency-Key".to_string(),
        ttl_seconds: config.idempotency.ttl_seconds,
        max_response_size_kb: config.idempotency.max_response_size_kb,
        conflict_status_code: 422,
    };

    // Start background matchmaker worker
    let matchmaker_worker = matchmaker_service.clone();
    tokio::spawn(async move {
        if let Err(e) = matchmaker_worker.start_matchmaker_worker().await {
            tracing::error!("Matchmaker worker error: {:?}", e);
        }
    });
    tracing::info!("Matchmaker worker started");

    // Initialize ELO engine
    let elo_engine = Arc::new(EloEngine::new(32.0)); // K-Factor 32

    // Build the shared Soroban service used for on-chain prize distribution.
    // The network URL from config drives testnet vs mainnet selection.
    let stellar_network_passphrase = if config.stellar.network_url.contains("testnet") {
        "Test SDF Network ; September 2015".to_string()
    } else {
        "Public Global Stellar Network ; September 2015".to_string()
    };
    let soroban_network = NetworkConfig::custom(
        config.stellar.network_url.clone(),
        stellar_network_passphrase.clone(),
    );
    let soroban_service = Arc::new(SorobanService::new(soroban_network));

    // Stellar integration microservice (Issue #1282) — account management,
    // token transfers, escrow/prize payouts and transaction inspection.
    let stellar_service = Arc::new(StellarService::new(
        Arc::new(db_pool.clone()),
        Some(Arc::new(redis_client.clone())),
        config.stellar.network_url.clone(),
        stellar_network_passphrase.clone(),
        Some(config.stellar.admin_secret.clone()),
    ));

    // Shared TournamentService wired with Soroban so distribute_prizes can
    // execute real on-chain transfers via the prize contract.
    let tournament_service = Arc::new(
        TournamentService::new(db_pool.clone())
            .with_state_backend(
                crate::service::distributed_tournament_state::TournamentStateBackend::redis(
                    redis_conn.clone(),
                ),
            )
            .with_soroban(
                soroban_service.clone(),
                config.stellar.soroban_contract_prize.clone(),
                config.stellar.admin_secret.clone(),
            ),
    );

    // MatchAuthorityService — handles the on-chain match lifecycle FSM.
    // The protocol signer secret is the Stellar admin key; the match
    // lifecycle contract address is read from SOROBAN_CONTRACT_MATCH
    // (falls back to SOROBAN_CONTRACT_PRIZE for backwards compatibility).
    let match_events = crate::realtime::event_stream::EventStream::redis(
        redis_conn.clone(),
        crate::realtime::event_stream::MATCH_STATE_STREAM,
        5,
    );

    let match_authority_service = Arc::new(
        MatchAuthorityService::new(
            db_pool.clone(),
            soroban_service.clone(),
            config.stellar.soroban_contract_match.clone(),
        )
        .with_match_outcome_contract(config.stellar.soroban_contract_match_outcome.clone())
        .with_match_events(match_events.clone()),
    );
    // Store the signer secret in app_data using the SignerSecret newtype so
    // it doesn't collide with any other web::Data<String> entries.
    let protocol_signer_secret =
        crate::http::match_authority_handler::SignerSecret(config.stellar.admin_secret.clone());

    // Reputation penalties burn tokens via the reputation contract — Issue #1231
    let reputation_penalty_service = Arc::new(
        crate::service::reputation_penalty_service::ReputationPenaltyService::new(
            db_pool.clone(),
            soroban_service.clone(),
            config.stellar.soroban_contract_reputation.clone(),
            config.stellar.admin_secret.clone(),
        ),
    );

    // Initialize BatchService — Issue #952
    let batch_service = Arc::new(BatchService::new(db_pool.clone()));

    // Fan-out notification delivery (in-app/push/email) — Issue #1107
    let notification_service = Arc::new(crate::service::notification_service::NotificationService::new(
        db_pool.clone(),
        config.notifications.sendgrid_api_key.clone(),
        config.notifications.sendgrid_from_email.clone(),
    ));

    // Initialize real-time infrastructure
    let event_bus = EventBus::new(redis_conn.clone());
    let chat_service = Arc::new(crate::service::chat::ChatService::redis(
        redis_conn.clone(),
        Some(event_bus.clone()),
    ));
    let session_registry = Arc::new(SessionRegistry::new());
    let address_book = Arc::new(WsAddressBook::new());

    // Database-backed match microservice (Issue #1280) — creation, score
    // reporting, disputes, Elo ratings and matchmaking-queue management.
    let match_service = Arc::new(
        MatchService::new(db_pool.clone())
            .with_redis(Arc::new(redis_client.clone()))
            .with_event_bus(event_bus.clone())
            .with_match_events(match_events.clone()),
    );

    // Response cache for read-heavy endpoints — Issue #910
    let response_cache = crate::middleware::cache::ResponseCache::new(redis_conn.clone());

    // Weekly→monthly leaderboard rollup — Issue #1226, and the season-end
    // staking snapshot that runs with it — Issue #1524.
    {
        let monthly = crate::service::monthly_leaderboard::MonthlyLeaderboardService::new(
            redis_conn.clone(),
        );
        let snapshot_pool = db_pool.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(3600));
            loop {
                interval.tick().await;
                if let Err(error) = monthly.rollup_completed_weeks().await {
                    tracing::warn!(%error, "monthly leaderboard rollup failed");
                }
                match monthly.take_season_end_snapshots(&snapshot_pool).await {
                    Ok(0) => {}
                    Ok(rows) => {
                        tracing::info!(rows, "staking snapshot taken for closed seasons")
                    }
                    Err(error) => {
                        tracing::warn!(%error, "season-end staking snapshot job failed")
                    }
                }
            }
        });
    }

    // Real-time leaderboard deltas — Issue #900
    let leaderboard_broadcaster = Arc::new(
        crate::realtime::leaderboard_broadcaster::LeaderboardBroadcaster::new(event_bus.clone()),
    );

    // The per-player throttle holds back the tail of a burst until something
    // else arrives to shake it loose. This timer is that something: it costs
    // one lock acquisition per second per category and guarantees the last
    // change a player made is delivered within a second of happening.
    {
        let broadcaster = leaderboard_broadcaster.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(1));
            loop {
                ticker.tick().await;
                broadcaster.flush_all().await;
            }
        });
    }

    // Each process consumes the full leaderboard stream into its own cache
    // (Issue #1255). A separate consumer group per process is what makes
    // every instance see every update.
    let leaderboard_sync = Arc::new(
        crate::service::leaderboard_sync::LeaderboardSync::new(
            format!("backend-{}", std::process::id()),
            crate::realtime::event_stream::EventStream::redis(
                redis_conn.clone(),
                crate::service::leaderboard_sync::LEADERBOARD_STREAM,
                5,
            ),
        )
        .with_weekly_stream(crate::realtime::event_stream::EventStream::redis(
            redis_conn.clone(),
            crate::service::leaderboard_sync::WEEKLY_ROLLOVER_STREAM,
            5,
        )),
    );
    {
        let sync = leaderboard_sync.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(1));
            loop {
                ticker.tick().await;
                if let Err(error) = sync.consume_pending().await {
                    tracing::warn!(%error, "leaderboard sync consume failed");
                }
            }
        });
    }

    // Automated weekly leaderboard season rollover with prize distribution
    // — Issue #1572. Runs every Sunday at 23:59 UTC: snapshots final
    // standings, settles prizes for the top 5 via RewardSettlementService,
    // notifies recipients, and publishes a summary event. Idempotent per
    // ISO week, so this is safe even across a restart.
    let _weekly_rollover_handle = {
        let reward_settlement_service = Arc::new(
            crate::service::reward_settlement_service::RewardSettlementService::new(
                db_pool.clone(),
            ),
        );
        crate::service::weekly_leaderboard::spawn_weekly_rollover_worker(
            redis_conn.clone(),
            reward_settlement_service,
            notification_service.clone(),
            leaderboard_sync.clone(),
            5,
        )
    };

    // Initialize Auth Services for Realtime
    let jwt_config = crate::auth::jwt_service::JwtConfig::from_config(
        config.auth.jwt_secret.clone(),
        &config.auth.jwt_expires_in,
        &config.auth.jwt_refresh_expires_in,
    );
    let jwt_service = Arc::new(crate::auth::jwt_service::JwtService::new(jwt_config.clone(), redis_conn.clone()));
    let auth_guard = Arc::new(crate::realtime::auth::RealtimeAuth::new(db_pool.clone()));

    // Build the AuthService used by HTTP handlers (refresh-token rotation,
    // session management, login, register, etc.)
    let auth_service = crate::service::auth_service::AuthService::new(
        db_pool.clone(),
        crate::auth::jwt_service::JwtService::new(jwt_config, redis_conn.clone()),
    )
    .with_redis(Arc::new(redis_client.clone()));

    // Start Redis Pub/Sub subscriber (broadcasts to local WebSocket actors)
    let broadcaster = WsBroadcaster::new(
        config.redis.url.clone(),
        session_registry.clone(),
        address_book.clone(),
    );
    let _broadcaster_handles = broadcaster.start();

    tracing::info!(
        "Starting ArenaX backend server on {}:{}",
        config.server.host,
        config.server.port
    );

    // Snapshot the rate limit config so it can be moved into the HttpServer closure.
    let rate_limit_config = config.rate_limit.clone();

    // Tamper-evident dispute evidence storage (#1081, #1076).
    let evidence_store: Arc<dyn EvidenceStore> = Arc::new(S3EvidenceStore::new(&config.storage));

    // Anti-cheat microservice (#1281): screenshot + telemetry analysis,
    // suspicious-activity flagging, and PostgreSQL/Stellar result logging.
    //
    // Detection rules are admin-editable rows (#1525). The cache is seeded from
    // the database and refreshed every 60 seconds by the task below.
    let anti_cheat_config_store = Arc::new(
        crate::service::anti_cheat_config::AntiCheatConfigStore::new(
            crate::service::anti_cheat_config::RULE_REFRESH_INTERVAL,
            Arc::new(crate::service::anti_cheat_config::DefaultConfigProvider),
        ),
    );
    // Load the admin-editable rules at startup; a database that has not been
    // migrated yet falls back to the compiled-in defaults.
    match crate::service::anti_cheat_config::AntiCheatConfig::load_from_db(&db_pool).await {
        Ok(loaded) => anti_cheat_config_store.set_config(loaded),
        Err(error) => tracing::warn!(
            %error,
            "anti-cheat rules unavailable at startup; using compiled-in defaults"
        ),
    }
    {
        let store = anti_cheat_config_store.clone();
        let pool = db_pool.clone();
        tokio::spawn(async move {
            store
                .refresh_loop(
                    pool,
                    crate::service::anti_cheat_config::RULE_REFRESH_INTERVAL,
                )
                .await;
        });
    }
    let gameplay_analysis = Arc::new(
        GameplayAnalysis::new(Some(event_bus.clone()))
            .with_config(anti_cheat_config_store.clone()),
    );
    let stellar_reporter: Arc<dyn crate::service::StellarReporter> =
        Arc::new(LoggingStellarReporter::new());
    let anti_cheat_service = Arc::new(AntiCheatService::new(
        db_pool.clone(),
        Some(evidence_store.clone()),
        gameplay_analysis.clone(),
        stellar_reporter,
    ));

    // Gameplay telemetry (anti-cheat): a recorded session is uploaded to the
    // same S3/MinIO bucket under the `telemetry/` prefix and linked to its
    // match, then purged once its retention window elapses.
    let telemetry_retention_days = clamp_retention_days(
        std::env::var("TELEMETRY_RETENTION_DAYS")
            .ok()
            .and_then(|value| value.trim().parse::<i64>().ok())
            .unwrap_or(DEFAULT_RETENTION_DAYS),
    );
    let telemetry_index: Arc<PostgresTelemetryIndex> =
        Arc::new(PostgresTelemetryIndex::new(db_pool.clone()));
    let telemetry_upload_service = Arc::new(TelemetryUploadService::new(
        evidence_store.clone(),
        telemetry_index.clone(),
        telemetry_retention_days,
    ));
    tracing::info!(
        retention_days = telemetry_retention_days,
        "Gameplay telemetry retention window"
    );

    // Hourly sweep of expired recordings. A bucket lifecycle rule on the
    // `telemetry/` prefix is the second line of defence for objects this
    // index never saw.
    let telemetry_retention = Arc::new(TelemetryRetentionService::new(
        evidence_store.clone(),
        telemetry_index,
    ));
    telemetry_retention.run();

    let sponsored_tokens = Arc::new(crate::service::sponsored_tokens::SponsoredTokens::new());

    let server = HttpServer::new(move || {
        App::new()
            .app_data(web::Data::new(db_pool.clone()))
            .app_data(web::Data::new(redis_conn.clone()))
            .app_data(web::Data::new(Arc::new(redis_client.clone())))
            .app_data(web::Data::new(auth_service.clone()))
            .app_data(web::Data::new(event_bus.clone()))
            .app_data(web::Data::new(chat_service.clone()))
            .app_data(web::Data::new(response_cache.clone()))
            .app_data(web::Data::new(leaderboard_broadcaster.clone()))
            .app_data(web::Data::new(leaderboard_sync.clone()))
            .app_data(web::Data::new(session_registry.clone()))
            .app_data(web::Data::new(address_book.clone()))
            .app_data(web::Data::new(jwt_service.clone()))
            .app_data(web::Data::new(auth_guard.clone()))
            .app_data(web::Data::new(std::sync::Arc::new(redis_conn.clone())))
            .app_data(web::Data::new(matchmaker_service.clone()))
            .app_data(web::Data::new(elo_engine.clone()))
            .app_data(web::Data::new(tournament_service.clone()))
            .app_data(web::Data::new(sponsored_tokens.clone()))
            // Match authority service + protocol signer for on-chain match lifecycle
            .app_data(web::Data::new(batch_service.clone()))
            .app_data(web::Data::new(notification_service.clone()))
            .app_data(web::Data::new(match_authority_service.clone()))
            .app_data(web::Data::new(match_events.clone()))
            .app_data(web::Data::new(protocol_signer_secret.clone()))
            .app_data(web::Data::new(evidence_store.clone()))
            .app_data(web::Data::new(anti_cheat_service.clone()))
            .app_data(web::Data::new(telemetry_upload_service.clone()))
            .app_data(web::Data::new(reputation_penalty_service.clone()))
            .app_data(web::Data::new(anti_cheat_config_store.clone()))
            // Malformed bodies/parameters are answered through `ApiError` so
            // the response is the same JSON error envelope as every handler
            // (Issue #1523).
            .app_data(
                web::JsonConfig::default().error_handler(crate::api_error::json_error_handler),
            )
            .app_data(
                web::QueryConfig::default().error_handler(crate::api_error::query_error_handler),
            )
            .app_data(
                web::PathConfig::default().error_handler(crate::api_error::path_error_handler),
            )
            .wrap(TenantContextMiddleware)
            .wrap(IdempotencyMiddleware::new(redis_conn.clone(), idempotency_policy.clone()))
            .wrap(RateLimitMiddleware::new(redis_conn.clone(), rate_limit_config.clone()))
            .wrap(SecurityMiddleware::new(redis_conn.clone(), SecurityConfig::default()))
            .wrap(AntiBotMiddleware::new(redis_conn.clone(), AntiBotConfig::default()))
            .wrap(IpListMiddleware::new(redis_conn.clone()))
            .wrap(actix_web::middleware::from_fn(csrf_protection))
            .wrap(cors_middleware())
            .wrap(actix_web::middleware::Logger::default())
            .wrap(RequestMetrics::new())
            // RequestTracing sees the request first (extracts trace context /
            // correlation id) and the response last (records latency,
            // stamps correlation headers) among the "inner" layers below.
            .wrap(RequestTracing::new())
                        // Reports 5xx responses and panics from any layer inside this
            // one to Sentry (see telemetry.rs::init_sentry — no-op when
            // SENTRY_DSN is unset).
            .wrap(sentry_actix::Sentry::new())
            // Outermost: guarantees security headers land on every response,
            // including ones short-circuited by an inner layer (CORS
            // preflight, CSRF rejection, rate limiting, etc).
            .wrap(actix_web::middleware::from_fn(security_headers))
            // Unauthenticated Prometheus scrape target — kept outside the
            // `/api` scope (and its rate-limit/idempotency/security
            // middleware) so scraping never competes with real traffic.
            .route("/metrics", web::get().to(crate::metrics::metrics_handler))
            .service(
                web::scope("/api")
                    .route("/health", web::get().to(crate::http::health::health_check))
                    .route("/health/live", web::get().to(crate::http::health::liveness_check))
                    .route("/health/ready", web::get().to(crate::http::health::readiness_check))
                    .route("/health/stellar", web::get().to(crate::http::health::stellar_health_check))
                    .route("/csrf-token", web::get().to(csrf_token_handler))
                    // Batch operations endpoints — Issue #952
                    .configure(crate::http::batch_handler::configure_routes)
                    // OpenAPI 3.0 docs — Issue #901
                    .configure(crate::http::docs_handler::configure_routes)
                    // Anti-bot detection endpoints — Issue #903
                    .configure(crate::http::anti_bot_handler::configure_routes)
                    // Anti-cheat microservice endpoints — Issue #1281
                    .configure(crate::http::anti_cheat_handler::configure_routes)
                    // Gameplay telemetry upload + match linkage (anti-cheat)
                    .configure(crate::http::telemetry_handler::configure_routes)
                    // IP whitelist/blacklist admin endpoints — Issue #975
                    .configure(crate::http::ip_list_handler::configure_routes)
                    // Player statistics aggregation endpoints — Issue #904
                    .configure(crate::http::player_stats_handler::configure_routes)
                    // Feature toggle management — Issue #948
                    .configure(crate::http::feature_flag_handler::configure_routes)
                    // Auth endpoints (login, register, refresh are rate-limited strictly)
                    .configure(crate::http::auth_handler::configure_routes)
                    .configure(crate::http::users::configure_routes)
                    // Achievement leaderboard — Issue #1716
                    .route(
                        "/achievements/leaderboard",
                        web::get().to(crate::http::achievement_handler::get_achievement_leaderboard),
                    )
                    .route(
                        "/notifications",
                        web::get().to(crate::http::notification_handler::get_notifications),
                    )
                    .route(
                        "/notifications",
                        web::post().to(crate::http::notification_handler::create_notification),
                    )
                    .route(
                        "/notifications/read-all",
                        web::patch().to(crate::http::notification_handler::mark_all_read),
                    )
                    .route(
                        "/notifications/{id}/read",
                        web::patch().to(crate::http::notification_handler::mark_notification_read),
                    )
                    .route(
                        "/notifications/{id}",
                        web::delete().to(crate::http::notification_handler::delete_notification),
                    )
                    // Push notification service (FCM) — Issue #908
                    .service(
                        web::scope("/push")
                            .route("/devices", web::post().to(crate::http::push_notification_handler::register_device))
                            .route("/devices", web::delete().to(crate::http::push_notification_handler::unregister_device))
                            .route("/send/{user_id}", web::post().to(crate::http::push_notification_handler::send_push_to_user)),
                    )
                    // Social feed — cursor pagination (#1528). The offset
                    // variant is deprecated but served for existing clients.
                    .service(
                        web::scope("/social")
                            .route("/feed", web::get().to(crate::http::social_handler::get_feed))
                            .route("/feed", web::post().to(crate::http::social_handler::create_post))
                            .route(
                                "/feed/offset",
                                web::get().to(crate::http::social_handler::get_feed_offset),
                            ),
                    )
                    // Wallet endpoints
                    .service(
                        web::scope("/wallet")
                            .route("", web::get().to(crate::http::wallet::get_wallet))
                            .route("/transactions", web::get().to(crate::http::wallet::get_transaction_history))
                            .route("/statement", web::get().to(crate::http::wallet::get_wallet_statement))
                            .route("/deposit", web::post().to(crate::http::wallet::initiate_deposit))
                            .route("/deposit/verify", web::post().to(crate::http::wallet::verify_deposit))
                            .route("/withdraw", web::post().to(crate::http::wallet::initiate_withdrawal))
                    )
                    // Reputation endpoints
                    .route(
                        "/reputation/player/{user_id}",
                        web::get().to(crate::http::reputation_handler::get_player_reputation),
                    )
                    .route(
                        "/reputation/history/{user_id}",
                        web::get().to(crate::http::reputation_handler::get_reputation_history),
                    )
                    .route(
                        "/reputation/bad-actors",
                        web::get().to(crate::http::reputation_handler::get_bad_actors),
                    )
                    .route(
                        "/reputation/bad-actors/{user_id}/remove",
                        web::post().to(crate::http::reputation_handler::remove_bad_actor_flag),
                    )
                    .route(
                        "/reputation/stats",
                        web::get().to(crate::http::reputation_handler::get_reputation_stats),
                    )
                    // Staking endpoints
                    .service(
                        web::scope("/staking")
                            .route("/stake", web::post().to(crate::http::staking_handler::stake_for_rewards))
                            .route("/claim", web::post().to(crate::http::staking_handler::claim_rewards))
                            .route("/unstake/{user_id}", web::delete().to(crate::http::staking_handler::unstake))
                            .route("/position/{user_id}", web::get().to(crate::http::staking_handler::get_position))
                            .route("/stats", web::get().to(crate::http::staking_handler::get_staking_stats))
                            // Season-end staking snapshot, admin review (#1524)
                            .route("/snapshots/{season_id}", web::get().to(crate::http::staking_handler::get_season_snapshots))
                    )
                    // Analytics endpoints
                    .service(
                        web::scope("/analytics")
                            .route("/match", web::post().to(crate::http::analytics_handler::record_match))
                            .route("/behaviour", web::post().to(crate::http::analytics_handler::record_player_behaviour))
                            .route("/game/{game_id}", web::get().to(crate::http::analytics_handler::get_game_metrics))
                            .route("/platform", web::get().to(crate::http::analytics_handler::get_platform_metrics))
                            .route("/player/{user_id}", web::get().to(crate::http::analytics_handler::get_player_insights))
                    )
                    // Tournament endpoints — full lifecycle
                    .configure(crate::http::tournament_handler::configure_routes)
                    // Match authority endpoints — on-chain match FSM
                    .configure(crate::http::match_authority_handler::configure_routes)
                    // Stellar integration microservice — Issue #1282
                    .configure(crate::http::stellar_handler::configure_routes)
                    // Dispute resolution endpoints — ticketed, escalatable disputes (Issue #909)
                    .configure(crate::http::dispute_handler::configure_routes)
                    // Gas endpoints
                    .service(
                        web::scope("/gas")
                            .route("/estimate", web::post().to(crate::http::gas_estimation_handler::estimate))
                    )
                    // Async payment webhooks — Paystack + Flutterwave (#1157)
                    .configure(crate::http::webhook_handler::configure_routes)
                    // Matchmaking endpoints
                    .service(
                        web::scope("/matchmaking")
                            .route("/join", web::post().to(crate::http::matchmaking::join_queue))
                            .route("/leave", web::post().to(crate::http::matchmaking::leave_queue))
                            .route("/status/{game}/{game_mode}", web::get().to(crate::http::matchmaking::get_queue_status))
                            .route("/stats", web::get().to(crate::http::matchmaking::get_matchmaking_stats))
                            .route("/metrics", web::get().to(crate::http::matchmaking::get_matchmaking_metrics_dashboard))
                            // ELO progression with optional from/to date filtering (#1400).
                            .route("/elo/{game}", web::get().to(crate::http::matchmaking::get_elo_history_range))
                            .route("/elo/{game}/current", web::get().to(crate::http::matchmaking::get_elo))
                            .route("/elo/{game}/{page}/{limit}", web::get().to(crate::http::matchmaking::get_elo_history))
                    )
                    // Idempotency endpoints
                    .service(
                        web::scope("/idempotency")
                            .route("/generate-key", web::post().to(crate::http::idempotency::generate_key))
                            .route("/stats", web::get().to(crate::http::idempotency::get_stats))
                            .route("/user-keys", web::get().to(crate::http::idempotency::get_user_keys))
                            .route("/invalidate/{key}", web::delete().to(crate::http::idempotency::invalidate_key))
                            .route("/cleanup", web::post().to(crate::http::idempotency::cleanup_expired))
                            .route("/config", web::put().to(crate::http::idempotency::update_config))
                            .route("/config/{route}", web::get().to(crate::http::idempotency::get_route_config))
                            .route("/validate", web::post().to(crate::http::idempotency::validate_key))
                            .route("/info", web::get().to(crate::http::idempotency::get_framework_info))
                    )
                    // Idempotency test endpoints
                    .service(
                        web::scope("/test")
                            .route("/idempotency", web::post().to(crate::http::idempotency_examples::test_idempotency_behavior))
                            .route("/payment", web::post().to(crate::http::idempotency_examples::create_payment_simulation))
                            .route("/refund", web::post().to(crate::http::idempotency_examples::create_refund_simulation))
                            .route("/deposit", web::post().to(crate::http::idempotency_examples::wallet_deposit_simulation))
                            .route("/conflict", web::post().to(crate::http::idempotency_examples::demonstrate_conflict))
                            .route("/performance", web::get().to(crate::http::idempotency_examples::performance_test))
                            .route("/cleanup", web::delete().to(crate::http::idempotency_examples::cleanup_test_data))
                            .route("/health", web::get().to(crate::http::idempotency_examples::idempotency_health_check))
                            .route("/config", web::get().to(crate::http::idempotency_examples::get_idempotency_config))
                    )
                    // Weekly leaderboard (Issue #1225)
                    .route("/leaderboard", web::get().to(crate::http::leaderboard_handler::get_period_leaderboard))
                    // Leaderboard endpoints
                    .route(
                        "/leaderboard",
                        web::get().to(crate::http::leaderboard_handler::get_leaderboard_by_period),
                    )
                    .service(
                        web::scope("/leaderboards")
                            .route("/{category}", web::get().to(crate::http::leaderboard_handler::get_leaderboard))
                            .route("/{category}/season/{season}", web::get().to(crate::http::leaderboard_handler::get_seasonal_leaderboard))
                            .route("/{category}/player/{player_id}", web::get().to(crate::http::leaderboard_handler::get_player_rank))
                            .route("/{category}/player/{player_id}/elo-history", web::get().to(crate::http::leaderboard_handler::get_elo_history))
                            .route("/{category}/history/{player_id}", web::get().to(crate::http::leaderboard_handler::get_rank_history))
                            .route("/{category}/refresh", web::post().to(crate::http::leaderboard_handler::refresh_leaderboard))
                            .route("/{category}/stats", web::get().to(crate::http::leaderboard_handler::get_leaderboard_stats))
                    ),
            )
            // Registered at the app level, not inside the `/api` scope above:
            // both modules declare their own `/api/...` scope, so nesting them
            // would produce `/api/api/...`.
            //
            // Player suspensions and appeals — Issue #906
            .configure(crate::http::suspension_handler::configure)
            // Email notification preferences and unsubscribe — Issue #905
            .configure(crate::http::email_handler::configure)
            // Cache hit/miss metrics — Issue #910
            .configure(crate::http::cache_handler::configure)
            // Audit log endpoints — Issue #863 / #1066
            .configure(crate::http::audit_handler::configure)
            // Runtime anti-cheat rule editing — Issue #1525
            .configure(crate::http::anti_cheat_handler::configure_admin)
            // Tournament sponsorship packages and admin endpoints — Issue #1419
            .configure(crate::service::sponsored_tokens::configure)
            .configure(crate::service::sponsored_tokens::configure_admin)
            .configure(crate::realtime::user_ws::configure_ws_route)
            .configure(crate::service::chat::configure)
            // Unmatched routes answer the uniform JSON 404 envelope instead of
            // actix's plain-text default (Issue #1523).
            .default_service(web::to(crate::api_error::not_found_handler))
    })
    .bind((config.server.host.clone(), config.server.port))?
    .run();

    // Graceful shutdown
    let server_handle = server.handle();
    tokio::spawn(async move {
        signal::ctrl_c()
            .await
            .expect("Failed to listen for shutdown signal");
        tracing::info!("Shutdown signal received, stopping server...");
        server_handle.stop(true).await;
    });

    server.await
}
