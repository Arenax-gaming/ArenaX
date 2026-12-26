#![cfg(test)]

extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    Address, Env, String,
};

// ============================================================================
// TEST HELPERS
// ============================================================================

// Kept for future test suites that build on these scenarios.
#[allow(dead_code)]
fn setup_env() -> Env {
    Env::default()
}

fn create_test_env() -> (Env, Address, Address, Address) {
    let env = Env::default();
    let admin = Address::generate(&env);
    let user1 = Address::generate(&env);
    let user2 = Address::generate(&env);
    (env, admin, user1, user2)
}

fn initialize_contract(env: &Env, admin: &Address) -> Address {
    let contract_id = env.register(AxToken, ());
    let client = AxTokenClient::new(env, &contract_id);
    client.initialize(admin);
    contract_id
}

#[allow(dead_code)]
fn create_token(env: &Env) -> (Address, Address) {
    let admin = Address::generate(env);
    let contract_id = initialize_contract(env, &admin);
    (contract_id, admin)
}

#[allow(dead_code)]
fn mint_tokens(env: &Env, contract: &Address, to: &Address, amount: i128) {
    let client = AxTokenClient::new(env, contract);
    env.mock_all_auths();
    client.mint(&client.get_admin(), to, &amount);
}

#[allow(dead_code)]
fn get_balance(env: &Env, contract: &Address, of: &Address) -> i128 {
    let client = AxTokenClient::new(env, contract);
    client.balance(of)
}

#[allow(dead_code)]
fn get_total_supply(env: &Env, contract: &Address) -> i128 {
    let client = AxTokenClient::new(env, contract);
    client.total_supply()
}

#[allow(dead_code)]
fn assert_supply_equals_balances(env: &Env, contract: &Address, holders: &[Address]) {
    let client = AxTokenClient::new(env, contract);
    let total_supply = client.total_supply();
    let mut sum_balances = 0i128;
    for holder in holders {
        sum_balances += client.balance(holder);
    }
    assert_eq!(
        total_supply, sum_balances,
        "Total supply {} does not equal sum of balances {}",
        total_supply, sum_balances
    );
}

#[test]
fn test_initialization() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    assert_eq!(client.get_admin(), admin);
    assert_eq!(client.total_supply(), 0);
    assert_eq!(client.balance(&user1), 0);
    assert_eq!(client.balance(&user2), 0);
}

#[test]
#[should_panic(expected = "already initialized")]
fn test_double_initialization() {
    let (env, admin, _, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    client.initialize(&admin);
}

#[test]
fn test_mint() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    client.mint(&admin, &user1, &1000i128);
    assert_eq!(client.balance(&user1), 1000);
    assert_eq!(client.total_supply(), 1000);

    client.mint(&admin, &user2, &500i128);
    assert_eq!(client.balance(&user2), 500);
    assert_eq!(client.total_supply(), 1500);
}

#[test]
#[should_panic(expected = "amount must be positive")]
fn test_mint_zero_amount() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &0i128);
}

#[test]
#[should_panic(expected = "amount must be positive")]
fn test_mint_negative_amount() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &-100i128);
}

#[test]
#[should_panic]
fn test_mint_unauthorized() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    client.mint(&admin, &user1, &1000i128);
}

#[test]
fn test_burn() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    client.mint(&admin, &user1, &1000i128);
    assert_eq!(client.balance(&user1), 1000);
    assert_eq!(client.total_supply(), 1000);

    client.burn(&user1, &300i128);
    assert_eq!(client.balance(&user1), 700);
    assert_eq!(client.total_supply(), 700);
}

#[test]
#[should_panic(expected = "insufficient balance")]
fn test_burn_insufficient_balance() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    client.mint(&admin, &user1, &1000i128);
    client.burn(&user1, &1500i128);
}

#[test]
#[should_panic(expected = "amount must be positive")]
fn test_burn_zero_amount() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    client.mint(&admin, &user1, &1000i128);
    client.burn(&user1, &0i128);
}

#[test]
#[should_panic]
fn test_burn_unauthorized() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = env.register(AxToken, ());
    let client = AxTokenClient::new(&env, &contract_id);
    client.initialize(&admin);

    client.burn(&user1, &100i128);
}

#[test]
fn test_transfer() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    client.mint(&admin, &user1, &1000i128);
    client.mint(&admin, &user2, &500i128);

    client.transfer(&user1, &user2, &300i128);
    assert_eq!(client.balance(&user1), 700);
    assert_eq!(client.balance(&user2), 800);
    assert_eq!(client.total_supply(), 1500);
}

#[test]
#[should_panic(expected = "insufficient balance")]
fn test_transfer_insufficient_balance() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    client.mint(&admin, &user1, &1000i128);
    client.transfer(&user1, &user2, &1500i128);
}

#[test]
#[should_panic(expected = "amount must be positive")]
fn test_transfer_zero_amount() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    client.mint(&admin, &user1, &1000i128);
    client.transfer(&user1, &user2, &0i128);
}

#[test]
#[should_panic(expected = "cannot transfer to self")]
fn test_transfer_to_self() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    client.mint(&admin, &user1, &1000i128);
    client.transfer(&user1, &user1, &100i128);
}

#[test]
#[should_panic]
fn test_transfer_unauthorized() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1000i128);

    // Call without mock_all_auths and without signing should panic
    let env_unauth = Env::default();
    let client_unauth = AxTokenClient::new(&env_unauth, &contract_id);
    client_unauth.transfer(&user1, &user2, &100i128);
}

#[test]
fn test_set_admin() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    assert_eq!(client.get_admin(), admin);
    client.set_admin(&user1);
    assert_eq!(client.get_admin(), user1);
}

#[test]
#[should_panic]
fn test_set_admin_unauthorized() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    // Call without admin authorization should panic
    client.set_admin(&user1);
}

