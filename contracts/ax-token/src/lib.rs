#![no_std]

mod flash_loan_protection;
mod governance;
use flash_loan_protection::FlashLoanGuard;

use arenax_events::ax_token as events;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, Bytes, BytesN, Env,
    Map, String, Symbol, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum TokenError {
    /// Caller is not in the authorized-minters registry.
    Unauthorized = 1,
    /// Mint would exceed the minter's cap for the current period.
    MinterCapExceeded = 2,
    /// `remove_minter` was called for an address that is not a minter.
    MinterNotFound = 3,
    /// Minter cap must not be negative.
    InvalidMinterConfig = 4,
    /// Transfers are frozen: the contract is in the emergency-paused state
    /// (#1368). Admin recovery (`recover`) remains callable while paused.
    Paused = 5,
    /// `amount` must be strictly positive.
    InvalidAmount = 6,
    /// `from` and `to` resolve to the same address.
    SelfTransfer = 7,
    /// Sender does not hold enough balance to cover the transfer/mint.
    InsufficientBalance = 8,
    /// `transfer_from` was attempted without a sufficient spender allowance
    /// (#1368).
    InsufficientAllowance = 9,
    /// A transfer or mint would push a recipient's balance above the
    /// configurable per-wallet cap (#1364). A zero cap disables the check.
    BalanceCapExceeded = 10,
    /// Same-sequence re-use detected by the flash-loan guard.
    FlashLoanDetected = 11,
    /// Vote participation is below the configured quorum percentage.
    QuorumNotReached = 12,
    /// Quorum must be a whole percentage from 0 through 100.
    InvalidQuorumThreshold = 13,
}

/// Minimal client for the staking-manager contract, used for composite
/// voting power (AX checkpoints + stake weight + escrow).
mod staking_client {
    use soroban_sdk::{contractclient, Address, Env};

