use soroban_sdk::{contractevent, contracttype, token, Address, Env, Vec};

use crate::{DataKey, StakingManager};

// Bound storage and claim costs even when a user checkpoints on every ledger.
const MAX_ACTIVE_ALLOCATIONS: u32 = 32;

/// Ledger offsets from the claim or unstake that creates the allocation.
/// The default cliff is 17,280 ledgers and full vesting takes 120,960 ledgers.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VestingSchedule {
    pub cliff_ledgers: u32,
    pub total_ledgers: u32,
}

impl Default for VestingSchedule {
    fn default() -> Self {
        Self {
            cliff_ledgers: 17_280,
            total_ledgers: 120_960,
        }
    }
}

#[contracttype]
#[derive(Clone)]
struct RewardAllocation {
    amount: i128,
    start_ledger: u32,
    vesting_schedule: VestingSchedule,
    vested: i128,
}

impl RewardAllocation {
    fn vested_at(&self, ledger: u32) -> i128 {
        let elapsed = ledger.saturating_sub(self.start_ledger);
        if elapsed >= self.vesting_schedule.total_ledgers {
            return self.amount;
        }

        let linear_elapsed =
            i128::from(elapsed.saturating_sub(self.vesting_schedule.cliff_ledgers));
        let duration =
            i128::from(self.vesting_schedule.total_ledgers - self.vesting_schedule.cliff_ledgers);
        // Divide first so the multiplication fits even for the largest token amount.
        (self.amount / duration) * linear_elapsed
            + (self.amount % duration) * linear_elapsed / duration
    }
}

#[contracttype]
#[derive(Clone)]
struct RewardEscrow {
    allocations: Vec<RewardAllocation>,
    available: i128,
    // Accruals are carried forward until there is space to start another schedule.
    unallocated: i128,
}

#[contractevent(topics = ["rewards_vested"])]
pub struct RewardsVested {
    #[topic]
    pub user: Address,
    pub pool_id: Option<u32>,
    pub released: i128,
    pub remaining_locked: i128,
}

pub(crate) fn pending(env: &Env, user: Address, pool_id: Option<u32>) -> i128 {
    let key = DataKey::RewardEscrow(user, pool_id);
    env.storage()
        .persistent()
        .get::<_, RewardEscrow>(&key)
        .map_or(0, |escrow| {
            escrow.available
                + escrow.unallocated
                + escrow
                    .allocations
                    .iter()
                    .map(|a| a.amount - a.vested)
                    .sum::<i128>()
        })
}