#[test]
fn test_full_lifecycle() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    client.mint(&admin, &user1, &1000i128);
    client.mint(&admin, &user2, &1000i128);
    assert_eq!(client.total_supply(), 2000);

    client.transfer(&user1, &user2, &300i128);
    assert_eq!(client.balance(&user1), 700);
    assert_eq!(client.balance(&user2), 1300);

    // Flash-loan guard: a second protected operation by the same address must
    // land in a later ledger sequence (this models a separate transaction).
    env.ledger()
        .set_sequence_number(env.ledger().sequence() + 1);

    client.burn(&user1, &200i128);
    client.burn(&user2, &400i128);
    assert_eq!(client.balance(&user1), 500);
    assert_eq!(client.balance(&user2), 900);
    assert_eq!(client.total_supply(), 1400);
}

#[test]
fn test_large_amounts() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    let large_amount = (i128::MAX / 4) / 2 * 2;
    client.mint(&admin, &user1, &large_amount);
    client.mint(&admin, &user2, &large_amount);

    assert_eq!(client.total_supply(), large_amount * 2);
    assert_eq!(client.balance(&user1), large_amount);
    assert_eq!(client.balance(&user2), large_amount);

    client.transfer(&user1, &user2, &(large_amount / 2));
    assert_eq!(client.balance(&user1), large_amount / 2);
    assert_eq!(client.balance(&user2), large_amount * 3 / 2);
}

#[test]
fn test_multiple_users() {
    let (env, admin, user1, user2) = create_test_env();
    let user3 = Address::generate(&env);
    let user4 = Address::generate(&env);
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    let users = [user1.clone(), user2.clone(), user3.clone(), user4.clone()];
    let amounts = [1000i128, 2000i128, 3000i128, 4000i128];

    for (i, user) in users.iter().enumerate() {
        client.mint(&admin, user, &amounts[i]);
    }

    assert_eq!(client.total_supply(), 10000);

    client.transfer(&user1, &user2, &500i128);
    client.transfer(&user3, &user4, &1000i128);

    assert_eq!(client.balance(&user1), 500);
    assert_eq!(client.balance(&user2), 2500);
    assert_eq!(client.balance(&user3), 2000);
    assert_eq!(client.balance(&user4), 5000);
    assert_eq!(client.total_supply(), 10000);
}

#[test]
fn test_vesting_flow() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    // Create vesting schedule: start at 100, cliff 50, duration 100, total amount 1000
    env.ledger().set_timestamp(100);
    client.create_vesting_schedule(&user1, &1000i128, &100u64, &50u64, &100u64);

    // Verify schedule
    let schedule = client.get_vesting_schedule(&user1).unwrap();
    assert_eq!(schedule.total_amount, 1000);

    // Claim after cliff (at 160, elapsed since start = 60)
    // Vested: 1000 * 60 / 100 = 600
    env.ledger().set_timestamp(160);
    let claimed = client.claim_vested_tokens(&user1);
    assert_eq!(claimed, 600);
    assert_eq!(client.balance(&user1), 600);

    // Claim remaining after duration (at 210, elapsed = 110 >= 100)
    // Vested: 1000. Claimed already: 600. Remaining: 400.
    env.ledger().set_timestamp(210);
    let claimed2 = client.claim_vested_tokens(&user1);
    assert_eq!(claimed2, 400);
    assert_eq!(client.balance(&user1), 1000);
}

#[test]
#[should_panic(expected = "cliff period not met")]
fn test_vesting_claim_before_cliff() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    env.ledger().set_timestamp(100);
    client.create_vesting_schedule(&user1, &1000i128, &100u64, &50u64, &100u64);

    env.ledger().set_timestamp(140);
    client.claim_vested_tokens(&user1);
}

#[test]
fn test_vesting_batch_flow() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    env.ledger().set_timestamp(100);
    let beneficiaries = soroban_sdk::vec![&env, user1.clone(), user2.clone()];
    let amounts = soroban_sdk::vec![&env, 1000i128, 2000i128];
    client.create_vesting_schedules_batch(&beneficiaries, &amounts, &100u64, &50u64, &100u64);

    let schedule1 = client.get_vesting_schedule(&user1).unwrap();
    let schedule2 = client.get_vesting_schedule(&user2).unwrap();
    assert_eq!(schedule1.total_amount, 1000);
    assert_eq!(schedule2.total_amount, 2000);

    env.ledger().set_timestamp(200);
    assert_eq!(client.claim_vested_tokens(&user1), 1000);
    assert_eq!(client.claim_vested_tokens(&user2), 2000);
}

#[test]
#[should_panic(expected = "beneficiaries and amounts length mismatch")]
fn test_vesting_batch_length_mismatch() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    let beneficiaries = soroban_sdk::vec![&env, user1.clone()];
    let amounts = soroban_sdk::vec![&env, 1000i128, 2000i128];
    client.create_vesting_schedules_batch(&beneficiaries, &amounts, &100u64, &50u64, &100u64);
}

#[test]
fn test_vesting_clawback_before_cliff() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    env.ledger().set_timestamp(100);
    client.create_vesting_schedule(&user1, &1000i128, &100u64, &50u64, &100u64);

    // Revoke before cliff: nothing vested yet, entire amount forfeited.
    env.ledger().set_timestamp(120);
    let forfeited = client.revoke_vesting_schedule(&user1);
    assert_eq!(forfeited, 1000);

    let schedule = client.get_vesting_schedule(&user1).unwrap();
    assert_eq!(schedule.total_amount, 0);
    assert!(schedule.revoked);
}

#[test]
fn test_vesting_clawback_after_partial_vest() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    env.ledger().set_timestamp(100);
    client.create_vesting_schedule(&user1, &1000i128, &100u64, &50u64, &100u64);

    // Revoke after 60/100 elapsed: 600 vested, 400 forfeited.
    env.ledger().set_timestamp(160);
    let forfeited = client.revoke_vesting_schedule(&user1);
    assert_eq!(forfeited, 400);

    // Beneficiary can still claim the already-vested portion.
    let claimed = client.claim_vested_tokens(&user1);
    assert_eq!(claimed, 600);
    assert_eq!(client.balance(&user1), 600);

    // No further tokens ever become claimable.
    env.ledger().set_timestamp(500);
    let schedule = client.get_vesting_schedule(&user1).unwrap();
    assert_eq!(schedule.total_amount, 600);
}

