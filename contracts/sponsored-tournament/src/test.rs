#![cfg(test)]

extern crate std;

use super::*;
use composable_example::tournament_hooks::{
    ComposableTournamentHooks, ComposableTournamentHooksClient, STAGE_COMPLETE, STAGE_REGISTER,
    STAGE_START,
};
use soroban_sdk::{testutils::Address as _, vec, Bytes, Env};
use tournament_hooks_noop::NoopTournamentHooks;

struct Setup<'a> {
    env: Env,
    tournament: SponsoredTournamentContractClient<'a>,
    tournament_id: u64,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(SponsoredTournamentContract, ());
    let tournament = SponsoredTournamentContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    tournament.initialize(&admin);
    let tournament_id = tournament.create_community_tournament(
        &organizer,
        &Address::generate(&env),
        &0i128,
        &Address::generate(&env),
        &false,
        &Bytes::from_slice(&env, b"telemetry"),
    );
    tournament.approve_tournament(&admin, &tournament_id);

    Setup {
        env,
        tournament,
        tournament_id,
    }
}

fn deploy_hooks<'a>(s: &Setup<'a>) -> ComposableTournamentHooksClient<'a> {
    let hook_id = s.env.register(ComposableTournamentHooks, ());
    let hooks = ComposableTournamentHooksClient::new(&s.env, &hook_id);
    hooks.hook_initialize(&Address::generate(&s.env), &s.tournament.address);
    s.tournament.set_tournament_hook(&s.tournament_id, &hook_id);
    hooks
}

#[test]
fn test_hooks_fire_in_lifecycle_order() {
    let s = setup();
    let hooks = deploy_hooks(&s);
    let id = s.tournament_id;
    let p1 = Address::generate(&s.env);
    let p2 = Address::generate(&s.env);

    s.tournament.register_player(&id, &p1, &0);
    s.tournament.register_player(&id, &p2, &0);
    s.tournament.start_tournament(&id);
    s.tournament.complete_tournament(&id, &p1);

    assert_eq!(
        hooks.hook_log(&id),
        vec![
            &s.env,
            STAGE_REGISTER,
            STAGE_REGISTER,
            STAGE_START,
            STAGE_COMPLETE,
        ]
    );
    assert_eq!(hooks.hook_registered(&id), 2);
    assert_eq!(s.tournament.get_phase(&id), TournamentPhase::Completed);
    assert_eq!(s.tournament.get_winner(&id), Some(p1));
}

#[test]
fn test_reverting_hook_rolls_back_registration() {
    let s = setup();
    let hooks = deploy_hooks(&s);
    hooks.hook_set_max_participants(&1);
    let id = s.tournament_id;
    let p1 = Address::generate(&s.env);
    let p2 = Address::generate(&s.env);

    s.tournament.register_player(&id, &p1, &0);
    assert!(s.tournament.try_register_player(&id, &p2, &0).is_err());

    // Neither the tournament nor the hook kept any state from the failed call.
    assert_eq!(s.tournament.get_participants(&id), vec![&s.env, p1]);
    assert_eq!(hooks.hook_registered(&id), 1);
    assert_eq!(hooks.hook_log(&id), vec![&s.env, STAGE_REGISTER]);
}

#[test]
fn test_lifecycle_without_hook_is_noop() {
    let s = setup();
    let id = s.tournament_id;
    let p1 = Address::generate(&s.env);
    let p2 = Address::generate(&s.env);

    assert_eq!(s.tournament.get_tournament_hook(&id), None);
    s.tournament.register_player(&id, &p1, &0);
    s.tournament.register_player(&id, &p2, &0);
    s.tournament.start_tournament(&id);
    s.tournament.complete_tournament(&id, &p2);

    assert_eq!(s.tournament.get_winner(&id), Some(p2));
}

#[test]
fn test_lifecycle_with_noop_hook_contract() {
    let s = setup();
    let id = s.tournament_id;
    let noop = s.env.register(NoopTournamentHooks, ());
    s.tournament.set_tournament_hook(&id, &noop);
    let p1 = Address::generate(&s.env);
    let p2 = Address::generate(&s.env);

    s.tournament.register_player(&id, &p1, &0);
    s.tournament.register_player(&id, &p2, &0);
    s.tournament.start_tournament(&id);
    s.tournament.complete_tournament(&id, &p1);

    assert_eq!(s.tournament.get_phase(&id), TournamentPhase::Completed);
}

