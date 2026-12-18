//! Topic-based event index (issue #1700).
//!
//! Contracts that publish ArenaX events can record each published event
//! id under its topic so subscribers can query only the event types they
//! care about instead of scanning every event and filtering locally.
//!
//! Storage layout: `IndexKey::Topic(topic) -> Vec<IndexedEvent>`, i.e. a
//! `Map<Topic, Vec<EventId>>` spread across persistent storage entries
//! (one per topic, so updating one topic never rewrites the others).
//! Entries are appended in publish order, so each list is chronological.
//!
//! The index is updated in the same storage write as the prune pass, and
//! because a Soroban invocation is all-or-nothing, the index can never
//! observe a half-published event: if the publishing call fails the
//! index update is rolled back with it.

use soroban_sdk::{contracttype, Env, Symbol, Vec};

/// Index entries older than this are pruned (30 days).
pub const INDEX_RETENTION_SECS: u64 = 30 * 24 * 60 * 60;

/// Hard cap on `limit` for a single page.
pub const MAX_PAGE_SIZE: u32 = 100;

/// ~30 days of ledgers at 5s/ledger, used for TTL extension.
const TTL_LEDGERS: u32 = 518_400;

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IndexKey {
    Topic(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IndexedEvent {
    pub event_id: u64,
    pub timestamp: u64,
}

fn cutoff(env: &Env) -> u64 {
    env.ledger().timestamp().saturating_sub(INDEX_RETENTION_SECS)
}

fn load(env: &Env, topic: &Symbol) -> Vec<IndexedEvent> {
    env.storage()
        .persistent()
        .get(&IndexKey::Topic(topic.clone()))
        .unwrap_or_else(|| Vec::new(env))
}

/// Drop entries older than the retention window. Entries are
/// chronological, so we only need to find the first fresh one.
fn prune_entries(env: &Env, entries: &Vec<IndexedEvent>) -> Vec<IndexedEvent> {
    let min_ts = cutoff(env);
    let len = entries.len();
    let mut first_fresh = len;
    for i in 0..len {
        if entries.get_unchecked(i).timestamp >= min_ts {
            first_fresh = i;
            break;
        }
    }
    if first_fresh == 0 {
        entries.clone()
    } else {
        entries.slice(first_fresh..len)
    }
}

fn store(env: &Env, topic: &Symbol, entries: &Vec<IndexedEvent>) {
    let key = IndexKey::Topic(topic.clone());
    if entries.is_empty() {
        env.storage().persistent().remove(&key);
    } else {
        env.storage().persistent().set(&key, entries);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_LEDGERS / 2, TTL_LEDGERS);
    }
}

/// Record a newly published event under `topic`. Call this from the same
/// contract invocation that publishes the event. Stale entries for the
/// topic are pruned in the same write.
pub fn record_event(env: &Env, topic: &Symbol, event_id: u64) {
    let mut entries = prune_entries(env, &load(env, topic));
    entries.push_back(IndexedEvent {
        event_id,
        timestamp: env.ledger().timestamp(),
    });
    store(env, topic, &entries);
}

/// Remove entries older than 30 days for `topic`. Returns how many were
/// removed. Safe to call from a keeper/cron job.
pub fn prune_topic(env: &Env, topic: &Symbol) -> u32 {
    let entries = load(env, topic);
    let pruned = prune_entries(env, &entries);
    let removed = entries.len() - pruned.len();
    if removed > 0 {
        store(env, topic, &pruned);
    }
    removed
}

/// View: event ids for `topic`, oldest first, paginated by `offset` and
/// `limit` (capped at [`MAX_PAGE_SIZE`]). Entries past the retention
/// window are skipped even if not yet pruned. Unknown topics return an
/// empty list.
pub fn get_events_by_topic(env: &Env, topic: &Symbol, offset: u32, limit: u32) -> Vec<u64> {
    let entries = prune_entries(env, &load(env, topic));
    let mut out = Vec::new(env);
    let limit = limit.min(MAX_PAGE_SIZE);
    let len = entries.len();
    if limit == 0 || offset >= len {
        return out;
    }
    let end = offset.saturating_add(limit).min(len);
    for i in offset..end {
        out.push_back(entries.get_unchecked(i).event_id);
    }
    out
}

/// Number of live (non-expired) entries for `topic`.
pub fn topic_event_count(env: &Env, topic: &Symbol) -> u32 {
    prune_entries(env, &load(env, topic)).len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{contract, symbol_short, testutils::Ledger, vec};

    #[contract]
    struct Host;

    fn setup() -> (Env, soroban_sdk::Address) {
        let env = Env::default();
        env.ledger().set_timestamp(1_000_000_000);
        let id = env.register(Host, ());
        (env, id)
    }

    #[test]
    fn records_and_paginates_chronologically() {
        let (env, id) = setup();
        let t = symbol_short!("MATCH");
        env.as_contract(&id, || {
            for i in 1..=5u64 {
                record_event(&env, &t, i);
            }
            assert_eq!(get_events_by_topic(&env, &t, 0, 10), vec![&env, 1, 2, 3, 4, 5]);
            assert_eq!(get_events_by_topic(&env, &t, 1, 2), vec![&env, 2, 3]);
            assert_eq!(get_events_by_topic(&env, &t, 4, 10), vec![&env, 5]);
            assert_eq!(get_events_by_topic(&env, &t, 5, 10).len(), 0);
        });
    }

    #[test]
    fn unknown_topic_is_empty() {
        let (env, id) = setup();
        env.as_contract(&id, || {
            assert_eq!(get_events_by_topic(&env, &symbol_short!("NONE"), 0, 10).len(), 0);
        });
    }

    #[test]
    fn topics_are_isolated() {
        let (env, id) = setup();
        env.as_contract(&id, || {
            record_event(&env, &symbol_short!("A"), 1);
            record_event(&env, &symbol_short!("B"), 2);
            assert_eq!(get_events_by_topic(&env, &symbol_short!("A"), 0, 10), vec![&env, 1]);
            assert_eq!(get_events_by_topic(&env, &symbol_short!("B"), 0, 10), vec![&env, 2]);
        });
    }

    #[test]
    fn prunes_entries_older_than_30_days() {
        let (env, id) = setup();
        let t = symbol_short!("MATCH");
        env.as_contract(&id, || {
            record_event(&env, &t, 1);
        });
        env.ledger().set_timestamp(1_000_000_000 + INDEX_RETENTION_SECS + 1);
        env.as_contract(&id, || {
            assert_eq!(get_events_by_topic(&env, &t, 0, 10).len(), 0);
            record_event(&env, &t, 2);
            assert_eq!(get_events_by_topic(&env, &t, 0, 10), vec![&env, 2]);
            assert_eq!(topic_event_count(&env, &t), 1);
        });
    }

    #[test]
    fn prune_topic_reports_removed() {
        let (env, id) = setup();
        let t = symbol_short!("MATCH");
        env.as_contract(&id, || {
            record_event(&env, &t, 1);
            record_event(&env, &t, 2);
        });
        env.ledger().set_timestamp(1_000_000_000 + INDEX_RETENTION_SECS + 1);
        env.as_contract(&id, || {
            assert_eq!(prune_topic(&env, &t), 2);
            assert_eq!(prune_topic(&env, &t), 0);
        });
    }
}
