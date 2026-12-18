//! Per-tournament spending allowances for sponsored tokens (#1699).
//!
//! A sponsor (the asset's `issuer`, i.e. the token owner) grants a spender a
//! budget to pay out from its pool. Budgets may be global or scoped to a
//! single tournament so one event cannot drain another event's budget.
//! When spending, a tournament-scoped allowance is used if one has been set;
//! otherwise the spend falls back to the global allowance.

use soroban_sdk::{contracttype, Address, Env, Symbol};

pub type TournamentId = u64;

#[contracttype]
#[derive(Clone, Debug)]
pub enum AllowanceKey {
    /// Global allowance: (sponsor, spender).
    Global(Symbol, Address),
    /// Tournament-scoped allowance: (sponsor, spender, tournament).
    Tournament(Symbol, Address, TournamentId),
}

pub fn global(env: &Env, sponsor_id: &Symbol, spender: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&AllowanceKey::Global(sponsor_id.clone(), spender.clone()))
        .unwrap_or(0)
}

pub fn set_global(env: &Env, sponsor_id: &Symbol, spender: &Address, amount: i128) {
    env.storage().persistent().set(
        &AllowanceKey::Global(sponsor_id.clone(), spender.clone()),
        &amount,
    );
}

/// `None` when no tournament-scoped allowance was ever set (fall back to the
/// global allowance); `Some(0)` once a scoped budget is exhausted.
pub fn tournament(
    env: &Env,
    sponsor_id: &Symbol,
    spender: &Address,
    tournament_id: TournamentId,
) -> Option<i128> {
    env.storage().persistent().get(&AllowanceKey::Tournament(
        sponsor_id.clone(),
        spender.clone(),
        tournament_id,
    ))
}

pub fn set_tournament(
    env: &Env,
    sponsor_id: &Symbol,
    spender: &Address,
    tournament_id: TournamentId,
    amount: i128,
) {
    env.storage().persistent().set(
        &AllowanceKey::Tournament(sponsor_id.clone(), spender.clone(), tournament_id),
        &amount,
    );
}

/// Deduct `amount` from the applicable allowance: the tournament-scoped one
/// when set (leaving the global allowance untouched), else the global one.
pub fn consume(
    env: &Env,
    sponsor_id: &Symbol,
    spender: &Address,
    tournament_id: TournamentId,
    amount: i128,
) {
    match tournament(env, sponsor_id, spender, tournament_id) {
        Some(remaining) => {
            if amount > remaining {
                panic!("tournament allowance exceeded");
            }
            set_tournament(env, sponsor_id, spender, tournament_id, remaining - amount);
        }
        None => {
            let remaining = global(env, sponsor_id, spender);
            if amount > remaining {
                panic!("allowance exceeded");
            }
            set_global(env, sponsor_id, spender, remaining - amount);
        }
    }
}
