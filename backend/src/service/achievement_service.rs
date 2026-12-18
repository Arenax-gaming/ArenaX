use crate::api_error::ApiError;
use crate::models::{
    Achievement, PlayerAchievement, AchievementProgress, PlayerAchievementsResponse,
    AchievementStats, AchievementUnlockedEvent,
};
use chrono::Utc;
use redis::aio::ConnectionManager;
use redis::AsyncCommands;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

/// How long a computed achievement leaderboard page is cached in Redis (#1716).
pub const ACHIEVEMENT_LEADERBOARD_CACHE_TTL_SECS: u64 = 300;
pub const ACHIEVEMENT_LEADERBOARD_DEFAULT_LIMIT: i64 = 50;
pub const ACHIEVEMENT_LEADERBOARD_MAX_LIMIT: i64 = 100;

/// One ranked player on the achievement leaderboard.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AchievementLeaderboardEntry {
    pub rank: i64,
    pub user_id: Uuid,
    pub username: String,
    pub total_points: i64,
    pub achievement_count: i64,
}

/// A cursor-paginated page of the achievement leaderboard.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AchievementLeaderboardPage {
    pub category: Option<String>,
    pub entries: Vec<AchievementLeaderboardEntry>,
    /// Opaque cursor for the next page; `None` on the last page.
    pub next_cursor: Option<String>,
}

/// Keyset position `(total_points, user_id)` of the last row of a page.
/// Encoded as `"<points>_<uuid>"`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LeaderboardCursor {
    pub total_points: i64,
    pub user_id: Uuid,
}

impl LeaderboardCursor {
    pub fn encode(&self) -> String {
        format!("{}_{}", self.total_points, self.user_id)
    }

    pub fn decode(raw: &str) -> Result<Self, ApiError> {
        let (points, id) = raw
            .split_once('_')
            .ok_or_else(|| ApiError::BadRequest("invalid cursor".into()))?;
        Ok(Self {
            total_points: points
                .parse()
                .map_err(|_| ApiError::BadRequest("invalid cursor".into()))?,
            user_id: Uuid::parse_str(id)
                .map_err(|_| ApiError::BadRequest("invalid cursor".into()))?,
        })
    }
}

/// Redis key for one leaderboard page.
pub fn achievement_leaderboard_cache_key(
    category: Option<&str>,
    cursor: Option<&str>,
    limit: i64,
) -> String {
    format!(
        "achievements:leaderboard:{}:{}:{}",
        category.unwrap_or("all"),
        cursor.unwrap_or("start"),
        limit
    )
}

pub struct AchievementService {
    db_pool: PgPool,
}

impl AchievementService {
    pub fn new(db_pool: PgPool) -> Self {
        Self { db_pool }
    }

