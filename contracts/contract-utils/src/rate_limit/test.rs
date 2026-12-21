use super::*;
use soroban_sdk::testutils::{storage::Temporary as _, Address as _, Events as _, Ledger as _};
use soroban_sdk::{contract, contractimpl, vec, IntoVal, Map, Symbol, TryFromVal, Val};

#[contract]
struct RateLimitHarness;

#[contractimpl]
impl RateLimitHarness {
    pub fn check(env: Env, caller: Address, max_calls: u32, window_ledgers: u32) -> bool {
        caller.require_auth();
        RateLimiter::check_rate_limit(&env, &caller, max_calls, window_ledgers)
    }
}

#[test]
fn throttles_each_caller_independently_and_resets_at_the_boundary() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(101);
    env.ledger().set_min_temp_entry_ttl(20);
    let contract = env.register(RateLimitHarness, ());
    let client = RateLimitHarnessClient::new(&env, &contract);
    let caller = Address::generate(&env);
    let other = Address::generate(&env);

    assert!(client.check(&caller, &2, &5));
    assert!(client.check(&caller, &2, &5));
    assert!(env.events().all().is_empty());
    assert!(!client.check(&caller, &2, &5));
    assert!(client.check(&other, &2, &5));

    env.ledger().set_sequence_number(105);
    assert!(!client.check(&caller, &2, &5));
    let topics = vec![
        &env,
        Symbol::new(&env, "rate_limit_exceeded").into_val(&env),
        caller.into_val(&env),
    ];
    let data = Map::<Symbol, Val>::from_array(
        &env,
        [
            (Symbol::new(&env, "window_start"), 101u32.into_val(&env)),
            (Symbol::new(&env, "window_ledgers"), 5u32.into_val(&env)),
            (Symbol::new(&env, "max_calls"), 2u32.into_val(&env)),
        ],
    );
    let (emitter, event_topics, event_data) = env.events().all().last().unwrap();
    assert_eq!(emitter, contract);
    assert_eq!(event_topics, topics);
    assert_eq!(
        Map::<Symbol, Val>::try_from_val(&env, &event_data),
        Ok(data)
    );

    env.ledger().set_sequence_number(106);
    let key = RateLimitKey::RateLimitCalls(caller.clone());
    env.as_contract(&contract, || assert!(env.storage().temporary().has(&key)));
    assert!(client.check(&caller, &2, &5));
    assert!(client.check(&caller, &2, &5));
    assert!(!client.check(&caller, &2, &5));
}

#[test]
fn extends_temporary_storage_to_the_last_ledger_without_sliding() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(101);
    env.ledger().set_min_temp_entry_ttl(2);
    let contract = env.register(RateLimitHarness, ());
    let client = RateLimitHarnessClient::new(&env, &contract);
    let caller = Address::generate(&env);
    let key = RateLimitKey::RateLimitCalls(caller.clone());

    assert!(client.check(&caller, &2, &5));
    env.ledger().set_sequence_number(105);
    assert!(client.check(&caller, &2, &5));
    assert!(!client.check(&caller, &2, &5));
    env.as_contract(&contract, || {
        assert_eq!(env.storage().temporary().get_ttl(&key), 0);
        assert!(!env.storage().persistent().has(&key));
        assert!(!env.storage().instance().has(&key));
    });

    env.ledger().set_sequence_number(106);
    env.as_contract(&contract, || assert!(!env.storage().temporary().has(&key)));
    assert!(client.check(&caller, &2, &5));
}

#[test]
fn zero_allowance_and_single_ledger_windows() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(101);
    let contract = env.register(RateLimitHarness, ());
    let client = RateLimitHarnessClient::new(&env, &contract);
    let caller = Address::generate(&env);

    assert!(!client.check(&caller, &0, &1));
    assert_eq!(env.events().all().len(), 1);
    assert!(client.check(&caller, &1, &1));
    assert!(!client.check(&caller, &1, &1));

    env.ledger().set_sequence_number(102);
    assert!(client.check(&caller, &1, &1));
}