    #[contractclient(name = "StakingClient")]
    #[allow(dead_code)]
    pub trait StakingInterface {
        fn get_governance_weight(env: Env, user: Address) -> i128;
        fn get_voting_weight(env: Env, user: Address) -> i128;
    }
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct VestingSchedule {
    pub beneficiary: Address,
    pub start_time: u64,
    pub cliff_duration: u64,
    pub duration: u64,
    pub total_amount: i128,
    pub amount_claimed: i128,
    pub revoked: bool,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct LockupRecord {
    pub amount: i128,
    pub unlock_time: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Proposal {
    pub id: u64,
    pub proposer: Address,
    pub description: String,
    pub votes_for: i128,
    pub votes_against: i128,
    pub end_time: u64,
    pub executed: bool,
    /// Ledger sequence ("block number") at proposal creation. Voting power is
    /// read as of this snapshot rather than live, so buying tokens (or
    /// collecting a delegation) after a proposal opens can't manufacture
    /// extra votes.
    pub snapshot_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct BurnMetrics {
    pub total_burned: i128,
    pub last_burn_time: u64,
    pub last_burn_amount: i128,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct BuybackSchedule {
    pub burn_amount_per_interval: i128,
    pub interval_seconds: u64,
    pub next_burn_time: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct DelegationRecord {
    pub delegatee: Address,
    pub timestamp: u64,
    pub revoked: bool,
}

/// One entry in an address's voting-power history: the power in effect from
/// `ledger` onward, until the next checkpoint (if any). Checkpoints are
/// appended in non-decreasing `ledger` order, so a snapshot lookup for a past
/// ledger is a binary search for the last entry at or before it.
#[contracttype]
#[derive(Clone, Debug)]
pub struct VotingCheckpoint {
    pub ledger: u32,
    pub power: i128,
}

/// A single cast vote, recorded for historical/auditing purposes.
#[contracttype]
#[derive(Clone, Debug)]
pub struct VoteRecord {
    pub voter: Address,
    pub support: bool,
    pub power: i128,
    pub ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct PauseInfo {
    pub paused: bool,
    pub paused_at: u64,
    pub paused_by: Address,
    pub timeout: u64,
    pub reason: Symbol,
}

/// Scheduled upgrade details (#1064).
#[contracttype]
#[derive(Clone, Debug)]
pub struct ScheduledUpgrade {
    pub new_wasm_hash: BytesN<32>,
    pub min_compatible_schema: u32,
    pub scheduled_at: u64,
    pub executable_at: u64,
}

/// Authorized minter entry with an optional per-period mint cap.
///
/// `cap == 0` means the minter is uncapped. When `period == 0` the cap is a
/// lifetime cap; otherwise the minted counter resets once `period` seconds
/// have elapsed since `period_start`.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct MinterConfig {
    pub cap: i128,
    pub period: u64,
    pub period_start: u64,
    pub minted_in_period: i128,
}

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Admin,
    Balance(Address),
    TotalSupply,
    Vesting(Address),
    Lockups(Address),
    ProposalCounter,
    Proposal(u64),
    HasVoted(u64, Address),
    TotalLockedSupply,
    RevenuePoolBalance,
    BurnMetrics,
    BuybackSchedule,
    TotalBurned,
    // Flash loan protection
    LastOpSequence(Address),
    GlobalLastSequence,
    // Emergency pause
    PauseInfo,
    Paused,
    PauseTimeout,
    // Supply cap enforcement
    SupplyCap,
    // Vote delegation
    Delegate(Address),
    Delegators(Address),
    DelegationHistory(Address),
    // Governance voting extensions (#914)
    VoteRecords(u64),
    ProposalGracePeriod,
    ApprovedExecutionTarget(Address),
    Checkpoints(Address),
    // Composite voting power: linked staking contract + quadratic voting flag
    StakingContract,
    QuadraticVoting,
    // Upgrade and state migration (#1064)
    StorageSchemaVersion,
    ScheduledUpgrade,
    PreviousWasmHash,
    // Authorized minters registry (#1418): `Minter` entries live in
    // persistent storage; `MinterList` is a small instance-level index.
    Minter(Address),
    MinterList,
    // Configurable fee split (#1415)
    /// Organizer share of processed fees, in basis points (0..=10_000).
    FeeSplitBps,
    /// Platform treasury that receives the remainder of each fee.
    FeeTreasury,
    /// Fee split value a governance proposal was created for.
    FeeSplitProposal(u64),
    // Authorized pauser role (#1368): the address permitted to toggle the
    // emergency pause independently of the admin. `None` means no dedicated
    // pauser is configured and only the admin may pause/unpause.
    Pauser,
    // ERC20-style spender allowance for `transfer_from` (#1368): keyed by
    // (owner, spender). Absent ⇒ 0.
    Allowance(Address, Address),
    // Configurable per-wallet balance cap (#1364). `0` disables the check.
    MaxBalancePerWallet,
    /// Per-wallet balance-cap value a governance proposal was created for
    /// (#1368) — the only path that may *raise* an existing cap.
    MaxBalanceCapProposal(u64),
    QuorumThreshold,
    QuorumThresholdProposal(u64),
    /// Total AX supply when the proposal opened and AX represented by votes.
    QuorumParticipation(u64),
}

/// Maximum value of `fee_split_bps` (100%).
pub const MAX_FEE_SPLIT_BPS: u32 = 10_000;

/// Outcome of `process_fee` (#1415).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeeSplitResult {
    pub organizer: Address,
    pub organizer_amount: i128,
    pub platform_amount: i128,
    pub fee_split_bps: u32,
}

/// Split `amount` into (organizer, platform) shares. The organizer share is
/// rounded down; the platform keeps the remainder, so no dust is lost.
pub fn split_fee(amount: i128, fee_split_bps: u32) -> (i128, i128) {
    let organizer = amount
        .checked_mul(fee_split_bps as i128)
        .expect("fee overflow")
        / MAX_FEE_SPLIT_BPS as i128;
    (organizer, amount - organizer)
}

#[contract]
pub struct AxToken;

// `Events::publish` is deprecated in favor of the `#[contractevent]` macro;
// this contract's events predate that macro's availability and migrating
// their wire format is out of scope here.
#[allow(deprecated)]
#[contractimpl]
impl AxToken {
    pub fn initialize(env: &Env, admin: Address) {
        if Self::has_admin(env) {
            panic!("already initialized");
        }

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::TotalSupply, &0i128);
        env.storage()
            .instance()
            .set(&DataKey::TotalLockedSupply, &0i128);
        env.storage()
            .instance()
            .set(&DataKey::ProposalCounter, &0u64);

        // Bootstrap: the initial admin is the first (uncapped) authorized
        // minter so the token can be seeded. It holds no implicit minting
        // right beyond this entry and can be capped or removed like any other
        // minter.
        Self::write_minter(
            env,
            &admin,
            &MinterConfig {
                cap: 0,
                period: 0,
                period_start: env.ledger().timestamp(),
                minted_in_period: 0,
            },
        );
    }

    /// Mint `amount` to `to` on behalf of an authorized `minter`.
    ///
    /// `minter` must sign the call and be present in the authorized-minters
    /// registry; any other address is rejected with
    /// [`TokenError::Unauthorized`] before any state is touched. A capped
    /// minter is rejected with [`TokenError::MinterCapExceeded`] when the mint
    /// would push it past its cap for the current period. The global supply
    /// cap still applies on top of the per-minter cap.
    pub fn mint(env: &Env, minter: Address, to: Address, amount: i128) -> Result<(), TokenError> {
        minter.require_auth();

        let config = Self::read_minter(env, &minter).ok_or(TokenError::Unauthorized)?;

        if amount <= 0 {
            panic!("amount must be positive");
        }

        let config = Self::charge_minter(env, config, amount)?;
        Self::write_minter(env, &minter, &config);

        Self::mint_internal(env, to, amount)?;
        Ok(())
    }

    /// Register (or reconfigure) an authorized minter. Admin only.
    ///
    /// `cap` is the maximum amount the minter may mint per `period` seconds;
    /// pass `cap = 0` for an uncapped minter and `period = 0` to make the cap
    /// a lifetime cap. Reconfiguring an existing minter resets its window.
    pub fn add_minter(
        env: &Env,
        minter: Address,
        cap: i128,
        period: u64,
    ) -> Result<(), TokenError> {
        Self::require_admin(env);

        if cap < 0 {
            return Err(TokenError::InvalidMinterConfig);
        }

        let config = MinterConfig {
            cap,
            period,
            period_start: env.ledger().timestamp(),
            minted_in_period: 0,
        };
        Self::write_minter(env, &minter, &config);

        env.events()
            .publish((Symbol::new(env, "minter_added"), minter), (cap, period));
        Ok(())
    }

    /// Remove an authorized minter. Admin only.
    pub fn remove_minter(env: &Env, minter: Address) -> Result<(), TokenError> {
        Self::require_admin(env);

        if !Self::is_minter(env, minter.clone()) {
            return Err(TokenError::MinterNotFound);
        }

        env.storage()
            .persistent()
            .remove(&DataKey::Minter(minter.clone()));

        let mut list = Self::get_minters(env);
        if let Some(idx) = list.first_index_of(&minter) {
            list.remove(idx);
            env.storage().instance().set(&DataKey::MinterList, &list);
        }

        env.events()
            .publish((Symbol::new(env, "minter_removed"), minter), ());
        Ok(())
    }

    pub fn is_minter(env: &Env, minter: Address) -> bool {
        env.storage().persistent().has(&DataKey::Minter(minter))
    }

    pub fn get_minter(env: &Env, minter: Address) -> Option<MinterConfig> {
        Self::read_minter(env, &minter)
    }

    pub fn get_minters(env: &Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::MinterList)
            .unwrap_or(Vec::new(env))
    }

    /// Amount `minter` may still mint in its current period, or `None` when
    /// it is uncapped. Returns `Some(0)` for an address that is not a minter.
    pub fn get_remaining_mint_allowance(env: &Env, minter: Address) -> Option<i128> {
        let config = match Self::read_minter(env, &minter) {
            Some(config) => config,
            None => return Some(0),
        };
        if config.cap == 0 {
            return None;
        }
        let config = Self::roll_minter_period(env, config);
        Some(config.cap - config.minted_in_period)
    }

    fn read_minter(env: &Env, minter: &Address) -> Option<MinterConfig> {
        env.storage()
            .persistent()
            .get(&DataKey::Minter(minter.clone()))
    }

    fn write_minter(env: &Env, minter: &Address, config: &MinterConfig) {
        env.storage()
            .persistent()
            .set(&DataKey::Minter(minter.clone()), config);

        let mut list = Self::get_minters(env);
        if !list.contains(minter) {
            list.push_back(minter.clone());
            env.storage().instance().set(&DataKey::MinterList, &list);
        }
    }

    /// Start a fresh window once the current period has fully elapsed.
    fn roll_minter_period(env: &Env, mut config: MinterConfig) -> MinterConfig {
        let now = env.ledger().timestamp();
        if config.period > 0 && now >= config.period_start.saturating_add(config.period) {
            config.period_start = now;
            config.minted_in_period = 0;
        }
        config
    }

    /// Charge `amount` against the minter's allowance for the current period.
    /// Pure: callers persist the returned config only once every check has
    /// passed, so a rejected mint leaves the minter's counter untouched.
    fn charge_minter(
        env: &Env,
        config: MinterConfig,
        amount: i128,
    ) -> Result<MinterConfig, TokenError> {
        let mut config = Self::roll_minter_period(env, config);
        let minted = config
            .minted_in_period
            .checked_add(amount)
            .ok_or(TokenError::MinterCapExceeded)?;
        if config.cap > 0 && minted > config.cap {
            return Err(TokenError::MinterCapExceeded);
        }
        config.minted_in_period = minted;
        Ok(config)
    }

    fn mint_internal(env: &Env, to: Address, amount: i128) -> Result<(), TokenError> {
        if amount <= 0 {
            panic!("amount must be positive");
        }

        let current_supply = Self::total_supply(env);
        let new_supply = current_supply.checked_add(amount).expect("supply overflow");

        let cap = Self::get_supply_cap(env.clone());
        if cap > 0 && new_supply > cap {
            panic!("supply cap exceeded");
        }

        let current_balance = Self::balance(env, to.clone());
        let new_balance = current_balance
            .checked_add(amount)
            .expect("balance overflow");

        // Per-wallet balance cap (#1364). A zero cap disables the check, so
        // existing uncapped deployments keep working unchanged.
        Self::enforce_balance_cap(env, &to, current_balance, new_balance)?;

        env.storage()
            .instance()
            .set(&DataKey::Balance(to.clone()), &new_balance);

        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &new_supply);

        Self::checkpoint_add(env, &Self::voting_power_holder(env, &to), amount);

        events::emit_mint(env, &to, amount);
        Ok(())
    }

    /// Mint to many recipients in a single transaction.
    ///
    /// `recipients[i]` receives `amounts[i]`. All checks (length match,
    /// positive amounts, supply cap) are evaluated before any storage is
    /// written; if any of them fail, or an amount/total overflows, the
    /// whole call panics and — as with any Soroban contract invocation —
    /// every storage write already made in this call is rolled back, so
    /// the batch is atomic: either every recipient gets minted or none do.
    ///
    /// Gas: repeated recipients in the input are merged in memory first, so
    /// each unique address gets exactly one balance read and one write no
    /// matter how many times it appears in the batch, and `TotalSupply` is
    /// written once for the whole batch rather than once per entry. One
    /// mint event is still emitted per input entry, matching what calling
    /// `mint` that many times would have emitted.
    ///
    /// Gated exactly like `mint`: `minter` must be an authorized minter, and
    /// the batch total is charged against its per-period cap as one mint.
    pub fn batch_mint(
        env: &Env,
        minter: Address,
        recipients: Vec<Address>,
        amounts: Vec<i128>,
    ) -> Result<(), TokenError> {
        minter.require_auth();

        let config = Self::read_minter(env, &minter).ok_or(TokenError::Unauthorized)?;

        if recipients.len() != amounts.len() {
            panic!("recipients and amounts length mismatch");
        }
        if recipients.is_empty() {
            panic!("batch must not be empty");
        }

        let mut per_recipient_delta: Map<Address, i128> = Map::new(env);
        let mut total: i128 = 0;

        for i in 0..recipients.len() {
            let to = recipients.get(i).unwrap();
            let amount = amounts.get(i).unwrap();

            if amount <= 0 {
                panic!("amount must be positive");
            }

            total = total.checked_add(amount).expect("batch total overflow");

            let existing = per_recipient_delta.get(to.clone()).unwrap_or(0);
            let delta_after = existing.checked_add(amount).expect("batch total overflow");

            // Per-wallet balance cap (#1364): evaluate the recipient's
            // prospective balance before any storage write so a cap breach
            // aborts the whole batch atomically.
            let current_balance = Self::balance(env, to.clone());
            let prospective = current_balance
                .checked_add(delta_after)
                .expect("balance overflow");
            Self::enforce_balance_cap(env, &to, current_balance, prospective)?;

            per_recipient_delta.set(to, delta_after);
        }

        let current_supply = Self::total_supply(env);
        let new_supply = current_supply.checked_add(total).expect("supply overflow");

        let cap = Self::get_supply_cap(env.clone());
        if cap > 0 && new_supply > cap {
            panic!("supply cap exceeded");
        }

        let config = Self::charge_minter(env, config, total)?;
        Self::write_minter(env, &minter, &config);

        for (to, delta) in per_recipient_delta.iter() {
            let current_balance = Self::balance(env, to.clone());
            let new_balance = current_balance
                .checked_add(delta)
                .expect("balance overflow");
            env.storage()
                .instance()
                .set(&DataKey::Balance(to), &new_balance);
        }

        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &new_supply);

        for i in 0..recipients.len() {
            let to = recipients.get(i).unwrap();
            let amount = amounts.get(i).unwrap();
            events::emit_mint(env, &to, amount);
        }
        Ok(())
    }

    pub fn burn(env: &Env, from: Address, amount: i128) {
        Self::require_admin(env);

        if amount <= 0 {
            panic!("amount must be positive");
        }

        // Flash loan protection: reject same-sequence re-use
        if FlashLoanGuard::check_and_set_sequence(env, &from) {
            panic!("flash loan detected: same-sequence burn");
        }

        let current_balance = Self::balance(env, from.clone());
        if current_balance < amount {
            panic!("insufficient balance");
        }

        let new_balance = current_balance - amount;
        env.storage()
            .instance()
            .set(&DataKey::Balance(from.clone()), &new_balance);

        let current_supply = Self::total_supply(env);
        let new_supply = current_supply - amount;
        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &new_supply);

        // The supply cap is independent of total supply. Burning tokens must
        // not tighten the cap; only `set_supply_cap` (decrease) and
        // `adjust_cap_via_governance` (increase) change it.
        Self::checkpoint_add(env, &Self::voting_power_holder(env, &from), -amount);

