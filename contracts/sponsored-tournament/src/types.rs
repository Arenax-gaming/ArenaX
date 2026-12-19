use soroban_sdk::contracttype;

/// Tiered entry fee levels for a sponsored tournament (#1540).
///
/// Each tier maps to a fixed entry fee in AX tokens (7 decimals). The
/// tournament stores its tier in contract state and registrations must submit
/// exactly the tier's amount or fail with `fee_mismatch`.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EntryFeeTier {
    Free,
    Bronze,
    Silver,
    Gold,
}

impl EntryFeeTier {
    /// Entry fee in AX token base units (7 decimals).
    pub fn amount(&self) -> i128 {
        match self {
            EntryFeeTier::Free => 0,
            EntryFeeTier::Bronze => 10_0000000,  // 10 AX
            EntryFeeTier::Silver => 50_0000000,  // 50 AX
            EntryFeeTier::Gold => 250_0000000,   // 250 AX
        }
    }

    /// Validate a submitted fee amount against this tier.
    pub fn validate(&self, submitted: i128) -> bool {
        submitted == self.amount()
    }
}