pub(crate) fn release(env: &Env, user: &Address, pool_id: Option<u32>, accrued: i128) -> i128 {
    let key = DataKey::RewardEscrow(user.clone(), pool_id);
    let storage = env.storage().persistent();
    let mut escrow = match storage.get::<_, RewardEscrow>(&key) {
        Some(escrow) => escrow,
        None if accrued > 0 => RewardEscrow {
            allocations: Vec::new(env),
            available: 0,
            unallocated: 0,
        },
        None => return 0,
    };

    let ledger = env.ledger().sequence();
    let mut active = Vec::new(env);
    let mut locked = 0;
    for mut allocation in escrow.allocations.iter() {
        let vested = allocation.vested_at(ledger);
        escrow.available += vested - allocation.vested;
        allocation.vested = vested;
        if vested < allocation.amount {
            locked += allocation.amount - vested;
            active.push_back(allocation);
        }
    }

    escrow.unallocated += accrued;
    locked += escrow.unallocated;
    if escrow.unallocated > 0 && active.len() < MAX_ACTIVE_ALLOCATIONS {
        let vesting_schedule = env
            .storage()
            .instance()
            .get(&DataKey::RewardVestingSchedule)
            .unwrap_or_default();
        active.push_back(RewardAllocation {
            amount: escrow.unallocated,
            start_ledger: ledger,
            vesting_schedule,
            vested: 0,
        });
        escrow.unallocated = 0;
    }
    escrow.allocations = active;

    let reserve = StakingManager::reward_pool_balance(env.clone());
    let payout = escrow.available.min(reserve);
    escrow.available -= payout;
    if locked == 0 && escrow.available == 0 {
        storage.remove(&key);
    } else {
        storage.set(&key, &escrow);
    }

    if payout > 0 {
        env.storage()
            .instance()
            .set(&DataKey::RewardPool, &(reserve - payout));
        let ax_token = StakingManager::get_ax_token(env.clone());
        token::Client::new(env, &ax_token).transfer(&env.current_contract_address(), user, &payout);
        RewardsVested {
            user: user.clone(),
            pool_id,
            released: payout,
            remaining_locked: locked,
        }
        .publish(env);
    }
    payout
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{flexible_rewards::SECS_PER_YEAR, StakingManagerClient};
    use soroban_sdk::{
        testutils::{Address as _, Events as _, Ledger as _},
        Map, Symbol, TryFromVal, Val,
    };

    #[test]
    fn large_allocations_vest_without_intermediate_overflow() {
        let allocation = RewardAllocation {
            amount: i128::MAX,
            start_ledger: 100,
            vesting_schedule: VestingSchedule {
                cliff_ledgers: 2,
                total_ledgers: 6,
            },
            vested: 0,
        };
        assert_eq!(allocation.vested_at(102), 0);
        assert_eq!(allocation.vested_at(104), i128::MAX / 2);
        assert_eq!(allocation.vested_at(106), i128::MAX);
    }

    #[test]
    fn releases_by_ledger_after_unstaking_and_reserve_refill() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let user = Address::generate(&env);
        let ax = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let staking = env.register(StakingManager, ());
        let client = StakingManagerClient::new(&env, &staking);
        client.initialize(&admin, &ax);
        let asset = token::StellarAssetClient::new(&env, &ax);
        let token = token::Client::new(&env, &ax);
        asset.mint(&user, &1009);
        asset.mint(&admin, &121);
        client.fund_reward_pool(&admin, &40);
        assert!(client
            .try_set_reward_vesting(&VestingSchedule {
                cliff_ledgers: 10,
                total_ledgers: 10,
            })
            .is_err());
        client.set_reward_vesting(&VestingSchedule {
            cliff_ledgers: 10,
            total_ledgers: 18,
        });
        client.stake_for_rewards(&user, &1009);

        env.ledger().set_timestamp(SECS_PER_YEAR);
        env.ledger().set_sequence_number(100);
        assert_eq!(client.claim_rewards(&user), 0);
        env.ledger().set_sequence_number(109);
        client.unstake_rewards(&user);
        assert_eq!(token.balance(&user), 1009);
        assert!(client.get_reward_stake(&user).is_none());
        env.ledger().set_sequence_number(110);
        assert_eq!(client.claim_rewards(&user), 0);

        env.ledger().set_sequence_number(112);
        assert_eq!(client.claim_rewards(&user), 30);
        let (_, _, data) = env
            .events()
            .all()
            .iter()
            .find(|(contract, topics, _)| {
                contract == &staking
                    && Symbol::try_from_val(&env, &topics.get_unchecked(0)).ok()
                        == Some(Symbol::new(&env, "rewards_vested"))
            })
            .unwrap();
        let data = Map::<Symbol, Val>::try_from_val(&env, &data).unwrap();
        let released = data.get(Symbol::new(&env, "released")).unwrap();
        let remaining_locked = data.get(Symbol::new(&env, "remaining_locked")).unwrap();
        assert_eq!(i128::try_from_val(&env, &released).unwrap(), 30);
        assert_eq!(i128::try_from_val(&env, &remaining_locked).unwrap(), 91);
        assert_eq!(client.claim_rewards(&user), 0);

        env.ledger().set_sequence_number(114);
        assert_eq!(client.claim_rewards(&user), 10);
        assert_eq!(client.pending_rewards(&user), 81);
        client.fund_reward_pool(&admin, &81);
        env.ledger().set_sequence_number(118);
        assert_eq!(client.claim_rewards(&user), 81);
        assert_eq!(client.pending_rewards(&user), 0);
        assert_eq!(token.balance(&user), 1130);
    }

    #[test]
    fn flexible_allocations_keep_their_original_schedules() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let user = Address::generate(&env);
        let ax = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let staking = env.register(StakingManager, ());
        let client = StakingManagerClient::new(&env, &staking);
        client.initialize(&admin, &ax);
        let asset = token::StellarAssetClient::new(&env, &ax);
        asset.mint(&user, &1000);
        asset.mint(&admin, &200);
        client.fund_reward_pool(&admin, &200);
        let pool = client.create_reward_pool(&1000, &0, &0);
        client.set_reward_vesting(&VestingSchedule {
            cliff_ledgers: 2,
            total_ledgers: 6,
        });
        client.stake_flexible(&user, &pool, &1000);

        env.ledger().set_timestamp(SECS_PER_YEAR);
        env.ledger().set_sequence_number(100);
        assert_eq!(client.claim_flexible_rewards(&user, &pool), 0);
        client.set_reward_vesting(&VestingSchedule {
            cliff_ledgers: 3,
            total_ledgers: 9,
        });
        env.ledger().set_timestamp(2 * SECS_PER_YEAR);
        env.ledger().set_sequence_number(104);
        client.unstake_flexible(&user, &pool);
        assert_eq!(client.pending_flexible_rewards(&user, &pool), 150);

        env.ledger().set_sequence_number(106);
        assert_eq!(client.claim_flexible_rewards(&user, &pool), 50);
        env.ledger().set_sequence_number(110);
        assert_eq!(client.claim_flexible_rewards(&user, &pool), 50);
        env.ledger().set_sequence_number(113);
        assert_eq!(client.claim_flexible_rewards(&user, &pool), 50);
        assert_eq!(client.pending_flexible_rewards(&user, &pool), 0);
    }
}
