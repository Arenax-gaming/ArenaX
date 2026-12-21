use soroban_sdk::{contracttype, Address, Env, Symbol};

/// 90 days in seconds (90 * 24 * 60 * 60).
pub const PENALTY_RESET_WINDOW_SECS: u64 = 90 * 24 * 60 * 60;

/// Multiplier scale (100 = 1.0x, 150 = 1.5x, 200 = 2.0x).
pub const MULTIPLIER_SCALE: i128 = 100;
pub const MULTIPLIER_1X: i128 = 100;
pub const MULTIPLIER_1_5X: i128 = 150;
pub const MULTIPLIER_2X: i128 = 200;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PenaltyRecord {
    pub count: u32,
    pub last_penalty_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum PenaltyKey {
    Record(Address),
}

/// Returns the stored penalty record for `player`, if any.
pub fn get_record(env: &Env, player: &Address) -> Option<PenaltyRecord> {
    env.storage()
        .persistent()
        .get(&PenaltyKey::Record(player.clone()))
}

/// Returns the multiplier (scaled by `MULTIPLIER_SCALE`) for the given
/// 1-based penalty count: 1x for 1st, 1.5x for 2nd, 2x for 3rd and beyond.
pub fn multiplier_for_count(count: u32) -> i128 {
    match count {
        0 | 1 => MULTIPLIER_1X,
        2 => MULTIPLIER_1_5X,
        _ => MULTIPLIER_2X,
    }
}

/// Computes the escalated penalty, updates the player's cumulative penalty
/// count and timestamp (resetting after 90 days of inactivity), emits
/// `penalty_applied`, and returns `(final_amount, multiplier_bps, new_count)`.
pub fn apply_progressive_penalty(
    env: &Env,
    player: &Address,
    base_amount: i128,
) -> (i128, i128, u32) {
    let now = env.ledger().timestamp();
    let prior = get_record(env, player);

    let new_count = match prior {
        Some(record) if now.saturating_sub(record.last_penalty_at) < PENALTY_RESET_WINDOW_SECS => {
            record.count.saturating_add(1)
        }
        _ => 1,
    };

    let multiplier_bps = multiplier_for_count(new_count);
    let final_amount = base_amount * multiplier_bps / MULTIPLIER_SCALE;

    let updated_record = PenaltyRecord {
        count: new_count,
        last_penalty_at: now,
    };
    env.storage()
        .persistent()
        .set(&PenaltyKey::Record(player.clone()), &updated_record);

    env.events().publish(
        (Symbol::new(env, "penalty_applied"), player.clone()),
        (base_amount, multiplier_bps, final_amount),
    );

    (final_amount, multiplier_bps, new_count)
}