#[test]
#[should_panic(expected = "vesting schedule already revoked")]
fn test_vesting_clawback_twice() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    env.ledger().set_timestamp(100);
    client.create_vesting_schedule(&user1, &1000i128, &100u64, &50u64, &100u64);

    env.ledger().set_timestamp(160);
    client.revoke_vesting_schedule(&user1);
    client.revoke_vesting_schedule(&user1);
}

#[test]
fn test_locking_flow() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1000i128);

    // Lock 400 tokens until timestamp 500
    env.ledger().set_timestamp(100);
    client.lock_tokens(&user1, &400i128, &500u64);

    assert_eq!(client.balance(&user1), 600);
    assert_eq!(client.get_locked_balance(&user1), 400);
    assert_eq!(client.get_total_locked_supply(), 400);

    // Unlocking after unlock time (at 501)
    env.ledger().set_timestamp(501);
    let unlocked = client.unlock_tokens(&user1);
    assert_eq!(unlocked, 400);
    assert_eq!(client.balance(&user1), 1000);
    assert_eq!(client.get_locked_balance(&user1), 0);
}

#[test]
#[should_panic(expected = "no tokens ready to unlock")]
fn test_unlock_before_unlock_time() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1000i128);

    env.ledger().set_timestamp(100);
    client.lock_tokens(&user1, &400i128, &500u64);

    env.ledger().set_timestamp(400);
    client.unlock_tokens(&user1);
}

#[test]
fn test_governance_flow() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1500i128);
    client.mint(&admin, &user2, &500i128);

    // Create a proposal
    env.ledger().set_timestamp(100);
    let proposal_desc = String::from_str(&env, "Improve game matching");
    let proposal_id = client.create_proposal(&user1, &proposal_desc, &3600u64);

    // Vote on proposal
    // user1 votes FOR: voting power = 1500
    client.vote_on_proposal(&user1, &proposal_id, &true);

    // user2 votes AGAINST: voting power = 500
    client.vote_on_proposal(&user2, &proposal_id, &false);

    let proposal = client.get_proposal(&proposal_id).unwrap();
    assert_eq!(proposal.votes_for, 1500);
    assert_eq!(proposal.votes_against, 500);
}

#[test]
fn test_emergency_pause_and_governance_unpause() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1000i128);

    assert!(!client.is_paused());

    // Pause contract
    let reason = soroban_sdk::Symbol::new(&env, "EXPLOIT");
    client.pause(&admin, &reason);

    assert!(client.is_paused());

    let pause_info = client.get_pause_info().unwrap();
    assert!(pause_info.paused);
    assert_eq!(pause_info.timeout, 86400);

    // Create governance proposal to unpause
    let proposal_desc = String::from_str(&env, "Unpause Contract");
    let proposal_id = client.create_proposal(&user1, &proposal_desc, &3600u64);
    client.vote_on_proposal(&user1, &proposal_id, &true);

    // Advance time past proposal voting duration
    env.ledger().set_timestamp(3601);

    // Execute unpause via governance
    client.unpause_via_governance(&proposal_id);
    assert!(!client.is_paused());

    // Flash-loan guard: user1 already voted this sequence, so the protected
    // transfer must happen in a later ledger (this models a separate
    // transaction) — same convention as the snapshot-voting tests below.
    env.ledger()
        .set_sequence_number(env.ledger().sequence() + 1);

    // Now transfer should succeed
    client.transfer(&user1, &user2, &200i128);
    assert_eq!(client.balance(&user2), 200);
}

#[test]
#[should_panic(expected = "contract is paused")]
fn test_transfer_fails_when_paused() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1000i128);

    let reason = soroban_sdk::Symbol::new(&env, "EMERGENCY");
    client.pause(&admin, &reason);

    client.transfer(&user1, &user2, &100i128);
}

#[test]
fn test_pause_timeout_expiration() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1000i128);

    env.ledger().set_timestamp(100);
    let reason = soroban_sdk::Symbol::new(&env, "BUG");
    client.pause(&admin, &reason);

    assert!(client.is_paused());

    // Advance timestamp beyond 24 hours (86400 seconds + 100)
    env.ledger().set_timestamp(100 + 86400 + 1);

    // Pause should have timed out!
    assert!(!client.is_paused());

    client.transfer(&user1, &user2, &100i128);
    assert_eq!(client.balance(&user2), 100);
}

#[test]
fn test_supply_cap_enforcement_and_burn() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    // Set hard supply cap to 2000
    client.set_supply_cap(&2000i128);
    assert_eq!(client.get_supply_cap(), 2000);

    client.mint(&admin, &user1, &1500i128);
    assert_eq!(client.total_supply(), 1500);

    // Sequence 0 is treated as a flash-loan collision by FlashLoanGuard.
    // Advance before the first burn, same as the snapshot-voting tests.
    env.ledger().set_sequence_number(1);

    // Burn 500 tokens. The cap stays 2000 — cap and supply are independent.
    client.burn(&user1, &500i128);
    assert_eq!(client.total_supply(), 1000);
    assert_eq!(client.get_supply_cap(), 2000);
}

#[test]
fn test_admin_can_lower_supply_cap() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.set_supply_cap(&2000i128);
    client.mint(&admin, &user1, &500i128);

    client.set_supply_cap(&1000i128);
    assert_eq!(client.get_supply_cap(), 1000);
}

#[test]
#[should_panic(expected = "supply cap cannot be increased by admin")]
fn test_admin_cannot_raise_supply_cap() {
    let (env, admin, _, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.set_supply_cap(&1000i128);
    client.set_supply_cap(&2000i128);
}

#[test]
#[should_panic(expected = "supply cap exceeded")]
fn test_mint_exceeds_supply_cap() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.set_supply_cap(&1000i128);
    client.mint(&admin, &user1, &1001i128);
}

