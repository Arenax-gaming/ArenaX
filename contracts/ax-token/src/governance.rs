use soroban_sdk::{Env, Symbol, U256};

use super::{AxToken, DataKey, Proposal, TokenError};

pub(super) fn participation_percentage(env: &Env, proposal: &Proposal) -> u32 {
    let (supply, turnout) = env
        .storage()
        .instance()
        .get::<_, (i128, i128)>(&DataKey::QuorumParticipation(proposal.id))
        .unwrap_or_else(|| {
            // Proposals opened before quorum tracking have vote records but no supply snapshot.
            let turnout = AxToken::get_vote_records(env.clone(), proposal.id)
                .iter()
                .fold(0i128, |total, vote| {
                    let power = AxToken::power_at(env, &vote.voter, proposal.snapshot_ledger);
                    total.saturating_add(power.max(0))
                });
            (AxToken::total_supply(env), turnout)
        });
    if supply <= 0 {
        return 0;
    }
    U256::from_u128(env, turnout.min(supply) as u128)
        .mul(&U256::from_u32(env, 100))
        .div(&U256::from_u128(env, supply as u128))
        .to_u128()
        .unwrap() as u32
}

#[allow(deprecated)]
pub(super) fn validate_execution(
    env: &Env,
    proposal_id: u64,
    quorum_update: bool,
) -> Result<Proposal, TokenError> {
    let proposal = AxToken::get_proposal(env.clone(), proposal_id).expect("proposal not found");
    if env.ledger().timestamp() <= proposal.end_time {
        panic!("voting period not ended");
    }
    if !quorum_update
        && env
            .storage()
            .instance()
            .has(&DataKey::QuorumThresholdProposal(proposal_id))
    {
        panic!("quorum threshold proposal requires quorum execution");
    }
    let required = AxToken::get_quorum_threshold(env);
    if required != 0 {
        let current = participation_percentage(env, &proposal);
        if current < required {
            // Soroban contract errors carry a code. The failed event supplies the percentages.
            env.events().publish(
                (Symbol::new(env, "quorum_not_reached"), proposal_id),
                (current, required),
            );
            return Err(TokenError::QuorumNotReached);
        }
    }
    if proposal.votes_for <= proposal.votes_against {
        panic!("proposal did not pass");
    }
    if proposal.executed {
        panic!("proposal already executed");
    }
    Ok(proposal)
}