#[test]
#[should_panic(expected = "invalid tournament phase")]
fn test_cannot_change_hook_after_start() {
    let s = setup();
    let id = s.tournament_id;
    s.tournament
        .register_player(&id, &Address::generate(&s.env), &0);
    s.tournament
        .register_player(&id, &Address::generate(&s.env), &0);
    s.tournament.start_tournament(&id);

    let noop = s.env.register(NoopTournamentHooks, ());
    s.tournament.set_tournament_hook(&id, &noop);
}

// ── Whitelist-gated registration (#1541) ────────────────────────────────────

#[test]
fn test_no_whitelist_allows_any_player() {
    let s = setup();
    assert_eq!(s.tournament.get_whitelist(&s.tournament_id), None);
    s.tournament
        .register_player(&s.tournament_id, &Address::generate(&s.env), &0);
    assert_eq!(s.tournament.get_participants(&s.tournament_id).len(), 1);
}

#[contract]
struct TestCollection;

#[contractimpl]
impl TestCollection {
    pub fn balance(env: Env, owner: Address) -> u32 {
        u32::from(env.storage().instance().has(&owner))
    }
}

#[test]
fn nft_gate_checks_each_players_balance_and_emits_passed() {
    let s = setup();
    let id = s.tournament_id;
    let collection = s.env.register(TestCollection, ());
    assert!(s
        .tournament
        .mock_auths(&[])
        .try_set_nft_contract(&id, &Some(collection.clone()))
        .is_err());
    s.tournament
        .set_nft_contract(&id, &Some(collection.clone()));
    assert_eq!(
        s.tournament.get_tournament(&id).nft_contract,
        Some(collection.clone())
    );

    let non_holder = Address::generate(&s.env);
    assert_eq!(
        s.tournament.try_register_player(&id, &non_holder, &0),
        Err(Ok(soroban_sdk::Error::from(NftGateError::NftGateFailed)))
    );
    assert!(s.tournament.get_participants(&id).is_empty());

    for _ in 0..2 {
        let holder = Address::generate(&s.env);
        s.env.as_contract(&collection, || {
            s.env.storage().instance().set(&holder, &true);
        });
        s.tournament.register_player(&id, &holder, &0);
        assert!(last_event_topic_is(&s, "nft_gate_passed"));
        assert!(s.tournament.get_participants(&id).contains(&holder));
    }
    assert!(s.tournament.try_set_nft_contract(&id, &None).is_err());
}

#[test]
fn nft_gate_handles_signed_balances_and_failed_token_calls() {
    let s = setup();
    let id = s.tournament_id;
    let player = Address::generate(&s.env);
    let missing_contract = Address::generate(&s.env);
    s.tournament.set_nft_contract(&id, &Some(missing_contract));
    assert_eq!(
        s.tournament.try_register_player(&id, &player, &0),
        Err(Ok(soroban_sdk::Error::from(NftGateError::NftGateFailed)))
    );
    s.tournament.set_nft_contract(&id, &None);
    assert_eq!(s.tournament.get_tournament(&id).nft_contract, None);

    let admin = Address::generate(&s.env);
    let token = s.env.register_stellar_asset_contract_v2(admin).address();
    soroban_sdk::token::StellarAssetClient::new(&s.env, &token).mint(&player, &1);
    s.tournament.set_nft_contract(&id, &Some(token));
    s.tournament.register_player(&id, &player, &0);
    assert!(last_event_topic_is(&s, "nft_gate_passed"));
}

#[test]
fn legacy_tournament_without_nft_field_allows_registration() {
    let s = setup();
    let id = s.tournament_id;
    s.env.as_contract(&s.tournament.address, || {
        let storage = s.env.storage().persistent();
        let key = DataKey::Tournament(id);
        let mut stored: Map<Symbol, Val> = storage.get(&key).unwrap();
        stored.remove(Symbol::new(&s.env, "nft_contract"));
        storage.set(&key, &stored);
    });

    assert_eq!(s.tournament.get_tournament(&id).nft_contract, None);
    let player = Address::generate(&s.env);
    s.tournament.register_player(&id, &player, &0);
    assert!(last_event_topic_is(&s, "fee_tier_validated"));
    assert_eq!(s.tournament.get_participants(&id), vec![&s.env, player]);
}

#[test]
fn test_whitelisted_player_can_register() {
    let s = setup();
    let invited = Address::generate(&s.env);
    s.tournament.add_to_whitelist(&s.tournament_id, &invited);
    s.tournament.add_to_whitelist(&s.tournament_id, &invited); // idempotent

    s.tournament.register_player(&s.tournament_id, &invited, &0);
    assert_eq!(
        s.tournament.get_whitelist(&s.tournament_id),
        Some(vec![&s.env, invited.clone()])
    );
    assert!(s
        .tournament
        .get_participants(&s.tournament_id)
        .contains(&invited));
}