#[test]
fn test_adjust_cap_via_governance() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    env.ledger().set_sequence_number(1);
    client.set_supply_cap(&1000i128);
    client.mint(&admin, &user1, &1000i128);

    // Create proposal to increase cap to 5000
    let proposal_desc = String::from_str(&env, "Increase Cap to 5000");
    let proposal_id = client.create_proposal(&user1, &proposal_desc, &3600u64);
    env.ledger().set_sequence_number(2);
    client.vote_on_proposal(&user1, &proposal_id, &true);

    env.ledger().set_timestamp(3601);
    client.adjust_cap_via_governance(&proposal_id, &5000i128);

    assert_eq!(client.get_supply_cap(), 5000);
    client.mint(&admin, &user1, &2000i128);
    assert_eq!(client.total_supply(), 3000);
}

// ============================================================================
// BATCH MINT (#915)
// ============================================================================

#[test]
fn test_batch_mint() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    let user3 = Address::generate(&env);

    env.mock_all_auths();

    let recipients = soroban_sdk::vec![&env, user1.clone(), user2.clone(), user3.clone()];
    let amounts = soroban_sdk::vec![&env, 1000i128, 2000i128, 500i128];
    client.batch_mint(&admin, &recipients, &amounts);

    assert_eq!(client.balance(&user1), 1000);
    assert_eq!(client.balance(&user2), 2000);
    assert_eq!(client.balance(&user3), 500);
    assert_eq!(client.total_supply(), 3500);
    assert_supply_equals_balances(&env, &contract_id, &[user1, user2, user3]);
}

#[test]
#[should_panic(expected = "recipients and amounts length mismatch")]
fn test_batch_mint_length_mismatch() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    let recipients = soroban_sdk::vec![&env, user1.clone()];
    let amounts = soroban_sdk::vec![&env, 1000i128, 2000i128];
    client.batch_mint(&admin, &recipients, &amounts);
}

#[test]
#[should_panic(expected = "batch must not be empty")]
fn test_batch_mint_empty() {
    let (env, admin, _, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    let recipients: Vec<Address> = soroban_sdk::vec![&env];
    let amounts: Vec<i128> = soroban_sdk::vec![&env];
    client.batch_mint(&admin, &recipients, &amounts);
}

#[test]
#[should_panic(expected = "amount must be positive")]
fn test_batch_mint_rejects_non_positive_amount() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    let recipients = soroban_sdk::vec![&env, user1.clone(), user2.clone()];
    let amounts = soroban_sdk::vec![&env, 1000i128, 0i128];
    client.batch_mint(&admin, &recipients, &amounts);
}

#[test]
#[should_panic]
fn test_batch_mint_unauthorized() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    // No mock_all_auths(): admin never authorized this call.
    let recipients = soroban_sdk::vec![&env, user1.clone(), user2.clone()];
    let amounts = soroban_sdk::vec![&env, 1000i128, 2000i128];
    client.batch_mint(&admin, &recipients, &amounts);
}

#[test]
fn test_batch_mint_merges_duplicate_recipients() {
    // The same address appearing more than once in the batch should have
    // its amounts summed into a single balance update, and still receive
    // one mint event per input entry.
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();

    let recipients = soroban_sdk::vec![&env, user1.clone(), user1.clone(), user2.clone()];
    let amounts = soroban_sdk::vec![&env, 300i128, 700i128, 500i128];
    client.batch_mint(&admin, &recipients, &amounts);

    assert_eq!(client.balance(&user1), 1000);
    assert_eq!(client.balance(&user2), 500);
    assert_eq!(client.total_supply(), 1500);
}

#[test]
#[should_panic(expected = "supply cap exceeded")]
fn test_batch_mint_atomic_on_cap_exceeded() {
    // The batch must be all-or-nothing: if the combined total breaches the
    // supply cap, NO recipient should end up minted, including the ones
    // earlier in the list that would have fit under the cap on their own.
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.set_supply_cap(&1000i128);

    let recipients = soroban_sdk::vec![&env, user1.clone(), user2.clone()];
    let amounts = soroban_sdk::vec![&env, 900i128, 200i128]; // totals 1100 > cap
    client.batch_mint(&admin, &recipients, &amounts);
}

#[test]
fn test_batch_mint_atomic_rollback_leaves_no_partial_state() {
    // Confirms the rollback from the panic above really is total: after a
    // failed batch, neither recipient has any balance and total supply is
    // unchanged.
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.set_supply_cap(&1000i128);

    let recipients = soroban_sdk::vec![&env, user1.clone(), user2.clone()];
    let amounts = soroban_sdk::vec![&env, 900i128, 200i128];
    let result = client.try_batch_mint(&admin, &recipients, &amounts);

    assert!(result.is_err());
    assert_eq!(client.balance(&user1), 0);
    assert_eq!(client.balance(&user2), 0);
    assert_eq!(client.total_supply(), 0);
}

// ============================================================================
// PROPOSAL EXPIRY AND CLEANUP (#1054)
// ============================================================================

#[test]
fn test_expired_proposal_can_be_cleaned_up() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_000);
    client.mint(&admin, &user1, &1000i128);

    let proposal_desc = String::from_str(&env, "Expiring proposal");
    let proposal_id = client.create_proposal(&user1, &proposal_desc, &3600u64);

    // Vote AGAINST the proposal so it is rejected
    env.ledger().set_sequence_number(101);
    client.vote_on_proposal(&user1, &proposal_id, &false);

    // Advance time past the voting period
    env.ledger().set_timestamp(1_000 + 3601);

    // Expire/cleanup proposal
    client.expire_proposal(&proposal_id);
    assert!(client.get_proposal(&proposal_id).is_none());
}

#[test]
#[should_panic(expected = "proposal not found")]
fn test_expired_proposal_cannot_be_voted_on() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_000);
    client.mint(&admin, &user1, &1000i128);

    let proposal_desc = String::from_str(&env, "Expiring proposal");
    let proposal_id = client.create_proposal(&user1, &proposal_desc, &3600u64);

    // Advance past end_time without votes (votes_for = 0, votes_against = 0 => rejected)
    env.ledger().set_timestamp(1_000 + 3601);

    client.expire_proposal(&proposal_id);

    // Attempting to vote should panic with proposal not found
    client.vote_on_proposal(&user1, &proposal_id, &true);
}

