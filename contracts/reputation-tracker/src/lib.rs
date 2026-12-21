#![no_std]

//! Reputation Tracker
//!
//! Tracks player reputation on-chain. A single admin (the ArenaX backend)
//! is allowed to increment or decrement a player's score; anyone can read it.
//! Scores are clamped to `[0, MAX_REPUTATION]`.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, Env, Symbol,
};

pub const INITIAL_REPUTATION: i128 = 100;
pub const MAX_REPUTATION: i128 = 1_000;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Oracle,
    Reputation(Address),
    Position(Address, u32),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PositionAttestation {
    pub player: Address,
    pub rank: u32,
    pub season_id: u32,
    pub score: u64,
    pub attested_at: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ReputationError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    Unauthorized = 4,
}

const UPDATED: Symbol = symbol_short!("rep_upd");

#[contract]
pub struct ReputationTracker;

#[contractimpl]
impl ReputationTracker {
    pub fn initialize(env: Env, admin: Address) -> Result<(), ReputationError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(ReputationError::AlreadyInitialized);
        }
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Oracle, &admin);
        Ok(())
    }

    /// Update the oracle address authorized to attest leaderboard positions.
    pub fn set_oracle(env: Env, oracle: Address) -> Result<(), ReputationError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(ReputationError::NotInitialized)?;
        admin.require_auth();
        env.storage().instance().set(&DataKey::Oracle, &oracle);
        Ok(())
    }

    /// Return the currently configured oracle address.
    pub fn get_oracle(env: Env) -> Result<Address, ReputationError> {
        env.storage()
            .instance()
            .get(&DataKey::Oracle)
            .ok_or(ReputationError::NotInitialized)
    }

    /// Attest a player's leaderboard position for a given season.
    /// Only callable by the configured oracle. Overwrites any prior attestation
    /// for the same `(player, season_id)` pair.
    pub fn attest_position(
        env: Env,
        caller: Address,
        player: Address,
        rank: u32,
        season_id: u32,
        score: u64,
    ) -> Result<PositionAttestation, ReputationError> {
        caller.require_auth();

        let oracle: Address = env
            .storage()
            .instance()
            .get(&DataKey::Oracle)
            .ok_or(ReputationError::NotInitialized)?;

        if caller != oracle {
            return Err(ReputationError::Unauthorized);
        }

        let attestation = PositionAttestation {
            player: player.clone(),
            rank,
            season_id,
            score,
            attested_at: env.ledger().timestamp(),
        };

        env.storage()
            .persistent()
            .set(&DataKey::Position(player.clone(), season_id), &attestation);

        env.events().publish(
            (Symbol::new(&env, "position_attested"), player),
            (rank, season_id, score),
        );

        Ok(attestation)
    }

    /// Retrieve the latest attested leaderboard position for `player` in `season_id`.
    pub fn get_position(
        env: Env,
        player: Address,
        season_id: u32,
    ) -> Option<PositionAttestation> {
        env.storage()
            .persistent()
            .get(&DataKey::Position(player, season_id))
    }

    /// Current reputation of `player`; unknown players start at `INITIAL_REPUTATION`.
    pub fn get_reputation(env: Env, player: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Reputation(player))
            .unwrap_or(INITIAL_REPUTATION)
    }

    pub fn increment(
        env: Env,
        player: Address,
        amount: i128,
        reason: Symbol,
    ) -> Result<i128, ReputationError> {
        Self::apply(&env, player, amount, reason)
    }

    pub fn decrement(
        env: Env,
        player: Address,
        amount: i128,
        reason: Symbol,
    ) -> Result<i128, ReputationError> {
        Self::apply(&env, player, -amount, reason)
    }

    fn apply(
        env: &Env,
        player: Address,
        delta: i128,
        reason: Symbol,
    ) -> Result<i128, ReputationError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(ReputationError::NotInitialized)?;
        admin.require_auth();

        if delta == 0 || delta.unsigned_abs() > MAX_REPUTATION as u128 {
            return Err(ReputationError::InvalidAmount);
        }

        let current = Self::get_reputation(env.clone(), player.clone());
        let updated = (current + delta).clamp(0, MAX_REPUTATION);
        env.storage()
            .persistent()
            .set(&DataKey::Reputation(player.clone()), &updated);

        env.events()
            .publish((UPDATED, player), (reason, delta, updated));
        Ok(updated)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    fn setup() -> (Env, ReputationTrackerClient<'static>) {
        let env = Env::default();
        env.mock_all_auths();
        let id = env.register(ReputationTracker, ());
        let client = ReputationTrackerClient::new(&env, &id);
        client.initialize(&Address::generate(&env));
        (env, client)
    }

    #[test]
    fn increment_and_decrement_are_clamped() {
        let (env, client) = setup();
        let player = Address::generate(&env);
        assert_eq!(client.get_reputation(&player), INITIAL_REPUTATION);
        assert_eq!(client.increment(&player, &5, &symbol_short!("fair")), 105);
        assert_eq!(client.decrement(&player, &500, &symbol_short!("cheat")), 0);
        assert_eq!(
            client.increment(&player, &1_000, &symbol_short!("fair")),
            MAX_REPUTATION
        );
    }

    #[test]
    fn rejects_zero_amount() {
        let (env, client) = setup();
        let player = Address::generate(&env);
        assert_eq!(
            client.try_increment(&player, &0, &symbol_short!("fair")),
            Err(Ok(ReputationError::InvalidAmount))
        );
    }

    #[test]
    fn oracle_can_attest_and_overwrite_position() {
        let (env, client) = setup();
        let oracle = Address::generate(&env);
        let player = Address::generate(&env);
        client.set_oracle(&oracle);

        assert_eq!(client.get_position(&player, &1), None);

        let first = client.attest_position(&oracle, &player, &5, &1, &1200);
        assert_eq!(first.rank, 5);
        assert_eq!(first.season_id, 1);
        assert_eq!(first.score, 1200);
        assert_eq!(client.get_position(&player, &1), Some(first));

        // Second attestation for the same player/season overwrites the previous one
        let second = client.attest_position(&oracle, &player, &2, &1, &2500);
        assert_eq!(second.rank, 2);
        assert_eq!(second.score, 2500);
        assert_eq!(client.get_position(&player, &1), Some(second));
    }

    #[test]
    fn non_oracle_attestation_rejected() {
        let (env, client) = setup();
        let oracle = Address::generate(&env);
        let non_oracle = Address::generate(&env);
        let player = Address::generate(&env);
        client.set_oracle(&oracle);

        assert_eq!(
            client.try_attest_position(&non_oracle, &player, &1, &1, &999),
            Err(Ok(ReputationError::Unauthorized))
        );
    }
}
