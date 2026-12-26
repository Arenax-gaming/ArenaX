use soroban_sdk::{
    contracterror, contractevent, log, panic_with_error, symbol_short, Address, Env, Error,
    IntoVal, TryFromVal, Val,
};

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum NftGateError {
    NftGateFailed = 1,
}

#[contractevent(topics = ["nft_gate_passed"])]
pub struct NftGatePassed {
    #[topic]
    pub tournament_id: u64,
    pub player: Address,
}

pub(crate) fn require_holder(env: &Env, nft_contract: &Address, player: &Address) {
    let balance = env.try_invoke_contract::<Val, Error>(
        nft_contract,
        &symbol_short!("balance"),
        (player,).into_val(env),
    );
    // SEP-50 collections commonly return u32. Some token contracts expose an i128 count.
    let holds_nft = matches!(balance, Ok(Ok(value)) if
        u32::try_from_val(env, &value).is_ok_and(|count| count > 0)
        || i128::try_from_val(env, &value).is_ok_and(|count| count > 0)
    );
    if !holds_nft {
        log!(env, "nft_gate_failed");
        panic_with_error!(env, NftGateError::NftGateFailed);
    }
}
