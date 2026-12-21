//! Per-game-type match score rounding rules.
//!
//! Game integrations report scores with inconsistent decimal precision. Each
//! game type (`matches.game_mode`) can be given a rounding rule that is applied
//! when a score is ingested, before it is validated and stored.
//!
//! Rules live in the `metadata` of the `match_score_rounding` feature flag so
//! they can be changed live through the feature-flag API, e.g.
//!
//! ```json
//! { "rules": { "chess": "floor", "fps-arena": "ceil", "racing": "none" } }
//! ```
//!
//! A game type without a configured rule defaults to [`ScoreRoundingRule::Round`].

use serde::{Deserialize, Serialize};

/// Feature-flag key holding the per-game rounding configuration.
pub const SCORE_ROUNDING_FLAG_KEY: &str = "match_score_rounding";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScoreRoundingRule {
    Floor,
    Ceil,
    #[default]
    Round,
    None,
}

impl ScoreRoundingRule {
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "floor" => Some(Self::Floor),
            "ceil" => Some(Self::Ceil),
            "round" => Some(Self::Round),
            "none" => Some(Self::None),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Floor => "floor",
            Self::Ceil => "ceil",
            Self::Round => "round",
            Self::None => "none",
        }
    }

    /// Apply the rule. `None` returns the value unchanged.
    pub fn apply(self, value: f64) -> f64 {
        match self {
            Self::Floor => value.floor(),
            Self::Ceil => value.ceil(),
            Self::Round => value.round(),
            Self::None => value,
        }
    }

    /// Resolve the rule for `game_type` from the flag metadata. Accepts either
    /// `{ "rules": { game: rule } }` or a flat `{ game: rule }` object, matched
    /// case-insensitively. Missing or invalid entries fall back to `Round`.
    pub fn from_flag_metadata(metadata: &serde_json::Value, game_type: &str) -> Self {
        let rules = metadata.get("rules").unwrap_or(metadata);
        rules
            .as_object()
            .and_then(|map| {
                map.iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(game_type))
                    .and_then(|(_, v)| v.as_str())
            })
            .and_then(Self::parse)
            .unwrap_or_default()
    }
}

/// Round `raw` with `rule` into the integer score column.
///
/// Scores are stored as `i32`, so `none` only accepts values that are already
/// integral; a fractional value under `none` is rejected rather than silently
/// truncated.
pub fn round_score(rule: ScoreRoundingRule, raw: f64) -> Result<i32, String> {
    if !raw.is_finite() {
        return Err("score must be a finite number".into());
    }
    let rounded = rule.apply(raw);
    if rounded.fract() != 0.0 {
        return Err(format!(
            "score {raw} is fractional but the rounding rule is 'none'"
        ));
    }
    if rounded < i32::MIN as f64 || rounded > i32::MAX as f64 {
        return Err(format!("score {raw} is out of range"));
    }
    Ok(rounded as i32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn applies_each_rule() {
        assert_eq!(round_score(ScoreRoundingRule::Floor, 2.7).unwrap(), 2);
        assert_eq!(round_score(ScoreRoundingRule::Ceil, 2.1).unwrap(), 3);
        assert_eq!(round_score(ScoreRoundingRule::Round, 2.5).unwrap(), 3);
        assert_eq!(round_score(ScoreRoundingRule::None, 4.0).unwrap(), 4);
        assert!(round_score(ScoreRoundingRule::None, 4.2).is_err());
    }

    #[test]
    fn resolves_from_metadata_with_default() {
        let meta = json!({ "rules": { "Chess": "floor", "racing": "none" } });
        assert_eq!(
            ScoreRoundingRule::from_flag_metadata(&meta, "chess"),
            ScoreRoundingRule::Floor
        );
        assert_eq!(
            ScoreRoundingRule::from_flag_metadata(&meta, "racing"),
            ScoreRoundingRule::None
        );
        assert_eq!(
            ScoreRoundingRule::from_flag_metadata(&meta, "unknown"),
            ScoreRoundingRule::Round
        );
        assert_eq!(
            ScoreRoundingRule::from_flag_metadata(&json!({}), "chess"),
            ScoreRoundingRule::Round
        );
    }
}