#[test]
fn test_passed_proposal_expires_after_grace_period() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_000);
    client.mint(&admin, &user1, &1000i128);

    // Set grace period to 1 hour (3600s)
    client.set_proposal_grace_period(&3600u64);
    assert_eq!(client.get_proposal_grace_period(), 3600);

    let proposal_desc = String::from_str(&env, "Passed proposal");
    let proposal_id = client.create_proposal(&user1, &proposal_desc, &3600u64);

    env.ledger().set_sequence_number(101);
    client.vote_on_proposal(&user1, &proposal_id, &true);

    // Advance past end_time + grace_period (end_time = 4600, grace_period = 3600 => after 8200)
    env.ledger().set_timestamp(8201);

    client.expire_proposal(&proposal_id);
    assert!(client.get_proposal(&proposal_id).is_none());
}

#[test]
#[should_panic(expected = "proposal within grace period")]
fn test_passed_proposal_survives_grace_period() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_000);
    client.mint(&admin, &user1, &1000i128);

    client.set_proposal_grace_period(&3600u64);

    let proposal_desc = String::from_str(&env, "Passed proposal");
    let proposal_id = client.create_proposal(&user1, &proposal_desc, &3600u64);

    env.ledger().set_sequence_number(101);
    client.vote_on_proposal(&user1, &proposal_id, &true);

    // Advance past end_time (4600) but within grace period (e.g. 5000 < 4600 + 3600)
    env.ledger().set_timestamp(5000);

    client.expire_proposal(&proposal_id);
}

#[test]
fn test_execute_proposal_hook() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_000);
    client.mint(&admin, &user1, &1000i128);

    let proposal_desc = String::from_str(&env, "Exec proposal");
    let proposal_id = client.create_proposal(&user1, &proposal_desc, &3600u64);

    env.ledger().set_sequence_number(101);
    client.vote_on_proposal(&user1, &proposal_id, &true);

    env.ledger().set_timestamp(4601);

    let target = Address::generate(&env);
    client.approve_execution_target(&target);
    assert!(client.is_execution_target_approved(&target));

    let calldata = soroban_sdk::Bytes::new(&env);
    client.execute_proposal(&proposal_id, &calldata);

    let proposal = client.get_proposal(&proposal_id).unwrap();
    assert!(proposal.executed);

    // Executed proposal can be expired/cleaned up
    client.expire_proposal(&proposal_id);
    assert!(client.get_proposal(&proposal_id).is_none());
}

#[test]
fn test_quorum_governance_and_execution() {
    use soroban_sdk::xdr::{ContractEventBody, ScSymbol, ScVal, ScVec};

    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    let description = String::from_str(&env, "Quorum test");
    let calldata = Bytes::new(&env);

    env.mock_all_auths();
    client.mint(&admin, &admin, &2500);
    client.mint(&admin, &user1, &1500);
    client.mint(&admin, &user2, &1000);
    assert_eq!(client.get_quorum_threshold(), 0);
    assert_eq!(
        client.try_propose_quorum_threshold(&101, &10),
        Err(Ok(TokenError::InvalidQuorumThreshold))
    );
    env.set_auths(&[]);
    assert!(client.try_propose_quorum_threshold(&50, &10).is_err());
    env.mock_all_auths();

    let enable = client.propose_quorum_threshold(&50, &10);
    assert!(client.try_set_quorum_via_governance(&enable).is_err());
    client.vote_on_proposal(&admin, &enable, &true);
    env.ledger().set_sequence_number(1);
    env.ledger().set_timestamp(11);
    assert!(client.try_execute_proposal(&enable, &calldata).is_err());
    assert_eq!(client.set_quorum_via_governance(&enable), 50);
    assert!(client.try_set_quorum_via_governance(&enable).is_err());

    // Quadratic weights decide the majority while each side contributes its AX to turnout.
    client.set_quadratic_voting(&true);
    let low = client.create_proposal(&user1, &description, &10);
    let disable = client.propose_quorum_threshold(&0, &10);
    let fee_split = client.propose_fee_split(&user1, &500, &10);
    let balance_cap = client.propose_max_balance_cap(&user1, &5000, &10);
    for (seq, id) in [(2, low), (3, disable), (4, fee_split), (5, balance_cap)] {
        env.ledger().set_sequence_number(seq);
        client.vote_on_proposal(&user1, &id, &true);
    }
    env.ledger().set_timestamp(22);
    assert_eq!(client.get_proposal_quorum(&low), (30, 50));
    assert_eq!(
        client.try_execute_proposal(&low, &calldata),
        Err(Ok(TokenError::QuorumNotReached))
    );
    assert!(env.host().get_events().unwrap().0.iter().any(|event| {
        let ContractEventBody::V0(body) = &event.event.body;
        event.failed_call
            && body.topics.first()
                == Some(&ScVal::Symbol(ScSymbol(
                    "quorum_not_reached".try_into().unwrap(),
                )))
            && body.data
                == ScVal::Vec(Some(ScVec(
                    std::vec![ScVal::U32(30), ScVal::U32(50)]
                        .try_into()
                        .unwrap(),
                )))
    }));
    assert_eq!(
        client.try_unpause_via_governance(&low),
        Err(Ok(TokenError::QuorumNotReached))
    );
    assert_eq!(
        client.try_adjust_cap_via_governance(&low, &6000),
        Err(Ok(TokenError::QuorumNotReached))
    );
    assert_eq!(
        client.try_set_fee_split_via_governance(&fee_split),
        Err(Ok(TokenError::QuorumNotReached))
    );
    assert_eq!(
        client.try_set_balance_cap_via_governance(&balance_cap),
        Err(Ok(TokenError::QuorumNotReached))
    );
    assert_eq!(
        client.try_set_quorum_via_governance(&disable),
        Err(Ok(TokenError::QuorumNotReached))
    );
    assert!(client.try_set_quorum_via_governance(&low).is_err());
    assert_eq!(client.get_quorum_threshold(), 50);
    assert!(!client.get_proposal(&low).unwrap().executed);

    let exact = client.create_proposal(&user1, &description, &10);
    let above = client.create_proposal(&admin, &description, &10);
    let disable = client.propose_quorum_threshold(&0, &10);
    env.ledger().set_sequence_number(6);
    client.vote_on_proposal(&user1, &exact, &true);
    client.vote_on_proposal(&user2, &exact, &false);
    env.ledger().set_sequence_number(7);
    client.vote_on_proposal(&admin, &above, &true);
    client.vote_on_proposal(&user2, &above, &false);
    env.ledger().set_sequence_number(8);
    client.vote_on_proposal(&admin, &disable, &true);
    client.mint(&admin, &admin, &10_000);
    env.ledger().set_timestamp(33);
    assert_eq!(client.get_proposal_quorum(&exact), (50, 50));
    assert_eq!(client.get_proposal_quorum(&above), (70, 50));
    client.execute_proposal(&exact, &calldata);
    client.execute_proposal(&above, &calldata);
    assert_eq!(client.set_quorum_via_governance(&disable), 0);
    client.execute_proposal(&low, &calldata);
    assert!(client.get_proposal(&low).unwrap().executed);
}

