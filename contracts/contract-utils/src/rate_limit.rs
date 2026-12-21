//! Fixed-window call limits for Soroban contracts.

use soroban_sdk::{contractevent, contracttype, Address, Env};

#[contracttype]
#[derive(Clone)]
enum RateLimitKey {
    RateLimitCalls(Address),
}

/// Emitted when a caller has used its allowance for the current window.
#[contractevent(topics = ["rate_limit_exceeded"])]
pub struct RateLimitExceeded {
    #[topic]
    pub caller: Address,
    pub window_start: u32,
    pub window_ledgers: u32,
    pub max_calls: u32,
}

/// Tracks a shared allowance per caller in the invoking contract.
pub struct RateLimiter;

impl RateLimiter {
    /// Admit and count a call, returning `false` when the allowance is exhausted.
    /// The first admitted call starts the window and counts toward `max_calls`.
    /// A `max_calls` of zero denies every call.
    ///
    /// Pass an authenticated caller and a consistent contract-controlled policy.
    /// The window must fit within the network's maximum temporary entry lifetime.
    /// On `false`, skip the protected work and return normally to commit the event.
    #[must_use]
    pub fn check_rate_limit(
        env: &Env,
        caller: &Address,
        max_calls: u32,
        window_ledgers: u32,
    ) -> bool {
        assert!(window_ledgers > 0, "rate-limit window must be nonzero");
        let ttl = window_ledgers - 1;
        assert!(
            ttl <= env.storage().max_ttl(),
            "rate-limit window exceeds maximum storage TTL"
        );

        let ledger = env.ledger().sequence();
        let key = RateLimitKey::RateLimitCalls(caller.clone());
        let storage = env.storage().temporary();
        // The network minimum TTL can outlast the logical window.
        let (window_start, calls) = storage
            .get::<_, (u32, u32)>(&key)
            .filter(|&(start, _)| ledger - start < window_ledgers)
            .unwrap_or((ledger, 0));

        if calls >= max_calls {
            RateLimitExceeded {
                caller: caller.clone(),
                window_start,
                window_ledgers,
                max_calls,
            }
            .publish(env);
            return false;
        }

        storage.set(&key, &(window_start, calls + 1));
        if calls == 0 && ttl > 0 {
            storage.extend_ttl(&key, ttl, ttl);
        }
        true
    }
}

#[cfg(test)]
mod test;
