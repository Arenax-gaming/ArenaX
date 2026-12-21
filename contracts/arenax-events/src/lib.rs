//! Shared, versioned event definitions for ArenaX contracts.
//!
//! ## Standardisation rules (issue #490)
//!
//! Every contract domain exposes its events from its own module here, and
//! every module must declare the two associated constants:
//!
//! - `NAMESPACE: &str` — domain name (e.g. `"ArenaXMatch"`).
//! - `VERSION: &str` — schema version (e.g. `"v1"`); bump only on a
//!   breaking change to any event in the module.
//!
//! Topics use the convention `["{NAMESPACE_abbrev}_{VERSION}", "{ACTION}"]`
//! (see existing modules). Off-chain indexers split on `_` to pick up the
//! namespace + version without parsing the action.
//!
//! The [`registry`] module exposes a single machine-readable list of
//! every `(NAMESPACE, VERSION)` shipped by this crate, and the test
//! suite enforces uniqueness so a future PR can't accidentally collide
//! two domains on the same namespace.

#![no_std]

pub mod access_control;
pub mod anti_cheat;
pub mod anti_cheat_oracle;
pub mod auth_gateway;
pub mod ax_token;
pub mod contract_registry;
pub mod dispute;
pub mod emergency_pause;
pub mod escrow;
pub mod event_subscriptions;
pub mod governance;
pub mod guard;
pub mod identity;
pub mod index;
pub mod match_contract;
pub mod match_lifecycle;
pub mod player_reputation;
pub mod prize_distribution;
pub mod registry;
pub mod reputation;
pub mod reputation_index;
pub mod slashing;
pub mod staking;
pub mod state_change;
pub mod time_lock;
pub mod tournament;
pub mod upgrade_manager;
pub mod virtual_economy;
pub mod zk_proof;