#[test]
fn test_quorum_percentage_handles_large_supply_and_legacy_proposals() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    env.mock_all_auths();
    let half = i128::MAX / 2;
    client.mint(&admin, &admin, &half);
    client.mint(&admin, &user1, &(half + 1));
    let id = client.create_proposal(&user1, &String::from_str(&env, "Legacy"), &10);
    client.vote_on_proposal(&user1, &id, &true);
    assert_eq!(client.get_proposal_quorum(&id), (50, 0));

    env.as_contract(&contract_id, || {
        env.storage()
            .instance()
            .remove(&DataKey::QuorumParticipation(id));
    });
    assert_eq!(client.get_proposal_quorum(&id), (50, 0));
}

// ============================================================================
// DATAKEY STORAGE ROUND-TRIP
// ============================================================================

#[test]
fn test_datakey_variants_storage_round_trip() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = env.register(AxToken, ());

    env.as_contract(&contract_id, || {
        let store = env.storage().instance();

        store.set(&DataKey::SupplyCap, &1_000_000i128);
        assert_eq!(store.get::<_, i128>(&DataKey::SupplyCap), Some(1_000_000));

        store.set(&DataKey::Paused, &true);
        assert_eq!(store.get::<_, bool>(&DataKey::Paused), Some(true));

        store.set(&DataKey::PauseTimeout, &3_600u64);
        assert_eq!(store.get::<_, u64>(&DataKey::PauseTimeout), Some(3_600));

        let info = PauseInfo {
            paused: true,
            paused_at: 42,
            paused_by: admin.clone(),
            timeout: 3_600,
            reason: Symbol::new(&env, "audit"),
        };
        store.set(&DataKey::PauseInfo, &info);
        let got: PauseInfo = store.get(&DataKey::PauseInfo).unwrap();
        assert_eq!(got.paused_at, 42);
        assert_eq!(got.paused_by, admin);

        store.set(&DataKey::Delegate(user1.clone()), &user2);
        assert_eq!(
            store.get::<_, Address>(&DataKey::Delegate(user1.clone())),
            Some(user2.clone())
        );

        let mut delegators = Vec::new(&env);
        delegators.push_back(user1.clone());
        store.set(&DataKey::Delegators(user2.clone()), &delegators);
        assert_eq!(
            store.get::<_, Vec<Address>>(&DataKey::Delegators(user2.clone())),
            Some(delegators)
        );

        let mut history = Vec::new(&env);
        history.push_back(DelegationRecord {
            delegatee: user2.clone(),
            timestamp: 7,
            revoked: false,
        });
        store.set(&DataKey::DelegationHistory(user1.clone()), &history);
        let got: Vec<DelegationRecord> = store
            .get(&DataKey::DelegationHistory(user1.clone()))
            .unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got.get(0).unwrap().delegatee, user2);
    });
}

// ============================================================================
// CONFIGURABLE FEE SPLIT (#1415)
// ============================================================================

/// Pass a governance proposal setting `fee_split_bps` to `bps`.
fn govern_fee_split(env: &Env, client: &AxTokenClient, voter: &Address, bps: u32) {
    let proposal_id = client.propose_fee_split(voter, &bps, &3600u64);
    env.ledger()
        .set_sequence_number(env.ledger().sequence() + 1);
    client.vote_on_proposal(voter, &proposal_id, &true);
    env.ledger().set_timestamp(env.ledger().timestamp() + 3601);
    assert_eq!(client.set_fee_split_via_governance(&proposal_id), bps);
}

#[test]
fn test_fee_split_twenty_percent_to_organizer() {
    let (env, admin, voter, payer) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    let organizer = Address::generate(&env);
    let treasury = Address::generate(&env);

    env.mock_all_auths();
    env.ledger().set_sequence_number(1);
    client.mint(&admin, &voter, &1_000i128);
    client.mint(&admin, &payer, &10_000i128);
    client.set_fee_treasury(&treasury);

    govern_fee_split(&env, &client, &voter, 2_000); // 20%
    assert_eq!(client.get_fee_split_bps(), 2_000);

    env.ledger()
        .set_sequence_number(env.ledger().sequence() + 1);
    let result = client.process_fee(&payer, &organizer, &1_000i128);

    assert_eq!(result.organizer_amount, 200);
    assert_eq!(result.platform_amount, 800);
    assert_eq!(client.balance(&organizer), 200);
    assert_eq!(client.balance(&treasury), 800);
    assert_eq!(client.balance(&payer), 9_000);
}

#[test]
fn test_fee_split_defaults_to_platform_only() {
    let (env, admin, _, payer) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    let organizer = Address::generate(&env);
    let treasury = Address::generate(&env);

    env.mock_all_auths();
    env.ledger().set_sequence_number(1);
    client.mint(&admin, &payer, &1_000i128);
    client.set_fee_treasury(&treasury);

    env.ledger().set_sequence_number(2);
    let result = client.process_fee(&payer, &organizer, &1_000i128);
    assert_eq!(result.organizer_amount, 0);
    assert_eq!(client.balance(&treasury), 1_000);
    assert_eq!(client.balance(&organizer), 0);
}

