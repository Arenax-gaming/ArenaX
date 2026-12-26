#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, BytesN, Env, Vec,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MatchOutcome {
    pub match_id: BytesN<32>,
    pub winner: Address,
    pub score_a: i64,
    pub score_b: i64,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EvidenceEntry {
    pub submitter: Address,
    pub file_hash: BytesN<32>,
    pub anchored_at: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    Unauthorized = 1,
    EvidenceAlreadyAnchored = 2,
    OracleNotSet = 3,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Outcome(BytesN<32>),
    Oracle,
    Evidence(u64, Address),
    EvidenceSubmitters(u64),
}

#[contract]
pub struct MatchOutcomeContract;

#[contractimpl]
impl MatchOutcomeContract {
    pub fn set_oracle(env: Env, oracle: Address) {
        oracle.require_auth();
        env.storage().instance().set(&DataKey::Oracle, &oracle);
    }

    pub fn get_oracle(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::Oracle)
    }

    pub fn log_outcome(
        env: Env,
        match_id: BytesN<32>,
        winner: Address,
        score_a: i64,
        score_b: i64,
    ) -> MatchOutcome {
        let key = DataKey::Outcome(match_id.clone());
        if env.storage().instance().has(&key) {
            return env.storage().instance().get(&key).unwrap();
        }

        let outcome = MatchOutcome {
            match_id,
            winner,
            score_a,
            score_b,
            timestamp: env.ledger().timestamp(),
        };
        env.storage().instance().set(&key, &outcome);
        outcome
    }

    pub fn get_outcome(env: Env, match_id: BytesN<32>) -> Option<MatchOutcome> {
        env.storage().instance().get(&DataKey::Outcome(match_id))
    }

    /// Anchor an off-chain dispute evidence hash on-chain.
    /// Callable only by the configured dispute oracle.
    pub fn anchor_evidence(
        env: Env,
        caller: Address,
        dispute_id: u64,
        submitter: Address,
        file_hash: BytesN<32>,
    ) -> Result<EvidenceEntry, Error> {
        caller.require_auth();

        let oracle: Address = env
            .storage()
            .instance()
            .get(&DataKey::Oracle)
            .ok_or(Error::OracleNotSet)?;

        if caller != oracle {
            return Err(Error::Unauthorized);
        }

        let evidence_key = DataKey::Evidence(dispute_id, submitter.clone());
        if env.storage().persistent().has(&evidence_key) {
            return Err(Error::EvidenceAlreadyAnchored);
        }

        let entry = EvidenceEntry {
            submitter: submitter.clone(),
            file_hash: file_hash.clone(),
            anchored_at: env.ledger().timestamp(),
        };

        env.storage().persistent().set(&evidence_key, &entry);

        let submitters_key = DataKey::EvidenceSubmitters(dispute_id);
        let mut submitters: Vec<Address> = env
            .storage()
            .persistent()
            .get(&submitters_key)
            .unwrap_or_else(|| Vec::new(&env));
        submitters.push_back(submitter.clone());
        env.storage().persistent().set(&submitters_key, &submitters);

        env.events().publish(
            (symbol_short!("ev_anch"), dispute_id, submitter),
            file_hash,
        );

        Ok(entry)
    }

    /// Return all anchored evidence entries for `dispute_id`.
    pub fn get_evidence_hashes(env: Env, dispute_id: u64) -> Vec<EvidenceEntry> {
        let submitters_key = DataKey::EvidenceSubmitters(dispute_id);
        let submitters: Vec<Address> = env
            .storage()
            .persistent()
            .get(&submitters_key)
            .unwrap_or_else(|| Vec::new(&env));

        let mut entries = Vec::new(&env);
        for submitter in submitters.iter() {
            if let Some(entry) = env
                .storage()
                .persistent()
                .get::<DataKey, EvidenceEntry>(&DataKey::Evidence(dispute_id, submitter))
            {
                entries.push_back(entry);
            }
        }
        entries
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    #[test]
    fn logs_and_retrieves_outcome() {
        let env = Env::default();
        let contract_id = env.register(MatchOutcomeContract, ());
        let client = MatchOutcomeContractClient::new(&env, &contract_id);
        let match_id = BytesN::from_array(&env, &[7_u8; 32]);
        let winner = Address::generate(&env);

        let outcome = client.log_outcome(&match_id, &winner, &10, &7);
        assert_eq!(client.get_outcome(&match_id), Some(outcome.clone()));

        // Repeated writes return the original record.
        let repeated = client.log_outcome(&match_id, &winner, &0, &0);
        assert_eq!(repeated, outcome);
    }

    #[test]
    fn anchor_evidence_flow_and_guards() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(MatchOutcomeContract, ());
        let client = MatchOutcomeContractClient::new(&env, &contract_id);

        let oracle = Address::generate(&env);
        let non_oracle = Address::generate(&env);
        let submitter_a = Address::generate(&env);
        let submitter_b = Address::generate(&env);
        let hash_a = BytesN::from_array(&env, &[1_u8; 32]);
        let hash_b = BytesN::from_array(&env, &[2_u8; 32]);

        client.set_oracle(&oracle);

        // Non-oracle rejected with Unauthorized.
        assert_eq!(
            client.try_anchor_evidence(&non_oracle, &100, &submitter_a, &hash_a),
            Err(Ok(Error::Unauthorized))
        );

        // Oracle anchors evidence for submitter A.
        let entry_a = client
            .anchor_evidence(&oracle, &100, &submitter_a, &hash_a)
            .unwrap();
        assert_eq!(entry_a.file_hash, hash_a);

        // Duplicate anchor from same submitter for same dispute returns EvidenceAlreadyAnchored.
        assert_eq!(
            client.try_anchor_evidence(&oracle, &100, &submitter_a, &hash_b),
            Err(Ok(Error::EvidenceAlreadyAnchored))
        );

        // Different submitter for the same dispute succeeds.
        client
            .anchor_evidence(&oracle, &100, &submitter_b, &hash_b)
            .unwrap();

        let entries = client.get_evidence_hashes(&100);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries.get(0).unwrap().submitter, submitter_a);
        assert_eq!(entries.get(0).unwrap().file_hash, hash_a);
        assert_eq!(entries.get(1).unwrap().submitter, submitter_b);
        assert_eq!(entries.get(1).unwrap().file_hash, hash_b);
    }
}