    /// Get all achievements
    pub async fn get_all_achievements(&self) -> Result<Vec<Achievement>, ApiError> {
        let achievements = sqlx::query_as::<_, (Uuid, String, String, Option<String>, String, String, i32, i32, chrono::DateTime<chrono::Utc>)>(
            r#"
            SELECT id, name, description, icon_url, category, rarity, difficulty, points, created_at
            FROM achievements
            ORDER BY difficulty ASC, points DESC
            "#
        )
        .fetch_all(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?;

        Ok(achievements
            .into_iter()
            .map(|(id, name, description, icon_url, category, rarity, difficulty, points, created_at)| {
                Achievement {
                    id,
                    name,
                    description,
                    icon_url,
                    category,
                    rarity,
                    difficulty,
                    points,
                    created_at,
                }
            })
            .collect())
    }

    /// Get player's achievements
    pub async fn get_player_achievements(
        &self,
        player_id: Uuid,
    ) -> Result<PlayerAchievementsResponse, ApiError> {
        let username = sqlx::query_scalar::<_, String>(
            "SELECT username FROM users WHERE id = $1"
        )
        .bind(player_id)
        .fetch_optional(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?
        .ok_or_else(|| ApiError::NotFound)?;

        let achievements = sqlx::query_as::<_, (Uuid, String, i32, i32, bool, Option<chrono::DateTime<chrono::Utc>>)>(
            r#"
            SELECT a.id, a.name, pa.progress, a.points, pa.is_unlocked, pa.unlocked_at
            FROM achievements a
            LEFT JOIN player_achievements pa ON a.id = pa.achievement_id AND pa.user_id = $1
            ORDER BY a.difficulty ASC, a.points DESC
            "#
        )
        .bind(player_id)
        .fetch_all(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?;

        let mut total_achievements = 0;
        let mut unlocked_achievements = 0;
        let mut total_points = 0;

        let achievement_progress: Vec<AchievementProgress> = achievements
            .into_iter()
            .map(|(id, name, progress, max_progress, is_unlocked, unlocked_at)| {
                total_achievements += 1;
                if is_unlocked {
                    unlocked_achievements += 1;
                    total_points += max_progress;
                }

                let percentage = if max_progress > 0 {
                    (progress as f64 / max_progress as f64) * 100.0
                } else {
                    0.0
                };

                AchievementProgress {
                    achievement_id: id,
                    achievement_name: name,
                    progress,
                    max_progress,
                    percentage,
                    is_unlocked,
                    unlocked_at,
                }
            })
            .collect();

        Ok(PlayerAchievementsResponse {
            user_id: player_id,
            username,
            total_achievements,
            unlocked_achievements,
            total_points,
            achievements: achievement_progress,
        })
    }

    /// Update achievement progress
    pub async fn update_progress(
        &self,
        player_id: Uuid,
        achievement_id: Uuid,
        progress: i32,
    ) -> Result<Option<AchievementUnlockedEvent>, ApiError> {
        // Get achievement details
        let achievement = sqlx::query_as::<_, (String, i32, i32)>(
            "SELECT name, points, points as max_progress FROM achievements WHERE id = $1"
        )
        .bind(achievement_id)
        .fetch_optional(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?
        .ok_or_else(|| ApiError::NotFound)?;

        let (name, points, max_progress) = achievement;

        // Get current progress
        let current_progress = sqlx::query_scalar::<_, Option<i32>>(
            "SELECT progress FROM player_achievements WHERE user_id = $1 AND achievement_id = $2"
        )
        .bind(player_id)
        .bind(achievement_id)
        .fetch_optional(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?
        .flatten()
        .unwrap_or(0);

        let new_progress = (current_progress + progress).min(max_progress);
        let was_unlocked = current_progress >= max_progress;
        let is_now_unlocked = new_progress >= max_progress;

        // Upsert player achievement
        sqlx::query(
            r#"
            INSERT INTO player_achievements (user_id, achievement_id, progress, max_progress, is_unlocked, unlocked_at, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, NOW())
            ON CONFLICT (user_id, achievement_id) DO UPDATE SET
                progress = $3,
                is_unlocked = $5,
                unlocked_at = CASE WHEN $5 = true AND player_achievements.is_unlocked = false THEN NOW() ELSE player_achievements.unlocked_at END
            "#
        )
        .bind(player_id)
        .bind(achievement_id)
        .bind(new_progress)
        .bind(max_progress)
        .bind(is_now_unlocked)
        .bind(if is_now_unlocked { Some(Utc::now()) } else { None })
        .execute(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?;

        // Return unlock event if newly unlocked
        if is_now_unlocked && !was_unlocked {
            Ok(Some(AchievementUnlockedEvent {
                user_id: player_id,
                achievement_id,
                achievement_name: name,
                points,
                timestamp: Utc::now(),
            }))
        } else {
            Ok(None)
        }
    }

    /// Check and unlock achievements based on game event
    pub async fn check_achievements(
        &self,
        player_id: Uuid,
        event_type: &str,
        event_data: serde_json::Value,
    ) -> Result<Vec<AchievementUnlockedEvent>, ApiError> {
        let mut unlocked_events = Vec::new();

        // Get relevant achievements for this event type
        let achievements = sqlx::query_as::<_, (Uuid, String, i32)>(
            r#"
            SELECT id, name, points FROM achievements 
            WHERE category = $1 AND is_active = true
            "#
        )
        .bind(event_type)
        .fetch_all(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?;

        for (achievement_id, name, points) in achievements {
            // Determine progress increment based on event
            let progress_increment = match event_type {
                "match_won" => 1,
                "match_streak" => event_data.get("streak").and_then(|v| v.as_i64()).unwrap_or(0) as i32,
                "tournament_won" => 5,
                "tournament_participated" => 1,
                _ => 0,
            };

            if progress_increment > 0 {
                if let Ok(Some(event)) = self.update_progress(player_id, achievement_id, progress_increment).await {
                    unlocked_events.push(event);
                }
            }
        }

        Ok(unlocked_events)
    }

    /// Get achievement statistics
    pub async fn get_achievement_stats(
        &self,
        achievement_id: Uuid,
    ) -> Result<AchievementStats, ApiError> {
        let achievement = sqlx::query_as::<_, (String,)>(
            "SELECT name FROM achievements WHERE id = $1"
        )
        .bind(achievement_id)
        .fetch_optional(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?
        .ok_or_else(|| ApiError::NotFound)?;

        let (name,) = achievement;

        let total_unlocked = sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM player_achievements WHERE achievement_id = $1 AND is_unlocked = true"
        )
        .bind(achievement_id)
        .fetch_one(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?;

        let total_players = sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(DISTINCT user_id) FROM users WHERE is_active = true"
        )
        .fetch_one(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?;

        let unlock_percentage = if total_players > 0 {
            (total_unlocked as f64 / total_players as f64) * 100.0
        } else {
            0.0
        };

        Ok(AchievementStats {
            achievement_id,
            name,
            total_unlocked,
            unlock_percentage,
            average_time_to_unlock: None,
        })
    }

    /// Ranks players by total unlocked achievement points (#1716).
    ///
    /// `category` restricts both the points and the eligible players to
    /// achievements in that category, so players with nothing unlocked in it
    /// are excluded. Pagination is keyset-based on `(total_points DESC,
    /// user_id ASC)`; ranks use SQL `RANK()` so ties share a rank. Pages are
    /// cached in Redis for five minutes when a connection is supplied; cache
    /// failures fall back to the database.
    pub async fn get_achievement_leaderboard(
        &self,
        redis: Option<&ConnectionManager>,
        category: Option<String>,
        cursor: Option<String>,
        limit: Option<i64>,
    ) -> Result<AchievementLeaderboardPage, ApiError> {
        let category = category
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty());
        let cursor_raw = cursor.filter(|c| !c.is_empty());
        let after = cursor_raw
            .as_deref()
            .map(LeaderboardCursor::decode)
            .transpose()?;
        let limit = limit
            .unwrap_or(ACHIEVEMENT_LEADERBOARD_DEFAULT_LIMIT)
            .clamp(1, ACHIEVEMENT_LEADERBOARD_MAX_LIMIT);

        let cache_key = achievement_leaderboard_cache_key(
            category.as_deref(),
            cursor_raw.as_deref(),
            limit,
        );

        if let Some(redis) = redis {
            let mut conn = redis.clone();
            if let Ok(Some(cached)) = conn.get::<_, Option<String>>(&cache_key).await {
                if let Ok(page) = serde_json::from_str::<AchievementLeaderboardPage>(&cached) {
                    return Ok(page);
                }
            }
        }

        // Fetch one extra row to know whether another page exists.
        let rows = sqlx::query_as::<_, (Uuid, String, i64, i64, i64)>(
            r#"
            WITH totals AS (
                SELECT pa.user_id,
                       u.username,
                       COALESCE(SUM(a.points), 0)::BIGINT AS total_points,
                       COUNT(*)::BIGINT AS achievement_count
                FROM player_achievements pa
                JOIN achievements a ON a.id = pa.achievement_id
                JOIN users u ON u.id = pa.user_id
                WHERE pa.is_unlocked = true
                  AND ($1::TEXT IS NULL OR a.category = $1)
                GROUP BY pa.user_id, u.username
            ),
            ranked AS (
                SELECT user_id, username, total_points, achievement_count,
                       RANK() OVER (ORDER BY total_points DESC)::BIGINT AS rank
                FROM totals
            )
            SELECT user_id, username, total_points, achievement_count, rank
            FROM ranked
            WHERE $2::BIGINT IS NULL
               OR total_points < $2
               OR (total_points = $2 AND user_id > $3)
            ORDER BY total_points DESC, user_id ASC
            LIMIT $4
            "#,
        )
        .bind(category.as_deref())
        .bind(after.map(|c| c.total_points))
        .bind(after.map(|c| c.user_id))
        .bind(limit + 1)
        .fetch_all(&self.db_pool)
        .await
        .map_err(ApiError::DatabaseError)?;

        let has_more = rows.len() as i64 > limit;
        let entries: Vec<AchievementLeaderboardEntry> = rows
            .into_iter()
            .take(limit as usize)
            .map(
                |(user_id, username, total_points, achievement_count, rank)| {
                    AchievementLeaderboardEntry {
                        rank,
                        user_id,
                        username,
                        total_points,
                        achievement_count,
                    }
                },
            )
            .collect();

        let next_cursor = if has_more {
            entries.last().map(|e| {
                LeaderboardCursor {
                    total_points: e.total_points,
                    user_id: e.user_id,
                }
                .encode()
            })
        } else {
            None
        };

        let page = AchievementLeaderboardPage {
            category,
            entries,
            next_cursor,
        };

        if let Some(redis) = redis {
            if let Ok(json) = serde_json::to_string(&page) {
                let mut conn = redis.clone();
                let _: Result<(), _> = conn
                    .set_ex(&cache_key, json, ACHIEVEMENT_LEADERBOARD_CACHE_TTL_SECS)
                    .await;
            }
        }

        Ok(page)
    }

    /// Generate shareable achievement content
    pub async fn generate_share_content(
        &self,
        player_id: Uuid,
        achievement_id: Uuid,
    ) -> Result<(String, String), ApiError> {
        let (username, achievement_name) = sqlx::query_as::<_, (String, String)>(
            r#"
            SELECT u.username, a.name
            FROM users u, achievements a
            WHERE u.id = $1 AND a.id = $2
            "#
        )
        .bind(player_id)
        .bind(achievement_id)
        .fetch_optional(&self.db_pool)
        .await
        .map_err(|e| ApiError::DatabaseError(e))?
        .ok_or_else(|| ApiError::NotFound)?;

        let share_url = format!(
            "https://arenax.io/achievements/{}/{}",
            player_id, achievement_id
        );
        let share_text = format!(
            "🏆 I just unlocked the '{}' achievement on ArenaX! Join me and compete! {}",
            achievement_name, share_url
        );

        Ok((share_url, share_text))
    }
}

#[cfg(test)]
mod leaderboard_tests {
    use super::*;

    #[test]
    fn cursor_round_trips() {
        let c = LeaderboardCursor {
            total_points: 1250,
            user_id: Uuid::new_v4(),
        };
        assert_eq!(LeaderboardCursor::decode(&c.encode()).unwrap(), c);
    }

    #[test]
    fn cursor_rejects_garbage() {
        assert!(LeaderboardCursor::decode("nope").is_err());
        assert!(LeaderboardCursor::decode("x_00000000-0000-0000-0000-000000000000").is_err());
        assert!(LeaderboardCursor::decode("10_not-a-uuid").is_err());
    }

    #[test]
    fn cache_key_varies_by_category_and_cursor() {
        assert_eq!(
            achievement_leaderboard_cache_key(None, None, 50),
            "achievements:leaderboard:all:start:50"
        );
        assert_ne!(
            achievement_leaderboard_cache_key(Some("combat"), None, 50),
            achievement_leaderboard_cache_key(Some("social"), None, 50)
        );
    }
}