#[test]
fn test_split_fee_rounding_keeps_dust_on_platform() {
    assert_eq!(split_fee(999, 2_000), (199, 800));
    assert_eq!(split_fee(1, 2_000), (0, 1));
    assert_eq!(split_fee(1_000, 10_000), (1_000, 0));
}

#[test]
#[should_panic(expected = "fee_split_bps must be between 0 and 10000")]
fn test_fee_split_rejects_out_of_range_bps() {
    let (env, admin, voter, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    env.mock_all_auths();
    client.mint(&admin, &voter, &1_000i128);
    client.propose_fee_split(&voter, &10_001u32, &3600u64);
}

#[test]
#[should_panic(expected = "proposal did not pass")]
fn test_fee_split_requires_passed_proposal() {
    let (env, admin, voter, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    env.mock_all_auths();
    env.ledger().set_sequence_number(1);
    client.mint(&admin, &voter, &1_000i128);

    let proposal_id = client.propose_fee_split(&voter, &5_000u32, &3600u64);
    env.ledger().set_timestamp(3601);
    // No votes cast.
    client.set_fee_split_via_governance(&proposal_id);
}

#[test]
#[should_panic(expected = "not a fee split proposal")]
fn test_unrelated_proposal_cannot_set_fee_split() {
    let (env, admin, voter, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    env.mock_all_auths();
    client.mint(&admin, &voter, &1_000i128);

    let desc = String::from_str(&env, "Something else");
    let proposal_id = client.create_proposal(&voter, &desc, &3600u64);
    client.set_fee_split_via_governance(&proposal_id);
}

// ============================================================================
// EMERGENCY PAUSE — PAUSER ROLE & RECOVERY (#1368)
// ============================================================================

#[test]
fn test_set_and_clear_pauser_role() {
    let (env, admin, _, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    assert_eq!(client.get_pauser(), None);

    env.mock_all_auths();
    let pauser = Address::generate(&env);
    client.set_pauser(&pauser);
    assert_eq!(client.get_pauser(), Some(pauser.clone()));

    client.clear_pauser();
    assert_eq!(client.get_pauser(), None);
}

#[test]
fn test_pause_unpause_via_pauser_role() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    let pauser = Address::generate(&env);
    env.mock_all_auths();

    client.mint(&admin, &user1, &1_000i128);
    env.ledger().set_sequence_number(1);

    // Admin appoints a dedicated pauser (#1368).
    client.set_pauser(&pauser);
    assert_eq!(client.get_pauser(), Some(pauser.clone()));

    // The pauser freezes transfers.
    let reason = soroban_sdk::Symbol::new(&env, "EXPLOIT");
    client.pause(&pauser, &reason);
    assert!(client.is_paused());

    let info = client.get_pause_info().unwrap();
    assert!(info.paused);
    assert_eq!(info.paused_by, pauser);

    // Unpausing requires the same authorized role — the pauser can lift it.
    client.unpause(&pauser);
    assert!(!client.is_paused());

    // A transfer now succeeds.
    client.transfer(&user1, &user2, &100i128);
    assert_eq!(client.balance(&user1), 900);
    assert_eq!(client.balance(&user2), 100);
}

/// Acceptance test for #1368: pause, attempt a transfer (reverts), unpause,
/// and assert the transfer then succeeds.
#[test]
fn test_pause_reverts_transfer_then_unpause_succeeds() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1_000i128);
    env.ledger().set_sequence_number(1);

    let reason = soroban_sdk::Symbol::new(&env, "EMERGENCY");
    client.pause(&admin, &reason);
    assert!(client.is_paused());

    // A transfer while paused reverts (the pause check runs before any
    // balance/state change, so the Env is left usable afterwards).
    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.transfer(&user1, &user2, &100i128);
    }));
    assert!(panicked.is_err(), "transfer must revert while paused");

    // Unpause, then the same transfer succeeds.
    client.unpause(&admin);
    assert!(!client.is_paused());
    client.transfer(&user1, &user2, &100i128);
    assert_eq!(client.balance(&user1), 900);
    assert_eq!(client.balance(&user2), 100);
}

#[test]
fn test_unauthorized_address_cannot_pause() {
    let (env, admin, user, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    let reason = soroban_sdk::Symbol::new(&env, "ROGUE");
    assert!(client.try_pause(&admin, &reason).is_err());
    env.mock_all_auths();
    assert!(client.try_pause(&user, &reason).is_err());
    assert!(!client.is_paused());
}

/// Admin recovery stays callable while paused and moves funds to a safe
/// address (#1368).
#[test]
fn test_admin_can_recover_while_paused() {
    let (env, admin, compromised, safe) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &compromised, &1_000i128);
    env.ledger().set_sequence_number(1);

    let reason = soroban_sdk::Symbol::new(&env, "HACK");
    client.pause(&admin, &reason);
    assert!(client.is_paused());

    // Ordinary transfers are frozen, but admin can recover funds to a safe
    // address even while paused.
    client.recover(&compromised, &safe, &400i128);
    assert_eq!(client.balance(&compromised), 600);
    assert_eq!(client.balance(&safe), 400);
    assert!(client.is_paused()); // still paused — recover never clears it
}

#[test]
fn test_transfer_from_reverts_with_paused_error_code() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    let user3 = Address::generate(&env);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1_000i128);
    env.ledger().set_sequence_number(1);

    client.approve(&user1, &user2, &500i128);
    assert_eq!(client.allowance(&user1, &user2), 500);

    let reason = soroban_sdk::Symbol::new(&env, "FREEZE");
    client.pause(&admin, &reason);
    assert!(client.is_paused());

    // transfer_from surfaces a structured Paused error code (#1368).
    assert_eq!(
        client.try_transfer_from(&user2, &user1, &user3, &100i128),
        Err(Ok(TokenError::Paused))
    );

    // No state moved while paused.
    assert_eq!(client.balance(&user1), 1_000);
    assert_eq!(client.allowance(&user1, &user2), 500);
}

