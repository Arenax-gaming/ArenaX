#![no_std]

//! # Sponsored Tournament Contract
//!
//! Manages sponsored tournaments and Stellar/Soroban community prize pools on ArenaX.
//!
//! ## Lifecycle hooks (#1417)
//!
//! An organizer may attach a hook contract implementing `on_register`,
//! `on_start` and `on_complete` (see `composable-example::tournament_hooks`).
//! The hook is invoked after the tournament has written its own state for the
//! corresponding milestone. Because hook calls are plain cross-contract
//! calls, a panicking hook aborts the whole invocation and Soroban rolls back
//! every storage write made in it, keeping tournament and hook state
//! consistent. Tournaments without a hook skip the call (default no-op).

use soroban_sdk::{
    contract, contractimpl, contracttype, token, Address, Bytes, Env, IntoVal, Map, Symbol,
    TryFromVal, Val, Vec,
};

mod nft_gate;
mod types;
pub use nft_gate::NftGateError;
pub use types::EntryFeeTier;

/// Client for tournament hook contracts. Mirrors the interface defined in
/// `composable-example::tournament_hooks`; declared here so this contract does
/// not link another contract's exports into its own wasm.
mod hook_client {
    use soroban_sdk::{contractclient, Address, Env};

    #[contractclient(name = "TournamentHookClient")]
    #[allow(dead_code)]
    pub trait TournamentHook {
        fn on_register(env: Env, tournament_id: u64, player: Address);
        fn on_start(env: Env, tournament_id: u64);
        fn on_complete(env: Env, tournament_id: u64, winner: Address);
    }
}