        events::emit_burn(env, &from, amount);
    }

    pub fn transfer(env: &Env, from: Address, to: Address, amount: i128) {
        from.require_auth();

        if Self::is_paused(env.clone()) {
            panic!("contract is paused");
        }

        if amount <= 0 {
            panic!("amount must be positive");
        }

        if from == to {
            panic!("cannot transfer to self");
        }

        // Flash loan protection: reject same-sequence re-use
        if FlashLoanGuard::check_and_set_sequence(env, &from) {
            panic!("flash loan detected: same-sequence transfer");
        }

        let from_balance = Self::balance(env, from.clone());
        if from_balance < amount {
            panic!("insufficient balance");
        }

        let new_from_balance = from_balance - amount;
        let to_balance = Self::balance(env, to.clone());
        let new_to_balance = to_balance + amount;

        // Per-wallet balance cap (#1364): a recipient that would exceed the
        // cap cannot receive more. Checked before any storage write so the
        // transfer is atomic — a breach leaves both balances untouched.
        if let Err(err) = Self::enforce_balance_cap(env, &to, to_balance, new_to_balance) {
            soroban_sdk::panic_with_error!(env, err);
        }

        env.storage()
            .instance()
            .set(&DataKey::Balance(from.clone()), &new_from_balance);
        env.storage()
            .instance()
            .set(&DataKey::Balance(to.clone()), &new_to_balance);

        Self::checkpoint_add(env, &Self::voting_power_holder(env, &from), -amount);
        Self::checkpoint_add(env, &Self::voting_power_holder(env, &to), amount);

        events::emit_transfer(env, &from, &to, amount);
    }

    // ---------------------------------------------------------------------------
    // Allowance & operator transfers (#1368)
    // ---------------------------------------------------------------------------

    /// Approve `spender` to transfer up to `amount` of `owner`'s balance via
    /// `transfer_from`. `owner` must authorize this call. Re-approval replaces
    /// the existing allowance rather than accumulating.
    pub fn approve(env: &Env, owner: Address, spender: Address, amount: i128) {
        owner.require_auth();
        if amount < 0 {
            panic!("amount must not be negative");
        }
        env.storage()
            .instance()
            .set(&DataKey::Allowance(owner.clone(), spender.clone()), &amount);
        env.events().publish(
            (
                Symbol::new(env, "ArenaXToken_v1"),
                Symbol::new(env, "APPROVAL"),
            ),
            (owner, spender, amount),
        );
    }

    /// Current allowance `spender` has to spend on behalf of `owner`.
    pub fn allowance(env: &Env, owner: Address, spender: Address) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::Allowance(owner, spender))
            .unwrap_or(0)
    }

    /// Operator-initiated transfer: `spender` moves `amount` from `from` to
    /// `to`, consuming `from`'s allowance for `spender`.
    ///
    /// Like `transfer` this respects the pause and the per-wallet balance cap,
    /// but — per #1368 — failures surface as [`TokenError`] values instead of
    /// panics, so callers see a structured `Paused` code when the contract is
    /// frozen.
    pub fn transfer_from(
        env: &Env,
        spender: Address,
        from: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), TokenError> {
        spender.require_auth();

        if Self::is_paused(env.clone()) {
            return Err(TokenError::Paused);
        }

        if amount <= 0 {
            return Err(TokenError::InvalidAmount);
        }

        if from == to {
            return Err(TokenError::SelfTransfer);
        }

        // Flash loan protection: reject same-sequence re-use
        if FlashLoanGuard::check_and_set_sequence(env, &from) {
            return Err(TokenError::FlashLoanDetected);
        }

        let allowed = Self::allowance(env, from.clone(), spender.clone());
        if allowed < amount {
            return Err(TokenError::InsufficientAllowance);
        }

        let from_balance = Self::balance(env, from.clone());
        if from_balance < amount {
            return Err(TokenError::InsufficientBalance);
        }

        let new_from_balance = from_balance - amount;
        let to_balance = Self::balance(env, to.clone());
        let new_to_balance = to_balance + amount;

        // Per-wallet balance cap on the recipient (#1364).
        Self::enforce_balance_cap(env, &to, to_balance, new_to_balance)?;

        // All checks passed — commit the state changes atomically.
        env.storage()
            .instance()
            .set(&DataKey::Balance(from.clone()), &new_from_balance);
        env.storage()
            .instance()
            .set(&DataKey::Balance(to.clone()), &new_to_balance);
        env.storage().instance().set(
            &DataKey::Allowance(from.clone(), spender.clone()),
            &(allowed - amount),
        );

        Self::checkpoint_add(env, &Self::voting_power_holder(env, &from), -amount);
        Self::checkpoint_add(env, &Self::voting_power_holder(env, &to), amount);

        events::emit_transfer(env, &from, &to, amount);
        Ok(())
    }

    pub fn balance(env: &Env, addr: Address) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::Balance(addr))
            .unwrap_or(0)
    }

    pub fn total_supply(env: &Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalSupply)
            .unwrap_or(0)
    }

    pub fn get_admin(env: &Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    pub fn set_admin(env: &Env, new_admin: Address) {
        Self::require_admin(env);
        env.storage().instance().set(&DataKey::Admin, &new_admin);
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Emergency Pause Mechanism (#1368)
    // ---------------------------------------------------------------------------

    /// Set the dedicated pauser role. Admin-only. Only the pauser (and the
    /// admin) may call `pause`/`unpause` afterwards, so a governance-appointed
    /// guardian can respond to an exploit without holding full admin keys.
    pub fn set_pauser(env: Env, pauser: Address) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&DataKey::Pauser, &Some(pauser.clone()));
        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "PAUSER_SET"),
            ),
            pauser,
        );
    }

    /// Clear the dedicated pauser role so only the admin may pause/unpause.
    /// Admin-only.
    pub fn clear_pauser(env: Env) {
        Self::require_admin(&env);
        env.storage().instance().remove(&DataKey::Pauser);
        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "PAUSER_CLEARED"),
            ),
            (),
        );
    }

    /// The configured pauser, or `None` when only the admin may pause.
    pub fn get_pauser(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::Pauser)
    }

    /// Authenticate the admin or the configured pauser for a pause transition.
    fn require_pauser(env: &Env, actor: &Address) {
        if actor != &Self::get_admin(env) && Self::get_pauser(env.clone()).as_ref() != Some(actor) {
            panic!("not authorized to pause");
        }
        actor.require_auth();
    }

    pub fn pause(env: Env, actor: Address, reason: Symbol) {
        Self::require_pauser(&env, &actor);

        let timeout = env
            .storage()
            .instance()
            .get(&DataKey::PauseTimeout)
            .unwrap_or(86400u64); // 24 hours default

        let info = PauseInfo {
            paused: true,
            paused_at: env.ledger().timestamp(),
            paused_by: actor.clone(),
            timeout,
            reason: reason.clone(),
        };

        env.storage().instance().set(&DataKey::PauseInfo, &info);
        env.storage().instance().set(&DataKey::Paused, &true);

        arenax_events::emergency_pause::emit_paused(
            &env,
            &env.current_contract_address(),
            &actor,
            &reason,
        );
    }

    /// Unpause the contract. Requires the same authorized pauser role that
    /// `pause` does (the admin or the configured pauser), so a freeze can be
    /// lifted without convening a full governance vote when speed matters
    /// (#1368).
    pub fn unpause(env: Env, actor: Address) {
        Self::require_pauser(&env, &actor);

        if let Some(mut info) = env
            .storage()
            .instance()
            .get::<_, PauseInfo>(&DataKey::PauseInfo)
        {
            info.paused = false;
            env.storage().instance().set(&DataKey::PauseInfo, &info);
        }
        env.storage().instance().set(&DataKey::Paused, &false);

        arenax_events::emergency_pause::emit_unpaused(
            &env,
            &env.current_contract_address(),
            &actor,
        );
    }

    /// Emergency recovery: move `amount` of an at-risk holder's balance to a
    /// safe `to` address. Admin-only and deliberately **not** blocked by the
    /// pause, so funds can be secured while transfers are frozen (#1368).
    /// Supply is unchanged (this is a balance move, not a mint/burn) and the
    /// per-wallet cap is intentionally not enforced — recovery must not be
    /// gated by a concentration limit it predates.
    pub fn recover(env: Env, from: Address, to: Address, amount: i128) {
        Self::require_admin(&env);

        if amount <= 0 {
            panic!("amount must be positive");
        }
        if from == to {
            panic!("cannot recover to the same address");
        }

        let from_balance = Self::balance(&env, from.clone());
        if from_balance < amount {
            panic!("insufficient balance");
        }

        let new_from_balance = from_balance - amount;
        let to_balance = Self::balance(&env, to.clone());
        let new_to_balance = to_balance + amount;

        env.storage()
            .instance()
            .set(&DataKey::Balance(from.clone()), &new_from_balance);
        env.storage()
            .instance()
            .set(&DataKey::Balance(to.clone()), &new_to_balance);

        Self::checkpoint_add(&env, &Self::voting_power_holder(&env, &from), -amount);
        Self::checkpoint_add(&env, &Self::voting_power_holder(&env, &to), amount);

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "RECOVER"),
            ),
            (from.clone(), to.clone(), amount),
        );
        events::emit_transfer(&env, &from, &to, amount);
    }

    pub fn is_paused(env: Env) -> bool {
        let info_opt: Option<PauseInfo> = env.storage().instance().get(&DataKey::PauseInfo);
        match info_opt {
            Some(info) => {
                if !info.paused {
                    return false;
                }
                let current_time = env.ledger().timestamp();
                current_time < info.paused_at.saturating_add(info.timeout)
            }
            None => false,
        }
    }

    pub fn get_pause_info(env: Env) -> Option<PauseInfo> {
        env.storage().instance().get(&DataKey::PauseInfo)
    }

    pub fn set_pause_timeout(env: Env, timeout_seconds: u64) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&DataKey::PauseTimeout, &timeout_seconds);
    }

    pub fn unpause_via_governance(env: Env, proposal_id: u64) -> Result<(), TokenError> {
        let mut proposal = governance::validate_execution(&env, proposal_id, false)?;
        proposal.executed = true;
        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);

        if let Some(mut info) = env
            .storage()
            .instance()
            .get::<_, PauseInfo>(&DataKey::PauseInfo)
        {
            info.paused = false;
            env.storage().instance().set(&DataKey::PauseInfo, &info);
        }
        env.storage().instance().set(&DataKey::Paused, &false);

        arenax_events::emergency_pause::emit_unpaused(
            &env,
            &env.current_contract_address(),
            &proposal.proposer,
        );
        Ok(())
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Supply Cap Enforcement
    // ---------------------------------------------------------------------------

    /// Tighten the supply cap. Admin-only.
    ///
    /// A stored cap of `0` means no cap is set. The first call may introduce a
    /// finite cap, which is a tightening, not an increase. Once a cap is set,
    /// this function can only lower it. Raising the cap is governance-only:
    /// see [`Self::adjust_cap_via_governance`].
    pub fn set_supply_cap(env: Env, cap: i128) {
        Self::require_admin(&env);
        if cap <= 0 {
            panic!("supply cap must be positive");
        }
        let current_cap = Self::get_supply_cap(env.clone());
        if current_cap > 0 && cap >= current_cap {
            panic!("supply cap cannot be increased by admin");
        }
        let current_supply = Self::total_supply(&env);
        if current_supply > cap {
            panic!("current supply exceeds new cap");
        }
        env.storage().instance().set(&DataKey::SupplyCap, &cap);
    }

    pub fn get_supply_cap(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::SupplyCap)
            .unwrap_or(0)
    }

    /// Change the supply cap through a passed governance proposal.
    ///
    /// This is the only path that may raise the cap. `set_supply_cap` is
    /// admin-only and can only tighten an existing cap.
    pub fn adjust_cap_via_governance(
        env: Env,
        proposal_id: u64,
        new_cap: i128,
    ) -> Result<(), TokenError> {
        let mut proposal = governance::validate_execution(&env, proposal_id, false)?;

        if new_cap <= 0 {
            panic!("supply cap must be positive");
        }

        let current_supply = Self::total_supply(&env);
        if current_supply > new_cap {
            panic!("current supply exceeds new cap");
        }

        env.storage().instance().set(&DataKey::SupplyCap, &new_cap);
        proposal.executed = true;
        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);
        Ok(())
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Per-Wallet Balance Cap (#1364)
    // ---------------------------------------------------------------------------

    /// Lower (or initially set, or disable) the per-wallet balance cap.
    /// Admin-only.
    ///
    /// A stored cap of `0` disables the check. The first call may introduce a
    /// finite cap; once one is set this path can only lower it or disable it.
    /// Raising an existing cap is governance-only via
    /// [`Self::set_balance_cap_via_governance`].
    ///
    /// Lowering the cap never force-reduces an existing holder that already
    /// exceeds the new limit — it simply prevents that wallet from receiving
    /// any more (#1364).
    pub fn set_max_balance_per_wallet(env: Env, cap: i128) {
        Self::require_admin(&env);
        if cap < 0 {
            panic!("balance cap must not be negative");
        }
        if cap == 0 {
            // 0 disables the check.
            env.storage()
                .instance()
                .set(&DataKey::MaxBalancePerWallet, &0i128);
            return;
        }
        let current = Self::get_max_balance_per_wallet(env.clone());
        if current > 0 && cap >= current {
            panic!("balance cap cannot be increased by admin");
        }
        env.storage()
            .instance()
            .set(&DataKey::MaxBalancePerWallet, &cap);
    }

    /// The configured per-wallet balance cap, or `0` when the check is off.
    pub fn get_max_balance_per_wallet(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::MaxBalancePerWallet)
            .unwrap_or(0)
    }

    /// Open a governance proposal to set `max_balance_per_wallet` to
    /// `new_cap`. The value is bound to the proposal at creation, so the vote
    /// is on a specific number. This is the only path that may *raise* an
    /// existing cap.
    pub fn propose_max_balance_cap(
        env: Env,
        proposer: Address,
        new_cap: i128,
        voting_duration: u64,
    ) -> u64 {
        if new_cap < 0 {
            panic!("balance cap must not be negative");
        }
        let description = String::from_str(&env, "Update max_balance_per_wallet");
        let proposal_id =
            Self::create_proposal(env.clone(), proposer, description, voting_duration);
        env.storage()
            .instance()
            .set(&DataKey::MaxBalanceCapProposal(proposal_id), &new_cap);
        proposal_id
    }

    /// Apply a passed per-wallet balance-cap proposal. This is the only way to
    /// raise an existing cap. `0` (disabling the check) is a valid outcome.
    pub fn set_balance_cap_via_governance(env: Env, proposal_id: u64) -> Result<(), TokenError> {
        let new_cap: i128 = env
            .storage()
            .instance()
            .get(&DataKey::MaxBalanceCapProposal(proposal_id))
            .expect("not a max balance cap proposal");

        let mut proposal = governance::validate_execution(&env, proposal_id, false)?;
        if new_cap < 0 {
            panic!("balance cap must not be negative");
        }

        proposal.executed = true;
        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);
        env.storage()
            .instance()
            .set(&DataKey::MaxBalancePerWallet, &new_cap);

        env.events()
            .publish((symbol_short!("BAL_CAP"), proposal_id), new_cap);
        Ok(())
    }

    /// Enforce the per-wallet cap on a prospective balance. A `0` cap is a
    /// no-op (the check is disabled). Pure: callers must not have written the
    /// balance yet, so a rejection leaves state untouched.
    ///
    /// On a breach a `wallet_cap_exceeded` diagnostic is logged carrying the
    /// recipient, the cap and the recipient's current balance (#1698), and
    /// [`TokenError::BalanceCapExceeded`] is returned. Callers that need the
    /// numbers before submitting can use [`Self::get_wallet_cap_status`].
    fn enforce_balance_cap(
        env: &Env,
        recipient: &Address,
        current_balance: i128,
        new_balance: i128,
    ) -> Result<(), TokenError> {
        let cap = Self::get_max_balance_per_wallet(env.clone());
        if cap > 0 && new_balance > cap {
            soroban_sdk::log!(
                env,
                "wallet_cap_exceeded",
                recipient.clone(),
                cap,
                current_balance
            );
            return Err(TokenError::BalanceCapExceeded);
        }
        Ok(())
    }

    /// `(max_wallet_balance, current_balance)` for `addr` (#1698). A cap of
    /// `0` means the per-wallet limit is disabled.
    pub fn get_wallet_cap_status(env: Env, addr: Address) -> (i128, i128) {
        let cap = Self::get_max_balance_per_wallet(env.clone());
        (cap, Self::balance(&env, addr))
    }

    /// Initialize the token with a deployment-time `max_wallet_balance`
    /// (#1698). `0` disables the cap. After deployment the cap can only be
    /// raised through governance ([`Self::propose_max_balance_cap`]).
    pub fn initialize_with_wallet_cap(env: Env, admin: Address, max_wallet_balance: i128) {
        if max_wallet_balance < 0 {
            panic!("balance cap must not be negative");
        }
        Self::initialize(&env, admin);
        env.storage()
            .instance()
            .set(&DataKey::MaxBalancePerWallet, &max_wallet_balance);
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Configurable Fee Split (#1415)
    // ---------------------------------------------------------------------------

    /// Set the platform treasury that keeps the non-organizer share of fees.
    /// Admin-only.
    pub fn set_fee_treasury(env: Env, treasury: Address) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&DataKey::FeeTreasury, &treasury);
    }

    pub fn get_fee_treasury(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::FeeTreasury)
    }

    /// Organizer share of fees in basis points. Defaults to 0 (all to the
    /// platform) until governance sets it.
    pub fn get_fee_split_bps(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::FeeSplitBps)
            .unwrap_or(0)
    }

    /// Open a governance proposal to set `fee_split_bps` to `new_bps`.
    ///
    /// The value is bound to the proposal at creation, so the vote is on a
    /// specific number and executing it cannot substitute another.
    pub fn propose_fee_split(
        env: Env,
        proposer: Address,
        new_bps: u32,
        voting_duration: u64,
    ) -> u64 {
        if new_bps > MAX_FEE_SPLIT_BPS {
            panic!("fee_split_bps must be between 0 and 10000");
        }
        let description = String::from_str(&env, "Update fee_split_bps");
        let proposal_id =
            Self::create_proposal(env.clone(), proposer, description, voting_duration);
        env.storage()
            .instance()
            .set(&DataKey::FeeSplitProposal(proposal_id), &new_bps);
        proposal_id
    }

    /// Apply a passed fee-split proposal. This is the only way to change
    /// `fee_split_bps`.
    pub fn set_fee_split_via_governance(env: Env, proposal_id: u64) -> Result<u32, TokenError> {
        let new_bps: u32 = env
            .storage()
            .instance()
            .get(&DataKey::FeeSplitProposal(proposal_id))
            .expect("not a fee split proposal");

        let mut proposal = governance::validate_execution(&env, proposal_id, false)?;

        proposal.executed = true;
        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);
        env.storage()
            .instance()
            .set(&DataKey::FeeSplitBps, &new_bps);

        env.events()
            .publish((symbol_short!("FEE_BPS"), proposal_id), new_bps);
        Ok(new_bps)
    }

    /// Process a tournament fee of `amount` AX paid by `payer`.
    ///
    /// `fee_split_bps` of it goes to `organizer`; the remainder goes to the
    /// platform treasury set by `set_fee_treasury`. Both legs move in one
    /// call under a single flash-loan sequence check.
    pub fn process_fee(
        env: Env,
        payer: Address,
        organizer: Address,
        amount: i128,
    ) -> FeeSplitResult {
        payer.require_auth();
        if Self::is_paused(env.clone()) {
            panic!("contract is paused");
        }
        if amount <= 0 {
            panic!("amount must be positive");
        }
        let treasury: Address = env
            .storage()
            .instance()
            .get(&DataKey::FeeTreasury)
            .expect("fee treasury not set");
        if payer == organizer || payer == treasury {
            panic!("payer cannot be a fee recipient");
        }
        if FlashLoanGuard::check_and_set_sequence(&env, &payer) {
            panic!("flash loan detected: same-sequence transfer");
        }
        if Self::balance(&env, payer.clone()) < amount {
            panic!("insufficient balance");
        }

        let bps = Self::get_fee_split_bps(env.clone());
        let (organizer_amount, platform_amount) = split_fee(amount, bps);
        if organizer_amount > 0 {
            Self::move_balance(&env, &payer, &organizer, organizer_amount);
        }
        if platform_amount > 0 {
            Self::move_balance(&env, &payer, &treasury, platform_amount);
        }

        env.events().publish(
            (symbol_short!("FEE_SPLIT"), organizer.clone()),
            (payer, amount, organizer_amount, platform_amount, bps),
        );

        FeeSplitResult {
            organizer,
            organizer_amount,
            platform_amount,
            fee_split_bps: bps,
        }
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Vesting
    // ---------------------------------------------------------------------------

    pub fn create_vesting_schedule(
        env: Env,
        beneficiary: Address,
        total_amount: i128,
        start_time: u64,
        cliff_duration: u64,
        duration: u64,
    ) {
        Self::require_admin(&env);
        Self::store_vesting_schedule(
            &env,
            beneficiary,
            total_amount,
            start_time,
            cliff_duration,
            duration,
        );
    }

    /// Creates vesting schedules for multiple beneficiaries in a single call,
    /// all sharing the same start time, cliff, and duration.
    pub fn create_vesting_schedules_batch(
        env: Env,
        beneficiaries: Vec<Address>,
        amounts: Vec<i128>,
        start_time: u64,
        cliff_duration: u64,
        duration: u64,
    ) {
        Self::require_admin(&env);
        if beneficiaries.len() != amounts.len() {
            panic!("beneficiaries and amounts length mismatch");
        }
        if beneficiaries.is_empty() {
            panic!("empty batch");
        }

        for i in 0..beneficiaries.len() {
            Self::store_vesting_schedule(
                &env,
                beneficiaries.get(i).unwrap(),
                amounts.get(i).unwrap(),
                start_time,
                cliff_duration,
                duration,
            );
        }
    }

    /// Revokes a vesting schedule before it fully vests (clawback). Any amount
    /// already vested as of now remains claimable by the beneficiary; the
    /// unvested remainder is forfeited and can no longer be claimed.
    pub fn revoke_vesting_schedule(env: Env, beneficiary: Address) -> i128 {
        Self::require_admin(&env);

        let key = DataKey::Vesting(beneficiary.clone());
        let mut schedule: VestingSchedule = env
            .storage()
            .instance()
            .get(&key)
            .expect("no vesting schedule found");

        if schedule.revoked {
            panic!("vesting schedule already revoked");
        }

        let vested_amount = Self::vested_amount(&env, &schedule);
        let forfeited = schedule.total_amount - vested_amount;

        // Freeze `duration` at the elapsed time so future calls to
        // `vested_amount` always take the `elapsed >= duration` branch and
        // return the capped `total_amount` outright, instead of re-applying
        // the linear elapsed/duration fraction to an already-capped amount.
        let elapsed_at_revoke = env.ledger().timestamp().saturating_sub(schedule.start_time);
        schedule.total_amount = vested_amount;
        schedule.duration = elapsed_at_revoke;
        schedule.revoked = true;
        env.storage().instance().set(&key, &schedule);

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "VESTING_REVOKE"),
            ),
            (beneficiary, forfeited),
        );

        forfeited
    }

    pub fn claim_vested_tokens(env: Env, beneficiary: Address) -> i128 {
        beneficiary.require_auth();

        let key = DataKey::Vesting(beneficiary.clone());
        let mut schedule: VestingSchedule = env
            .storage()
            .instance()
            .get(&key)
            .expect("no vesting schedule found");

        let current_time = env.ledger().timestamp();
        if current_time < schedule.start_time + schedule.cliff_duration {
            panic!("cliff period not met");
        }

        let vested_amount = Self::vested_amount(&env, &schedule);
        let claimable = vested_amount - schedule.amount_claimed;
        if claimable <= 0 {
            panic!("no vested tokens to claim");
        }

        schedule.amount_claimed += claimable;
        env.storage().instance().set(&key, &schedule);

        // Add vested tokens to beneficiary balance
        let current_balance = Self::balance(&env, beneficiary.clone());
        env.storage().instance().set(
            &DataKey::Balance(beneficiary.clone()),
            &(current_balance + claimable),
        );

        let current_supply = Self::total_supply(&env);
        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &(current_supply + claimable));

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "VESTING_CLAIM"),
            ),
            (beneficiary, claimable),
        );

        claimable
    }

    pub fn get_vesting_schedule(env: Env, beneficiary: Address) -> Option<VestingSchedule> {
        env.storage().instance().get(&DataKey::Vesting(beneficiary))
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Token Locking
    // ---------------------------------------------------------------------------

    pub fn lock_tokens(env: Env, from: Address, amount: i128, unlock_time: u64) {
        from.require_auth();
        if amount <= 0 {
            panic!("amount must be positive");
        }
        if unlock_time <= env.ledger().timestamp() {
            panic!("unlock time must be in future");
        }

        let balance = Self::balance(&env, from.clone());
        if balance < amount {
            panic!("insufficient balance");
        }

        env.storage()
            .instance()
            .set(&DataKey::Balance(from.clone()), &(balance - amount));

        let lockup_key = DataKey::Lockups(from.clone());
        let mut lockups: Vec<LockupRecord> = env
            .storage()
            .instance()
            .get(&lockup_key)
            .unwrap_or_else(|| Vec::new(&env));

        lockups.push_back(LockupRecord {
            amount,
            unlock_time,
        });
        env.storage().instance().set(&lockup_key, &lockups);

        let total_locked: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalLockedSupply)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&DataKey::TotalLockedSupply, &(total_locked + amount));

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "LOCK"),
            ),
            (from, amount, unlock_time),
        );
    }

    pub fn unlock_tokens(env: Env, from: Address) -> i128 {
        from.require_auth();

        let lockup_key = DataKey::Lockups(from.clone());
        let lockups: Vec<LockupRecord> = env
            .storage()
            .instance()
            .get(&lockup_key)
            .expect("no lockups found");

        let current_time = env.ledger().timestamp();
        let mut active_lockups = Vec::new(&env);
        let mut unlocked_amount = 0i128;

        for lock in lockups.iter() {
            if current_time >= lock.unlock_time {
                unlocked_amount += lock.amount;
            } else {
                active_lockups.push_back(lock);
            }
        }

        if unlocked_amount == 0 {
            panic!("no tokens ready to unlock");
        }

        env.storage().instance().set(&lockup_key, &active_lockups);

        let balance = Self::balance(&env, from.clone());
        env.storage().instance().set(
            &DataKey::Balance(from.clone()),
            &(balance + unlocked_amount),
        );

        let total_locked: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalLockedSupply)
            .unwrap_or(0);
        env.storage().instance().set(
            &DataKey::TotalLockedSupply,
            &(total_locked - unlocked_amount),
        );

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "UNLOCK"),
            ),
            (from, unlocked_amount),
        );

        unlocked_amount
    }

    pub fn get_locked_balance(env: Env, addr: Address) -> i128 {
        let lockup_key = DataKey::Lockups(addr);
        let lockups: Vec<LockupRecord> = env
            .storage()
            .instance()
            .get(&lockup_key)
            .unwrap_or_else(|| Vec::new(&env));

        let mut total = 0i128;
        for lock in lockups.iter() {
            total += lock.amount;
        }
        total
    }

    pub fn get_total_locked_supply(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalLockedSupply)
            .unwrap_or(0)
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Token Governance
    // ---------------------------------------------------------------------------

    pub fn create_proposal(
        env: Env,
        proposer: Address,
        description: String,
        voting_duration: u64,
    ) -> u64 {
        proposer.require_auth();

        let balance = Self::balance(&env, proposer.clone());
        if balance < 1000 {
            panic!("insufficient balance to propose");
        }

        let mut counter: u64 = env
            .storage()
            .instance()
            .get(&DataKey::ProposalCounter)
            .unwrap_or(0);
        counter += 1;

        let proposal = Proposal {
            id: counter,
            proposer: proposer.clone(),
            description,
            votes_for: 0,
            votes_against: 0,
            end_time: env.ledger().timestamp() + voting_duration,
            executed: false,
            snapshot_ledger: env.ledger().sequence(),
        };

        env.storage()
            .instance()
            .set(&DataKey::Proposal(counter), &proposal);
        env.storage()
            .instance()
            .set(&DataKey::ProposalCounter, &counter);
        env.storage().instance().set(
            &DataKey::QuorumParticipation(counter),
            &(Self::total_supply(&env), 0i128),
        );

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "PROPOSAL_CREATE"),
            ),
            (counter, proposer),
        );

        counter
    }

    pub fn vote_on_proposal(env: Env, voter: Address, proposal_id: u64, support: bool) {
        voter.require_auth();

        // Flash loan protection: prevent same-sequence governance manipulation
        if FlashLoanGuard::check_and_set_sequence(&env, &voter) {
            panic!("flash loan detected: same-sequence governance vote");
        }

        let mut proposal: Proposal = env
            .storage()
            .instance()
            .get(&DataKey::Proposal(proposal_id))
            .expect("proposal not found");

        if env.ledger().timestamp() > proposal.end_time {
            panic!("voting ended");
        }

        let vote_key = DataKey::HasVoted(proposal_id, voter.clone());
        if env.storage().instance().has(&vote_key) {
            panic!("already voted");
        }

        // Snapshot lookup: power is read as of the proposal's creation ledger,
        // not live, so it can't be inflated by acquiring tokens or a
        // delegation after the proposal opened.
        // Composite power includes AX checkpoints + stake weight + escrow (#914).
        let checkpoint_power = Self::power_at(&env, &voter, proposal.snapshot_ledger);
        let voting_power = Self::composite_voting_power(&env, &voter, checkpoint_power);

        if voting_power <= 0 {
            panic!("no voting power");
        }

        if support {
            proposal.votes_for += voting_power;
        } else {
            proposal.votes_against += voting_power;
        }

        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);
        env.storage().instance().set(&vote_key, &true);
        let quorum_key = DataKey::QuorumParticipation(proposal_id);
        if let Some((supply, turnout)) =
            env.storage().instance().get::<_, (i128, i128)>(&quorum_key)
        {
            env.storage().instance().set(
                &quorum_key,
                &(supply, turnout.saturating_add(checkpoint_power.max(0))),
            );
        }

        let records_key = DataKey::VoteRecords(proposal_id);
        let mut records: Vec<VoteRecord> = env
            .storage()
            .instance()
            .get(&records_key)
            .unwrap_or_else(|| Vec::new(&env));
        records.push_back(VoteRecord {
            voter: voter.clone(),
            support,
            power: voting_power,
            ledger: env.ledger().sequence(),
        });
        env.storage().instance().set(&records_key, &records);

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "VOTE"),
            ),
            (proposal_id, voter, support, voting_power),
        );
    }

    /// Full history of individual votes cast on `proposal_id`, in the order
    /// they were cast.
    pub fn get_vote_records(env: Env, proposal_id: u64) -> Vec<VoteRecord> {
        env.storage()
            .instance()
            .get(&DataKey::VoteRecords(proposal_id))
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn get_proposal(env: Env, proposal_id: u64) -> Option<Proposal> {
        env.storage()
            .instance()
            .get(&DataKey::Proposal(proposal_id))
    }

    /// Minimum participation as a whole percentage. `0` disables enforcement.
    pub fn get_quorum_threshold(env: &Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::QuorumThreshold)
            .unwrap_or(0)
    }

    /// Current participation (rounded down) and the required percentage.
    pub fn get_proposal_quorum(env: Env, proposal_id: u64) -> (u32, u32) {
        let proposal = Self::get_proposal(env.clone(), proposal_id).expect("proposal not found");
        (
            governance::participation_percentage(&env, &proposal),
            Self::get_quorum_threshold(&env),
        )
    }

    /// Open an admin-authorized proposal for a specific quorum percentage.
    pub fn propose_quorum_threshold(
        env: Env,
        threshold: u32,
        voting_duration: u64,
    ) -> Result<u64, TokenError> {
        if threshold > 100 {
            return Err(TokenError::InvalidQuorumThreshold);
        }
        let admin = Self::get_admin(&env);
        let description = String::from_str(&env, "Update quorum_threshold");
        let proposal_id = Self::create_proposal(env.clone(), admin, description, voting_duration);
        env.storage()
            .instance()
            .set(&DataKey::QuorumThresholdProposal(proposal_id), &threshold);
        Ok(proposal_id)
    }

    /// Apply the percentage approved by a completed vote under the current quorum.
    pub fn set_quorum_via_governance(env: Env, proposal_id: u64) -> Result<u32, TokenError> {
        let threshold: u32 = env
            .storage()
            .instance()
            .get(&DataKey::QuorumThresholdProposal(proposal_id))
            .expect("not a quorum threshold proposal");
        let mut proposal = governance::validate_execution(&env, proposal_id, true)?;
        proposal.executed = true;
        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);
        env.storage()
            .instance()
            .set(&DataKey::QuorumThreshold, &threshold);
        env.events()
            .publish((symbol_short!("QUORUM"), proposal_id), threshold);
        Ok(threshold)
    }

    /// Set the grace period before passed unexecuted proposals can be expired
    ///
    /// # Arguments
    /// * `grace_period` - Grace period duration in seconds (default 7 days = 604,800s)
    pub fn set_proposal_grace_period(env: Env, grace_period: u64) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&DataKey::ProposalGracePeriod, &grace_period);
    }

    /// Get the configured proposal grace period (defaults to 7 days = 604,800s)
    pub fn get_proposal_grace_period(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::ProposalGracePeriod)
            .unwrap_or(7 * 24 * 60 * 60)
    }

    /// Admin approves an execution target contract address
    pub fn approve_execution_target(env: Env, target: Address) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&DataKey::ApprovedExecutionTarget(target), &true);
    }

    /// Check if a contract address is an approved execution target
    pub fn is_execution_target_approved(env: Env, target: Address) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::ApprovedExecutionTarget(target))
            .unwrap_or(false)
    }

    /// Expire a proposal and clean it up from storage.
    ///
    /// - Rejected proposals (`votes_for <= votes_against`) can be expired immediately after `end_time`.
    /// - Passed unexecuted proposals can only be expired after `end_time + grace_period`.
    /// - Executed proposals can be expired/cleaned up immediately after `end_time`.
    /// Callable by anyone.
    pub fn expire_proposal(env: Env, proposal_id: u64) {
        let proposal: Proposal = env
            .storage()
            .instance()
            .get(&DataKey::Proposal(proposal_id))
            .expect("proposal not found");

        let now = env.ledger().timestamp();
        if now < proposal.end_time {
            panic!("voting period not ended");
        }

        let is_rejected = proposal.votes_for <= proposal.votes_against;
        if !is_rejected && !proposal.executed {
            let grace_period = Self::get_proposal_grace_period(env.clone());
            if now < proposal.end_time + grace_period {
                panic!("proposal within grace period");
            }
        }

        env.storage()
            .instance()
            .remove(&DataKey::Proposal(proposal_id));
        env.storage()
            .instance()
            .remove(&DataKey::QuorumParticipation(proposal_id));
        env.storage()
            .instance()
            .remove(&DataKey::QuorumThresholdProposal(proposal_id));

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "PROPOSAL_EXPIRED"),
            ),
            proposal_id,
        );
    }

    /// General execution hook for passed proposals
    ///
    /// Marks the proposal as executed and emits the general execution event with calldata.
    pub fn execute_proposal(env: Env, proposal_id: u64, calldata: Bytes) -> Result<(), TokenError> {
        let mut proposal = governance::validate_execution(&env, proposal_id, false)?;
        proposal.executed = true;
        env.storage()
            .instance()
            .set(&DataKey::Proposal(proposal_id), &proposal);

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "PROPOSAL_EXECUTED"),
            ),
            (proposal_id, calldata),
        );
        Ok(())
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Vote Delegation
    // ---------------------------------------------------------------------------

    /// Delegate voting power (own balance + locked balance) to another address.
    /// Re-delegating simply moves the delegation from the old delegatee to the
    /// new one. Self-delegation is blocked since holding your own power
    /// directly already achieves the same effect.
    pub fn delegate(env: Env, delegator: Address, delegatee: Address) {
        delegator.require_auth();

        if delegator == delegatee {
            panic!("cannot delegate to self");
        }

        let current_time = env.ledger().timestamp();
        let previous = Self::get_delegate(env.clone(), delegator.clone());

        let power = Self::balance(&env, delegator.clone())
            + Self::get_locked_balance(env.clone(), delegator.clone());

        if let Some(previous_delegatee) = previous {
            if previous_delegatee == delegatee {
                panic!("already delegated to this address");
            }
            Self::remove_delegator(&env, &previous_delegatee, &delegator);
            Self::checkpoint_add(&env, &previous_delegatee, -power);
        } else {
            Self::checkpoint_add(&env, &delegator, -power);
        }

        env.storage()
            .instance()
            .set(&DataKey::Delegate(delegator.clone()), &delegatee);
        Self::add_delegator(&env, &delegatee, &delegator);
        Self::checkpoint_add(&env, &delegatee, power);

        let mut history = Self::get_delegation_history(env.clone(), delegator.clone());
        history.push_back(DelegationRecord {
            delegatee: delegatee.clone(),
            timestamp: current_time,
            revoked: false,
        });
        env.storage()
            .instance()
            .set(&DataKey::DelegationHistory(delegator.clone()), &history);

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "DELEGATE"),
            ),
            (delegator, delegatee),
        );
    }

    /// Revoke an active delegation, returning voting power to the delegator.
    pub fn revoke_delegation(env: Env, delegator: Address) {
        delegator.require_auth();

        let delegatee =
            Self::get_delegate(env.clone(), delegator.clone()).expect("no active delegation found");

        let power = Self::balance(&env, delegator.clone())
            + Self::get_locked_balance(env.clone(), delegator.clone());

        Self::remove_delegator(&env, &delegatee, &delegator);
        env.storage()
            .instance()
            .remove(&DataKey::Delegate(delegator.clone()));
        Self::checkpoint_add(&env, &delegatee, -power);
        Self::checkpoint_add(&env, &delegator, power);

        let mut history = Self::get_delegation_history(env.clone(), delegator.clone());
        history.push_back(DelegationRecord {
            delegatee: delegatee.clone(),
            timestamp: env.ledger().timestamp(),
            revoked: true,
        });
        env.storage()
            .instance()
            .set(&DataKey::DelegationHistory(delegator.clone()), &history);

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "DELEGATION_REVOKE"),
            ),
            (delegator, delegatee),
        );
    }

    /// The address `delegator` currently delegates to, if any.
    pub fn get_delegate(env: Env, delegator: Address) -> Option<Address> {
        env.storage().instance().get(&DataKey::Delegate(delegator))
    }

    /// Addresses that currently delegate their voting power to `delegatee`.
    pub fn get_delegators(env: Env, delegatee: Address) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::Delegators(delegatee))
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Full history of delegation/revocation events for `delegator`.
    pub fn get_delegation_history(env: Env, delegator: Address) -> Vec<DelegationRecord> {
        env.storage()
            .instance()
            .get(&DataKey::DelegationHistory(delegator))
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Current effective voting power for `address`: their own balance +
    /// locked balance (zero if they've delegated it away) plus the raw power
    /// of every address currently delegating to them. Backed by the same
    /// voting-power checkpoints `get_voting_power_at` reads, so it's always
    /// consistent with a snapshot taken "now".
    pub fn get_voting_power(env: Env, address: Address) -> i128 {
        Self::power_at(&env, &address, env.ledger().sequence())
    }

    /// Effective voting power for `address` as of a past ledger sequence
    /// (the Soroban analog of a block number). Used by `vote_on_proposal` so
    /// votes are weighted by power held at proposal-creation time rather
    /// than whatever the caller holds right now.
    pub fn get_voting_power_at(env: Env, address: Address, ledger_seq: u32) -> i128 {
        Self::power_at(&env, &address, ledger_seq)
    }

    /// The address whose checkpoint currently represents `address`'s voting
    /// power: `address` itself, unless it has delegated away, in which case
    /// it's the delegatee.
    /// Move `amount` between balances with checkpoint and transfer-event
    /// bookkeeping, but without `transfer`'s auth / pause / flash-loan
    /// checks — callers must have done those (used by `process_fee`).
    fn move_balance(env: &Env, from: &Address, to: &Address, amount: i128) {
        let from_balance = Self::balance(env, from.clone());
        if from_balance < amount {
            panic!("insufficient balance");
        }
        env.storage()
            .instance()
            .set(&DataKey::Balance(from.clone()), &(from_balance - amount));
        let to_balance = Self::balance(env, to.clone());
        env.storage()
            .instance()
            .set(&DataKey::Balance(to.clone()), &(to_balance + amount));

        Self::checkpoint_add(env, &Self::voting_power_holder(env, from), -amount);
        Self::checkpoint_add(env, &Self::voting_power_holder(env, to), amount);

        events::emit_transfer(env, from, to, amount);
    }

    fn voting_power_holder(env: &Env, address: &Address) -> Address {
        Self::get_delegate(env.clone(), address.clone()).unwrap_or_else(|| address.clone())
    }

    /// Record a change of `delta` to `address`'s voting power as of the
    /// current ledger, appending a new checkpoint (or updating the current
    /// ledger's checkpoint if one was already written this ledger).
    fn checkpoint_add(env: &Env, address: &Address, delta: i128) {
        let key = DataKey::Checkpoints(address.clone());
        let mut checkpoints: Vec<VotingCheckpoint> = env
            .storage()
            .instance()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));

        let current_ledger = env.ledger().sequence();
        let previous_power = checkpoints.last().map(|c| c.power).unwrap_or(0);
        let new_power = previous_power + delta;

        match checkpoints.last() {
            Some(last) if last.ledger == current_ledger => {
                let last_index = checkpoints.len() - 1;
                checkpoints.set(
                    last_index,
                    VotingCheckpoint {
                        ledger: current_ledger,
                        power: new_power,
                    },
                );
            }
            _ => {
                checkpoints.push_back(VotingCheckpoint {
                    ledger: current_ledger,
                    power: new_power,
                });
            }
        }

        env.storage().instance().set(&key, &checkpoints);
    }

    /// Binary search `address`'s checkpoint history for the power in effect
    /// at `ledger_seq` (the last checkpoint at or before it, 0 if none).
    fn power_at(env: &Env, address: &Address, ledger_seq: u32) -> i128 {
        let checkpoints: Vec<VotingCheckpoint> = env
            .storage()
            .instance()
            .get(&DataKey::Checkpoints(address.clone()))
            .unwrap_or_else(|| Vec::new(env));

        if checkpoints.is_empty() {
            return 0;
        }

        let mut low: u32 = 0;
        let mut high: u32 = checkpoints.len();
        while low < high {
            let mid = low + (high - low) / 2;
            let checkpoint = checkpoints.get(mid).unwrap();
            if checkpoint.ledger <= ledger_seq {
                low = mid + 1;
            } else {
                high = mid;
            }
        }

        if low == 0 {
            0
        } else {
            checkpoints.get(low - 1).unwrap().power
        }
    }

    fn add_delegator(env: &Env, delegatee: &Address, delegator: &Address) {
        let key = DataKey::Delegators(delegatee.clone());
        let mut delegators: Vec<Address> = env
            .storage()
            .instance()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));
        delegators.push_back(delegator.clone());
        env.storage().instance().set(&key, &delegators);
    }

    fn remove_delegator(env: &Env, delegatee: &Address, delegator: &Address) {
        let key = DataKey::Delegators(delegatee.clone());
        let delegators: Vec<Address> = env
            .storage()
            .instance()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));
        let mut remaining = Vec::new(env);
        for existing in delegators.iter() {
            if existing != *delegator {
                remaining.push_back(existing);
            }
        }
        env.storage().instance().set(&key, &remaining);
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Buyback and Burn
    // ---------------------------------------------------------------------------

    pub fn deposit_revenue(env: Env, from: Address, amount: i128) {
        from.require_auth();
        if amount <= 0 {
            panic!("amount must be positive");
        }

        let balance = Self::balance(&env, from.clone());
        if balance < amount {
            panic!("insufficient balance");
        }

        env.storage()
            .instance()
            .set(&DataKey::Balance(from.clone()), &(balance - amount));

        let pool: i128 = env
            .storage()
            .instance()
            .get(&DataKey::RevenuePoolBalance)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&DataKey::RevenuePoolBalance, &(pool + amount));

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "REVENUE_DEPOSIT"),
            ),
            (from, amount),
        );
    }

    pub fn configure_buyback(env: Env, amount: i128, interval: u64) {
        Self::require_admin(&env);
        if amount <= 0 || interval == 0 {
            panic!("invalid configuration");
        }

        let schedule = BuybackSchedule {
            burn_amount_per_interval: amount,
            interval_seconds: interval,
            next_burn_time: env.ledger().timestamp() + interval,
        };
        env.storage()
            .instance()
            .set(&DataKey::BuybackSchedule, &schedule);
    }

    pub fn execute_buyback_and_burn(env: Env) -> i128 {
        let mut schedule: BuybackSchedule = env
            .storage()
            .instance()
            .get(&DataKey::BuybackSchedule)
            .expect("no schedule configured");
        let current_time = env.ledger().timestamp();

        if current_time < schedule.next_burn_time {
            panic!("too early for next burn");
        }

        let pool: i128 = env
            .storage()
            .instance()
            .get(&DataKey::RevenuePoolBalance)
            .unwrap_or(0);
        let amount_to_burn = if pool < schedule.burn_amount_per_interval {
            pool
        } else {
            schedule.burn_amount_per_interval
        };

        if amount_to_burn <= 0 {
            panic!("no revenue to burn");
        }

        env.storage()
            .instance()
            .set(&DataKey::RevenuePoolBalance, &(pool - amount_to_burn));

        let current_supply = Self::total_supply(&env);
        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &(current_supply - amount_to_burn));

        let total_burned: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalBurned)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&DataKey::TotalBurned, &(total_burned + amount_to_burn));

        let metrics = BurnMetrics {
            total_burned: total_burned + amount_to_burn,
            last_burn_time: current_time,
            last_burn_amount: amount_to_burn,
        };
        env.storage()
            .instance()
            .set(&DataKey::BurnMetrics, &metrics);

        schedule.next_burn_time = current_time + schedule.interval_seconds;
        env.storage()
            .instance()
            .set(&DataKey::BuybackSchedule, &schedule);

        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "BUYBACK_BURN"),
            ),
            (amount_to_burn, current_time),
        );

        amount_to_burn
    }

    pub fn get_burn_metrics(env: Env) -> Option<BurnMetrics> {
        env.storage().instance().get(&DataKey::BurnMetrics)
    }

    // ---------------------------------------------------------------------------
    // Advanced Features: Stake-Weighted Governance (#914)
    // ---------------------------------------------------------------------------

    /// Register the StakingManager contract address so voting power includes
    /// staked AX (governance weight) and voting-escrow locked AX (#914).
    /// Admin-only. Call this once after both contracts are deployed.
    pub fn set_staking_contract(env: Env, staking_contract: Address) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&DataKey::StakingContract, &staking_contract);
        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "STAKING_CONTRACT_SET"),
            ),
            staking_contract,
        );
    }

    /// Return the configured StakingManager address, or `None` if not set.
    pub fn get_staking_contract(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::StakingContract)
    }

    /// Enable or disable quadratic voting (#914: quadratic voting option).
    /// When enabled, each voter's effective power = floor(sqrt(raw_power)).
    /// Admin-only — should be set via a passed governance proposal in production.
    pub fn set_quadratic_voting(env: Env, enabled: bool) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&DataKey::QuadraticVoting, &enabled);
        env.events().publish(
            (
                Symbol::new(&env, "ArenaXToken_v1"),
                Symbol::new(&env, "QUADRATIC_VOTING_SET"),
            ),
            enabled,
        );
    }

    /// Whether quadratic voting is currently active.
    pub fn get_quadratic_voting(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::QuadraticVoting)
            .unwrap_or(false)
    }

    /// Full composite voting power for `address` at `ledger_seq` (#914).
    ///
    /// Combines three sources — each snapshotted or read at proposal-creation
    /// time to prevent post-proposal manipulation:
    ///
    /// 1. **Token checkpoint power** — the voter's AX balance + delegated AX
    ///    at `ledger_seq` (existing checkpoint mechanism, unchanged).
    /// 2. **Governance weight** — tier-weighted staked AX from
    ///    `StakingManager::get_governance_weight` (live read; staking manager
    ///    snapshots are not yet implemented, so we take the live value).
    /// 3. **Voting-escrow weight** — time-lock boosted AX from
    ///    `StakingManager::get_voting_weight` (live read).
    ///
    /// If no staking contract is configured, only source 1 is used.
    ///
    /// When quadratic voting is enabled the *sum* is square-rooted before
    /// being returned, so whales cannot dominate linearly (#914).
    pub fn get_total_voting_power_at(env: Env, address: Address, ledger_seq: u32) -> i128 {
        let checkpoint_power = Self::power_at(&env, &address, ledger_seq);
        Self::composite_voting_power(&env, &address, checkpoint_power)
    }

    // ---------------------------------------------------------------------------
    // Internal Helpers
    // ---------------------------------------------------------------------------

    // ---------------------------------------------------------------------------
    // Composite Voting Power (#914)
    // ---------------------------------------------------------------------------

    /// Compute the full stake-weighted voting power for `address` at
    /// `ledger_seq`.
    ///
    /// Sources:
    /// 1. AX token checkpoint (snapshot — anti-flash-loan).
    /// 2. Staking governance weight (live cross-contract call to StakingManager).
    /// 3. Voting-escrow weight (live cross-contract call to StakingManager).
    ///
    /// Sources 2 & 3 are live because the staking-manager contract does not
    /// maintain block-level checkpoints yet; using live values is safe because
    /// the flash-loan guard already blocks same-ledger vote manipulation.
    ///
    /// When quadratic voting is on, the sum is square-rooted (#914).
    /// When delegation is active the checkpoint power already includes the
    /// delegated amount; stake power is always per-voter (delegating AX
    /// tokens doesn't move them out of the staking contract).
    fn composite_voting_power(env: &Env, address: &Address, checkpoint_power: i128) -> i128 {
        // 2 & 3. Stake power — cross-contract call if staking contract is set
        let stake_power: i128 = if let Some(staking_addr) = env
            .storage()
            .instance()
            .get::<DataKey, Address>(&DataKey::StakingContract)
        {
            let client = staking_client::StakingClient::new(env, &staking_addr);
            // governance_weight = tier-weighted reward stake
            let gov = client.get_governance_weight(address);
            // voting_weight = time-lock escrow weight
            let escrow = client.get_voting_weight(address);
            gov.saturating_add(escrow)
        } else {
            0
        };

        let raw_power = checkpoint_power.saturating_add(stake_power);

        // Apply quadratic voting if enabled (#914: quadratic voting option)
        let quadratic: bool = env
            .storage()
            .instance()
            .get(&DataKey::QuadraticVoting)
            .unwrap_or(false);

        if quadratic && raw_power > 0 {
            Self::isqrt(raw_power)
        } else {
            raw_power
        }
    }

    /// Integer square root (floor) for quadratic voting (#914).
    /// Uses Newton's method — O(log n) iterations, no floating point.
    fn isqrt(n: i128) -> i128 {
        if n < 0 {
            return 0;
        }
        if n == 0 {
            return 0;
        }
        let mut x = n;
        let mut y = (x + 1) / 2;
        while y < x {
            x = y;
            y = (x + n / x) / 2;
        }
        x
    }

    fn store_vesting_schedule(
        env: &Env,
        beneficiary: Address,
        total_amount: i128,
        start_time: u64,
        cliff_duration: u64,
        duration: u64,
    ) {
        if total_amount <= 0 {
            panic!("amount must be positive");
        }
        if duration == 0 {
            panic!("duration must be positive");
        }

        let schedule = VestingSchedule {
            beneficiary: beneficiary.clone(),
            start_time,
            cliff_duration,
            duration,
            total_amount,
            amount_claimed: 0,
            revoked: false,
        };
        env.storage()
            .instance()
            .set(&DataKey::Vesting(beneficiary.clone()), &schedule);

        env.events().publish(
            (
                Symbol::new(env, "ArenaXToken_v1"),
                Symbol::new(env, "VESTING_CREATE"),
            ),
            (beneficiary, total_amount),
        );
    }

    fn vested_amount(env: &Env, schedule: &VestingSchedule) -> i128 {
        let current_time = env.ledger().timestamp();
        if current_time < schedule.start_time + schedule.cliff_duration {
            return 0;
        }

        let elapsed = current_time.saturating_sub(schedule.start_time);
        if elapsed >= schedule.duration {
            schedule.total_amount
        } else {
            schedule.total_amount * (elapsed as i128) / (schedule.duration as i128)
        }
    }

    // ── Upgrade & Migration (#1064) ──────────────────────────────────────────

    pub fn schedule_upgrade(
        env: &Env,
        new_wasm_hash: soroban_sdk::BytesN<32>,
        min_compatible_schema: u32,
        delay_seconds: Option<u64>,
    ) {
        Self::require_admin(env);
        let now = env.ledger().timestamp();
        let delay = delay_seconds.unwrap_or(86_400);
        let scheduled = ScheduledUpgrade {
            new_wasm_hash,
            min_compatible_schema,
            scheduled_at: now,
            executable_at: now + delay,
        };
        env.storage()
            .instance()
            .set(&DataKey::ScheduledUpgrade, &scheduled);
    }

    pub fn upgrade(env: &Env, new_wasm_hash: soroban_sdk::BytesN<32>) {
        Self::require_admin(env);
        let scheduled: ScheduledUpgrade = env
            .storage()
            .instance()
            .get(&DataKey::ScheduledUpgrade)
            .expect("no scheduled upgrade");

        if scheduled.new_wasm_hash != new_wasm_hash {
            panic!("wasm hash does not match scheduled upgrade");
        }

        let now = env.ledger().timestamp();
        if now < scheduled.executable_at {
            panic!("timelock not elapsed");
        }

        let current_schema: u32 = env
            .storage()
            .instance()
            .get(&DataKey::StorageSchemaVersion)
            .unwrap_or(1);

        if current_schema < scheduled.min_compatible_schema {
            panic!("incompatible schema");
        }

        let current_hash = env
            .storage()
            .instance()
            .get(&DataKey::PreviousWasmHash)
            .unwrap_or_else(|| soroban_sdk::BytesN::from_array(env, &[0u8; 32]));
        env.storage()
            .instance()
            .set(&DataKey::PreviousWasmHash, &current_hash);

        env.deployer().update_current_contract_wasm(new_wasm_hash);

        if !Self::post_upgrade_check(env) {
            Self::rollback_upgrade(env);
            panic!("post upgrade check failed, reverted");
        }

        env.storage().instance().remove(&DataKey::ScheduledUpgrade);
    }

    pub fn rollback_upgrade(env: &Env) {
        Self::require_admin(env);
        let prev_hash: soroban_sdk::BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::PreviousWasmHash)
            .expect("no prior version for rollback");
        env.deployer().update_current_contract_wasm(prev_hash);
    }

    pub fn post_upgrade_check(_env: &Env) -> bool {
        true
    }

    pub fn get_storage_schema_version(env: &Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::StorageSchemaVersion)
            .unwrap_or(1)
    }

    pub fn set_storage_schema_version(env: &Env, version: u32) {
        Self::require_admin(env);
        env.storage()
            .instance()
            .set(&DataKey::StorageSchemaVersion, &version);
    }

    fn has_admin(env: &Env) -> bool {
        env.storage()
            .instance()
            .get::<DataKey, Address>(&DataKey::Admin)
            .is_some()
    }

    fn require_admin(env: &Env) {
        let admin = Self::get_admin(env);
        admin.require_auth();
    }
}

#[cfg(test)]
mod test;