#[test]
#[should_panic(expected = "not_whitelisted")]
fn test_non_whitelisted_player_is_rejected() {
    let s = setup();
    s.tournament
        .add_to_whitelist(&s.tournament_id, &Address::generate(&s.env));
    s.tournament
        .register_player(&s.tournament_id, &Address::generate(&s.env), &0);
}

#[test]
#[should_panic(expected = "not_whitelisted")]
fn test_removed_player_is_rejected_and_list_stays_invite_only() {
    let s = setup();
    let player = Address::generate(&s.env);
    s.tournament.add_to_whitelist(&s.tournament_id, &player);
    s.tournament
        .remove_from_whitelist(&s.tournament_id, &player);

    assert_eq!(
        s.tournament.get_whitelist(&s.tournament_id),
        Some(Vec::new(&s.env))
    );
    s.tournament.register_player(&s.tournament_id, &player, &0);
}

#[test]
fn test_whitelist_changes_emit_events() {
    let s = setup();
    let player = Address::generate(&s.env);

    s.tournament.add_to_whitelist(&s.tournament_id, &player);
    assert!(last_event_topic_is(&s, "whitelist_added"));

    s.tournament
        .remove_from_whitelist(&s.tournament_id, &player);
    assert!(last_event_topic_is(&s, "whitelist_removed"));
}

#[test]
#[should_panic(expected = "whitelist frozen")]
fn test_whitelist_frozen_after_start() {
    let s = setup();
    let (p1, p2) = (Address::generate(&s.env), Address::generate(&s.env));
    s.tournament.add_to_whitelist(&s.tournament_id, &p1);
    s.tournament.add_to_whitelist(&s.tournament_id, &p2);
    s.tournament.register_player(&s.tournament_id, &p1, &0);
    s.tournament.register_player(&s.tournament_id, &p2, &0);
    s.tournament.start_tournament(&s.tournament_id);

    s.tournament
        .add_to_whitelist(&s.tournament_id, &Address::generate(&s.env));
}

// ── Tiered entry fee validation (#1540) ─────────────────────────────────────

#[test]
fn test_default_fee_tier_is_free() {
    let s = setup();
    assert_eq!(s.tournament.get_fee_tier(&s.tournament_id), EntryFeeTier::Free);
    s.tournament
        .register_player(&s.tournament_id, &Address::generate(&s.env), &0);
    assert_eq!(s.tournament.get_participants(&s.tournament_id).len(), 1);
}

#[test]
fn test_all_fee_tiers_are_enforced() {
    assert_eq!(EntryFeeTier::Free.amount(), 0);
    for tier in [
        EntryFeeTier::Bronze,
        EntryFeeTier::Silver,
        EntryFeeTier::Gold,
    ] {
        let s = setup();
        let id = s.tournament_id;
        s.tournament.set_fee_tier(&id, &tier);
        assert_eq!(s.tournament.get_fee_tier(&id), tier);
        let player = Address::generate(&s.env);
        s.tournament.register_player(&id, &player, &tier.amount());
        assert!(s.tournament.get_participants(&id).contains(&player));
    }
}

#[test]
#[should_panic(expected = "fee_mismatch")]
fn test_wrong_fee_is_rejected() {
    let s = setup();
    let id = s.tournament_id;
    s.tournament.set_fee_tier(&id, &EntryFeeTier::Silver);
    s.tournament.register_player(
        &id,
        &Address::generate(&s.env),
        &EntryFeeTier::Bronze.amount(),
    );
}

#[test]
fn test_fee_tier_validated_event_emitted() {
    let s = setup();
    let id = s.tournament_id;
    s.tournament.set_fee_tier(&id, &EntryFeeTier::Gold);
    s.tournament
        .register_player(&id, &Address::generate(&s.env), &EntryFeeTier::Gold.amount());
    assert!(last_event_topic_is(&s, "fee_tier_validated"));
}

#[test]
#[should_panic(expected = "tier locked")]
fn test_cannot_change_tier_after_registration() {
    let s = setup();
    let id = s.tournament_id;
    s.tournament
        .register_player(&id, &Address::generate(&s.env), &0);
    s.tournament.set_fee_tier(&id, &EntryFeeTier::Bronze);
}

fn last_event_topic_is(s: &Setup, name: &str) -> bool {
    use soroban_sdk::{testutils::Events as _, TryFromVal, Val};
    let events = s.env.events().all();
    let (_, topics, _) = events.last().unwrap();
    let first: Val = topics.get(0).unwrap();
    let topic = Symbol::try_from_val(&s.env, &first);
    topic.map(|symbol| symbol == Symbol::new(&s.env, name)).unwrap_or(false)
}