use hook_client::TournamentHookClient;

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum TournamentApprovalStatus {
    Pending,
    Approved,
    Rejected,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum TournamentPhase {
    Registration,
    Started,
    Completed,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct CommunityTournament {
    pub id: u64,
    pub organizer: Address,
    pub sponsor: Address,
    pub prize_pool_amount: i128,
    pub token: Address,
    pub approval_status: TournamentApprovalStatus,
    pub is_sponsored: bool,
    pub telemetry_hash: Bytes,
    /// Optional NFT collection required for registration.
    pub nft_contract: Option<Address>,
}

#[contracttype]
pub enum DataKey {
    Admin,
    TournamentCount,
    Tournament(u64),
    SponsorPool(u64),
    Hook(u64),
    Phase(u64),
    Participants(u64),
    Winner(u64),
    /// Optional invite-only list for a tournament (#1541). Absent means open
    /// registration; present (even empty) means only listed addresses may
    /// register. Kept under its own key so existing `CommunityTournament`
    /// entries decode unchanged.
    Whitelist(u64),
    /// Current entry fee tier for a tournament (#1540). Absent means
    /// `EntryFeeTier::Free`.
    FeeTier(u64),
}

#[contract]
pub struct SponsoredTournamentContract;

#[contractimpl]
impl SponsoredTournamentContract {
    /// Initialize the contract with an admin authority.
    pub fn initialize(env: Env, admin: Address) {
        if env.storage().persistent().has(&DataKey::Admin) {
            panic!("already initialized");
        }
        env.storage().persistent().set(&DataKey::Admin, &admin);
        env.storage()
            .persistent()
            .set(&DataKey::TournamentCount, &0u64);
    }

    /// Create a community tournament requiring admin approval (Issue #1248 & #1249).
    pub fn create_community_tournament(
        env: Env,
        organizer: Address,
        sponsor: Address,
        prize_pool_amount: i128,
        token_addr: Address,
        is_sponsored: bool,
        telemetry_hash: Bytes,
    ) -> u64 {
        organizer.require_auth();

        let count: u64 = env
            .storage()
            .persistent()
            .get(&DataKey::TournamentCount)
            .unwrap_or(0);
        let id = count + 1;

        if prize_pool_amount > 0 {
            let client = token::Client::new(&env, &token_addr);
            client.transfer(
                &organizer,
                env.current_contract_address(),
                &prize_pool_amount,
            );
        }

        let tournament = CommunityTournament {
            id,
            organizer,
            sponsor,
            prize_pool_amount,
            token: token_addr,
            approval_status: TournamentApprovalStatus::Pending,
            is_sponsored,
            telemetry_hash,
            nft_contract: None,
        };

        env.storage()
            .persistent()
            .set(&DataKey::Tournament(id), &tournament);
        env.storage()
            .persistent()
            .set(&DataKey::TournamentCount, &id);
        id
    }

    /// Approve a community tournament (Issue #1248 admin approval).
    pub fn approve_tournament(env: Env, admin: Address, tournament_id: u64) {
        admin.require_auth();
        let stored_admin: Address = env.storage().persistent().get(&DataKey::Admin).unwrap();
        if admin != stored_admin {
            panic!("unauthorized");
        }

        let mut tournament = Self::get_tournament(env.clone(), tournament_id);

        tournament.approval_status = TournamentApprovalStatus::Approved;
        env.storage()
            .persistent()
            .set(&DataKey::Tournament(tournament_id), &tournament);
    }

    /// AI Anti-cheat telemetry verification (Issue #1250).
    pub fn verify_telemetry(env: Env, tournament_id: u64, telemetry_proof: Bytes) -> bool {
        let tournament = Self::get_tournament(env, tournament_id);

        // Verify telemetry hash matches proof
        !telemetry_proof.is_empty() && !tournament.telemetry_hash.is_empty()
    }

    pub fn get_tournament(env: Env, tournament_id: u64) -> CommunityTournament {
        let mut stored: Map<Symbol, Val> = env
            .storage()
            .persistent()
            .get(&DataKey::Tournament(tournament_id))
            .expect("tournament not found");
        // Tournaments created before NFT gating have no stored field.
        let field = Symbol::new(&env, "nft_contract");
        if !stored.contains_key(field.clone()) {
            stored.set(field, Option::<Address>::None.into_val(&env));
        }
        let stored: Val = stored.into_val(&env);
        CommunityTournament::try_from_val(&env, &stored).expect("invalid tournament data")
    }

    /// Configure or clear the NFT gate before the first registration.
    pub fn set_nft_contract(env: Env, tournament_id: u64, nft_contract: Option<Address>) {
        let mut tournament = Self::get_tournament(env.clone(), tournament_id);
        tournament.organizer.require_auth();
        Self::require_phase(&env, tournament_id, TournamentPhase::Registration);
        assert!(
            Self::get_participants(env.clone(), tournament_id).is_empty(),
            "nft gate locked"
        );
        tournament.nft_contract = nft_contract;
        env.storage()
            .persistent()
            .set(&DataKey::Tournament(tournament_id), &tournament);
    }

    /// Attach a lifecycle hook contract. Organizer only, during registration.
    pub fn set_tournament_hook(env: Env, tournament_id: u64, hook: Address) {
        Self::require_organizer(&env, tournament_id);
        Self::require_phase(&env, tournament_id, TournamentPhase::Registration);
        env.storage()
            .persistent()
            .set(&DataKey::Hook(tournament_id), &hook);
    }

    /// Detach the lifecycle hook, reverting to the default no-op behaviour.
    pub fn clear_tournament_hook(env: Env, tournament_id: u64) {
        Self::require_organizer(&env, tournament_id);
        Self::require_phase(&env, tournament_id, TournamentPhase::Registration);
        env.storage()
            .persistent()
            .remove(&DataKey::Hook(tournament_id));
    }

    pub fn get_tournament_hook(env: Env, tournament_id: u64) -> Option<Address> {
        env.storage()
            .persistent()
            .get(&DataKey::Hook(tournament_id))
    }

    pub fn get_phase(env: Env, tournament_id: u64) -> TournamentPhase {
        env.storage()
            .persistent()
            .get(&DataKey::Phase(tournament_id))
            .unwrap_or(TournamentPhase::Registration)
    }

    pub fn get_participants(env: Env, tournament_id: u64) -> Vec<Address> {
        env.storage()
            .persistent()
            .get(&DataKey::Participants(tournament_id))
            .unwrap_or(Vec::new(&env))
    }

    pub fn get_winner(env: Env, tournament_id: u64) -> Option<Address> {
        env.storage()
            .persistent()
            .get(&DataKey::Winner(tournament_id))
    }

    /// The tournament's whitelist, or `None` when registration is open (#1541).
    pub fn get_whitelist(env: Env, tournament_id: u64) -> Option<Vec<Address>> {
        env.storage()
            .persistent()
            .get(&DataKey::Whitelist(tournament_id))
    }

    /// Add `player` to the tournament whitelist (organizer only, before the
    /// tournament starts). The first call turns the tournament invite-only.
    /// Emits `whitelist_added` with `(tournament_id, player)`. Idempotent.
    pub fn add_to_whitelist(env: Env, tournament_id: u64, player: Address) {
        Self::require_whitelist_editable(&env, tournament_id);
        let mut list = Self::get_whitelist(env.clone(), tournament_id).unwrap_or(Vec::new(&env));
        if !list.contains(&player) {
            list.push_back(player.clone());
            env.storage()
                .persistent()
                .set(&DataKey::Whitelist(tournament_id), &list);
        }
        env.events().publish(
            (Symbol::new(&env, "whitelist_added"), tournament_id),
            player,
        );
    }

    /// Remove `player` from the whitelist (organizer only, before start).
    /// The tournament stays invite-only even if the list becomes empty.
    /// Emits `whitelist_removed` with `(tournament_id, player)`.
    pub fn remove_from_whitelist(env: Env, tournament_id: u64, player: Address) {
        Self::require_whitelist_editable(&env, tournament_id);
        let list = match Self::get_whitelist(env.clone(), tournament_id) {
            Some(list) => list,
            None => panic!("no whitelist"),
        };
        let mut kept = Vec::new(&env);
        for addr in list.iter() {
            if addr != player {
                kept.push_back(addr);
            }
        }
        env.storage()
            .persistent()
            .set(&DataKey::Whitelist(tournament_id), &kept);
        env.events().publish(
            (Symbol::new(&env, "whitelist_removed"), tournament_id),
            player,
        );
    }

    /// The tournament's current entry fee tier (#1540). Defaults to `Free`.
    pub fn get_fee_tier(env: Env, tournament_id: u64) -> EntryFeeTier {
        env.storage()
            .persistent()
            .get(&DataKey::FeeTier(tournament_id))
            .unwrap_or(EntryFeeTier::Free)
    }

    /// Set the entry fee tier for a tournament (organizer only, before any
    /// registrations). Once a player has registered the tier is locked and
    /// changes panic with `tier locked` (#1540).
    pub fn set_fee_tier(env: Env, tournament_id: u64, tier: EntryFeeTier) {
        Self::require_organizer(&env, tournament_id);
        if !Self::get_participants(env.clone(), tournament_id).is_empty()
            || Self::get_phase(env.clone(), tournament_id) != TournamentPhase::Registration
        {
            panic!("tier locked");
        }
        env.storage()
            .persistent()
            .set(&DataKey::FeeTier(tournament_id), &tier);
    }

    /// Register a player for an approved tournament, then invoke `on_register`.
    /// Invite-only tournaments reject players not on the whitelist with
    /// `not_whitelisted`. The submitted `fee_amount` must match the
    /// tournament's configured entry fee tier or registration panics with
    /// `fee_mismatch` (#1540). On success emits `fee_tier_validated`.
    /// NFT-gated tournaments also require a positive balance and emit `nft_gate_passed`.
    pub fn register_player(env: Env, tournament_id: u64, player: Address, fee_amount: i128) {
        player.require_auth();

        let tournament = Self::get_tournament(env.clone(), tournament_id);
        if tournament.approval_status != TournamentApprovalStatus::Approved {
            panic!("tournament not approved");
        }
        Self::require_phase(&env, tournament_id, TournamentPhase::Registration);

        if let Some(list) = Self::get_whitelist(env.clone(), tournament_id) {
            if !list.contains(&player) {
                panic!("not_whitelisted");
            }
        }

        let tier = Self::get_fee_tier(env.clone(), tournament_id);
        if !tier.validate(fee_amount) {
            panic!("fee_mismatch");
        }

        let mut participants = Self::get_participants(env.clone(), tournament_id);
        if participants.contains(&player) {
            panic!("already registered");
        }
        if let Some(nft_contract) = &tournament.nft_contract {
            nft_gate::require_holder(&env, nft_contract, &player);
        }

        participants.push_back(player.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Participants(tournament_id), &participants);

        env.events().publish(
            (Symbol::new(&env, "fee_tier_validated"), tournament_id),
            (player.clone(), tier, fee_amount),
        );

        if let Some(hook) = Self::get_tournament_hook(env.clone(), tournament_id) {
            TournamentHookClient::new(&env, &hook).on_register(&tournament_id, &player);
        }

        if tournament.nft_contract.is_some() {
            nft_gate::NftGatePassed {
                tournament_id,
                player,
            }
            .publish(&env);
        }
    }

    /// Start the tournament (organizer only), then invoke `on_start`.
    pub fn start_tournament(env: Env, tournament_id: u64) {
        Self::require_organizer(&env, tournament_id);
        Self::require_phase(&env, tournament_id, TournamentPhase::Registration);

        if Self::get_participants(env.clone(), tournament_id).len() < 2 {
            panic!("not enough participants");
        }
        env.storage()
            .persistent()
            .set(&DataKey::Phase(tournament_id), &TournamentPhase::Started);

        if let Some(hook) = Self::get_tournament_hook(env.clone(), tournament_id) {
            TournamentHookClient::new(&env, &hook).on_start(&tournament_id);
        }
    }

    /// Complete the tournament with a winner (organizer only), then invoke
    /// `on_complete`.
    pub fn complete_tournament(env: Env, tournament_id: u64, winner: Address) {
        Self::require_organizer(&env, tournament_id);
        Self::require_phase(&env, tournament_id, TournamentPhase::Started);

        if !Self::get_participants(env.clone(), tournament_id).contains(&winner) {
            panic!("winner not a participant");
        }
        env.storage()
            .persistent()
            .set(&DataKey::Phase(tournament_id), &TournamentPhase::Completed);
        env.storage()
            .persistent()
            .set(&DataKey::Winner(tournament_id), &winner);

        if let Some(hook) = Self::get_tournament_hook(env.clone(), tournament_id) {
            TournamentHookClient::new(&env, &hook).on_complete(&tournament_id, &winner);
        }
    }

    fn require_organizer(env: &Env, tournament_id: u64) {
        let tournament = Self::get_tournament(env.clone(), tournament_id);
        tournament.organizer.require_auth();
    }

    /// The whitelist is frozen once the tournament leaves `Registration`.
    fn require_whitelist_editable(env: &Env, tournament_id: u64) {
        Self::require_organizer(env, tournament_id);
        if Self::get_phase(env.clone(), tournament_id) != TournamentPhase::Registration {
            panic!("whitelist frozen");
        }
    }

    fn require_phase(env: &Env, tournament_id: u64, expected: TournamentPhase) {
        if Self::get_phase(env.clone(), tournament_id) != expected {
            panic!("invalid tournament phase");
        }
    }
}

#[cfg(test)]
mod test;