#[test]
fn test_approve_transfer_from_flow_decrements_allowance() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    let user3 = Address::generate(&env);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1_000i128);
    env.ledger().set_sequence_number(1);

    client.approve(&user1, &user2, &500i128);

    client.transfer_from(&user2, &user1, &user3, &300i128);
    assert_eq!(client.balance(&user1), 700);
    assert_eq!(client.balance(&user3), 300);
    assert_eq!(client.allowance(&user1, &user2), 200);
}

#[test]
fn test_transfer_from_insufficient_allowance() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    let user3 = Address::generate(&env);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1_000i128);
    env.ledger().set_sequence_number(1);

    client.approve(&user1, &user2, &100i128);

    assert_eq!(
        client.try_transfer_from(&user2, &user1, &user3, &300i128),
        Err(Ok(TokenError::InsufficientAllowance))
    );
}

// ============================================================================
// PER-WALLET BALANCE CAP (#1364)
// ============================================================================

/// Acceptance test for #1364: mint up to the cap, then assert a further mint
/// reverts with a clear error code.
#[test]
fn test_mint_up_to_balance_cap_then_revert() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.set_max_balance_per_wallet(&1_000i128);
    assert_eq!(client.get_max_balance_per_wallet(), 1_000);

    // Minting exactly to the cap is allowed (cap is an upper bound, not
    // exclusive).
    client.mint(&admin, &user1, &1_000i128);
    assert_eq!(client.balance(&user1), 1_000);

    // A further mint reverts with a clear error code.
    assert_eq!(
        client.try_mint(&admin, &user1, &1i128),
        Err(Ok(TokenError::BalanceCapExceeded))
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #10)")]
fn test_transfer_exceeds_balance_cap_reverts() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.set_max_balance_per_wallet(&1_000i128);
    client.mint(&admin, &user1, &800i128);
    client.mint(&admin, &user2, &800i128);
    env.ledger().set_sequence_number(1);

    // Pushing user2 (800) above the cap (1000) reverts.
    client.transfer(&user1, &user2, &300i128);
}

#[test]
fn test_transfer_from_exceeds_balance_cap_reverts() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);
    let user3 = Address::generate(&env);

    env.mock_all_auths();
    client.set_max_balance_per_wallet(&1_000i128);
    client.mint(&admin, &user1, &800i128);
    client.mint(&admin, &user3, &800i128);
    env.ledger().set_sequence_number(1);
    client.approve(&user1, &user2, &500i128);

    assert_eq!(
        client.try_transfer_from(&user2, &user1, &user3, &300i128),
        Err(Ok(TokenError::BalanceCapExceeded))
    );

    // Cap breach is atomic — nothing moved.
    assert_eq!(client.balance(&user1), 800);
    assert_eq!(client.balance(&user3), 800);
    assert_eq!(client.allowance(&user1, &user2), 500);
}

#[test]
fn test_balance_cap_zero_disables_check() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.set_max_balance_per_wallet(&0i128);
    assert_eq!(client.get_max_balance_per_wallet(), 0);

    // A zero cap disables enforcement — an arbitrarily large mint is allowed.
    client.mint(&admin, &user1, &1_000_000i128);
    assert_eq!(client.balance(&user1), 1_000_000);
}

#[test]
#[should_panic(expected = "balance cap cannot be increased by admin")]
fn test_admin_cannot_raise_balance_cap() {
    let (env, admin, _, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.set_max_balance_per_wallet(&1_000i128);
    // Raising an existing cap is governance-only.
    client.set_max_balance_per_wallet(&2_000i128);
}

#[test]
fn test_balance_cap_governance_can_raise() {
    let (env, admin, user1, _) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    env.ledger().set_sequence_number(1);
    client.set_max_balance_per_wallet(&1_000i128);
    client.mint(&admin, &user1, &1_000i128);

    // Governance proposal to raise the cap to 5000.
    let proposal_id = client.propose_max_balance_cap(&user1, &5_000i128, &3_600u64);
    env.ledger().set_sequence_number(2);
    client.vote_on_proposal(&user1, &proposal_id, &true);

    env.ledger().set_timestamp(3_601);
    client.set_balance_cap_via_governance(&proposal_id);
    assert_eq!(client.get_max_balance_per_wallet(), 5_000);

    // Now minting above the old cap is permitted.
    client.mint(&admin, &user1, &2_000i128);
    assert_eq!(client.balance(&user1), 3_000);
}

/// Existing holders above a newly-lowered cap are not force-reduced; they
/// simply cannot receive any more (#1364).
#[test]
fn test_lowering_cap_does_not_force_reduce_existing_holder() {
    let (env, admin, user1, user2) = create_test_env();
    let contract_id = initialize_contract(&env, &admin);
    let client = AxTokenClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.mint(&admin, &user1, &1_000i128);
    client.mint(&admin, &user2, &200i128);

    // Lower the cap below user1's existing balance — allowed, no reduction.
    client.set_max_balance_per_wallet(&500i128);
    assert_eq!(client.get_max_balance_per_wallet(), 500);
    assert_eq!(client.balance(&user1), 1_000); // not force-reduced

    // user1 (already over the cap) cannot receive more.
    assert_eq!(
        client.try_transfer(&user2, &user1, &100i128),
        Err(Ok(TokenError::BalanceCapExceeded.into()))
    );
    assert_eq!(client.balance(&user1), 1_000); // unchanged
}

#[test]
fn test_initialize_with_wallet_cap_and_status() {
    let (env, admin, user1, _user2) = create_test_env();
    let contract_id = env.register(AxToken, ());
    let client = AxTokenClient::new(&env, &contract_id);
    env.mock_all_auths();
    client.initialize_with_wallet_cap(&admin, &500i128);

    assert_eq!(client.get_max_balance_per_wallet(), 500);
    client.mint(&admin, &user1, &400i128);
    assert_eq!(client.get_wallet_cap_status(&user1), (500, 400));

    let err = client.try_mint(&admin, &user1, &101i128);
    assert!(err.is_err());
    assert_eq!(client.balance(&user1), 400);
}
