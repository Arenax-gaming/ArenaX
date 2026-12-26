use soroban_sdk::{contracttype, Address, BytesN, String, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    // Admin & Config
    Admin,
    CurrencyConfig,
    MarketplaceConfig,
    EmergencyPaused,

    // Authorization
    AuthorizedMinter(Address),

    // Counters
    TokenCounter,
    OrderCounter,

    // Currency
    CurrencyBalance(Address),
    TotalCurrencySupply,

    // NFTs
    NFTOwner(BytesN<32>),
    NFTMetadata(BytesN<32>),
    OwnedNFTs(Address),

    // Marketplace
    MarketplaceOrder(BytesN<32>),

    // Royalty & Licensing
    NFTLicense(BytesN<32>),
    RoyaltyAnalytics,
    RoyaltyExempt(Address),

    // Dynamic Pricing: Dutch Auctions
    DutchAuction(BytesN<32>),
    AuctionCounter,

    // Dynamic Pricing: Bonding Curve Drops
    BondingCurveDrop(BytesN<32>),
    DropCounter,

    // Analytics
    EconomyAnalytics,
    PricingAnalytics,

    // Fair Launch
    FairLaunchConfig,
    Whitelist(Address),
    FairLaunchPurchased(Address),
    FairLaunchPhase,
    FairLaunchAnalytics,

    // Price Oracle
    /// Global oracle configuration shared across all asset pairs.
    OracleConfig,
    /// Per asset-pair oracle configuration override.  Key is the asset-pair
    /// symbol string bytes hashed to a 32-byte identifier.
    OraclePairConfig(BytesN<32>),
    /// Address of the primary on-chain price-feed contract (Chainlink-style).
    PrimaryOracle,
    /// Address of the fallback oracle contract (used when primary is stale or
    /// diverges beyond `max_variance_bps`).
    FallbackOracle,
    /// Stored price history ring-buffer for an asset pair.
    OraclePriceHistory(BytesN<32>),
    /// Last raw price reported by the primary oracle for an asset pair.
    OracleLastPrimaryPrice(BytesN<32>),
    /// Last raw price reported by the fallback oracle for an asset pair.
    OracleLastFallbackPrice(BytesN<32>),
    /// Aggregate statistics across all oracle updates.
    OracleAnalytics,

    // NFT Staking
    /// Global NFT staking configuration.
    NftStakeConfig,
    /// Per-NFT staked position, keyed by token_id.
    NftStakedPosition(BytesN<32>),
    /// List of staked token_ids for an owner address.
    NftStakedByOwner(Address),
    /// Aggregate NFT staking analytics.
    NftStakingAnalytics,

    // Liquidity pool (Issue #882)
    AmmPool,
    AmmShares(Address),

    // Referral
    ReferralConfig,
    ReferralAccount(Address),

    // NFT Collections (#913) — keyed by collection name, matched against
    // NFTMetadata.category at mint time.
    Collection(String),

    // Trading Rebates (#916)
    /// Tiered rebate configuration (thresholds + bps, distribution period).
    RebateConfig,
    /// Trading volume accumulated by an address since the last monthly
    /// rebate run. Reset to zero once that volume has been rebated.
    TraderVolume(Address),
    /// Addresses with a nonzero `TraderVolume`, so a monthly run can find
    /// everyone owed a rebate without an off-chain indexer.
    TrackedTraders,
    /// Ledger timestamp of the last completed monthly rebate distribution.
    LastRebateRun,
    /// Rebate payout history for an address (most recent last), for
    /// dashboard visibility.
    RebateHistory(Address),

    // Re-entrancy guard for marketplace trades (#1056).
    ReentrancyGuard,
}

/// Extended storage keys for features added after the 50-variant
/// `contracttype` cap was reached on `DataKey`.
///
/// Soroban `#[contracttype]` enums are limited in variant count
/// (the SDK rejects oversized enums with `LengthExceedsMax`), so new
/// keys live here instead of growing `DataKey`. Both enums are valid
/// storage keys — Soroban storage is schemaless over XDR values.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ExtendedDataKey {
    // Per-NFT active order tracking (token_id -> order_id).
    NftActiveOrder(BytesN<32>),

    // Collection floor price history (#917) — ring-buffer of recent sales per collection.
    CollectionPriceHistory(String),

    // Storage TTL config (#1060)
    TtlOrderMinLedgers,
    TtlOrderTargetLedgers,
    TtlNftMinLedgers,
    TtlNftTargetLedgers,

    // Upgrade and state migration (#1064)
    StorageSchemaVersion,
    ScheduledUpgrade,
    PreviousWasmHash,
}

/// Scheduled upgrade details (#1064).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScheduledUpgrade {
    pub new_wasm_hash: BytesN<32>,
    pub min_compatible_schema: u32,
    pub scheduled_at: u64,
    pub executable_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CurrencyConfig {
    pub max_supply: i128,
    pub inflation_rate: u32, // basis points (100 = 1%)
    pub deflation_rate: u32, // basis points
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketplaceConfig {
    pub fee_percentage: u32, // basis points (250 = 2.5%)
    pub fee_collector: Address,
    pub min_price: i128,
    pub max_price: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NFTMetadata {
    pub name: String,
    pub description: String,
    pub image_url: String,
    pub attributes: Vec<NFTAttribute>,
    pub rarity: u32, // 1-5 scale
    pub category: String,
    pub creator: Address,
    pub royalty_bps: u32, // basis points, configurable 0-1000 (0-10%, #913)
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NFTAttribute {
    pub trait_type: String,
    pub value: String,
    pub display_type: Option<String>,
}

/// A named grouping of NFTs (#913) — an NFT joins a collection when its
/// `NFTMetadata.category` matches `NFTCollection.name`. Collections are
/// opt-in: minting with an unregistered category still succeeds, it just
/// isn't counted toward any collection's `item_count`.
///
/// Floor price and volume fields are updated on every settled trade
/// (marketplace fixed-price and Dutch auction) (#917: collection floor price
/// tracking, price history, volume metrics).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NFTCollection {
    pub name: String,
    pub creator: Address,
    /// Applied to new mints in this collection that don't specify their own
    /// `royalty_bps` override — informational default, not auto-applied,
    /// since `mint_nft` takes a fully-formed `NFTMetadata`.
    pub default_royalty_bps: u32,
    pub item_count: u32,
    // ── Market data (#917) ──────────────────────────────────────────────────
    /// Lowest sale price ever recorded for any NFT in this collection.
    /// `0` means no sales have settled yet.
    pub floor_price: i128,
    /// Most recent settled sale price in this collection.
    pub last_sale_price: i128,
    /// Cumulative sum of all settled sale prices in this collection
    /// (fixed-price orders + Dutch auction purchases).
    pub total_volume: i128,
    /// Total number of secondary-market sales that have settled.
    pub sale_count: u64,
    /// Ledger timestamp of the most recent settled sale.
    pub last_sale_at: u64,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OrderStatus {
    Active = 0,
    Completed = 1,
    Cancelled = 2,
    Expired = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MarketplaceAsset {
    NFT(BytesN<32>),
    Currency(i128),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketplaceOrder {
    pub order_id: BytesN<32>,
    pub seller: Address,
    pub asset: MarketplaceAsset,
    pub price: i128,
    pub created_at: u64,
    pub expiry: Option<u64>,
    pub status: OrderStatus,
}

// Boxing the NFT variant to shrink this enum isn't safe to do blind: Soroban's
// #[contracttype] XDR (de)serialization is generated against this exact shape,
// and Box<T> support there isn't something to assume without verifying against
// the SDK version in use.
#[allow(clippy::large_enum_variant)]
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RewardType {
    Currency(i128),
    NFT(NFTMetadata),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RewardDistribution {
    pub recipient: Address,
    pub reward_type: RewardType,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EconomyAnalytics {
    pub total_currency_minted: i128,
    pub total_currency_burned: i128,
    pub total_nfts_minted: u64,
    pub total_nfts_burned: u64,
    pub total_trades_executed: u64,
    pub total_trade_volume: i128,
    pub total_fees_collected: i128,
    pub active_orders: u32,
    pub unique_traders: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LicenseConfig {
    pub license_type: u32, // 0=All Rights Reserved, 1=CC, 2=Commercial, 3=Personal
    pub license_uri: String,
    pub sublicensing_allowed: bool,
    pub commercial_use_allowed: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoyaltyAnalytics {
    pub total_royalties_paid: i128,
    pub total_royalty_transactions: u64,
    pub total_exemptions_applied: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReferralTier {
    /// Minimum cumulative qualifying activity for this tier.
    pub min_volume: i128,
    /// Referrer share in basis points.
    pub referrer_bps: u32,
    /// Referee share in basis points.
    pub referee_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReferralConfig {
    pub tiers: Vec<ReferralTier>,
    pub max_reward_per_activity: i128,
    pub activity_cooldown: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReferralAccount {
    pub referrer: Option<Address>,
    pub qualifying_volume: i128,
    pub pending_rewards: i128,
    pub total_rewards: i128,
    pub referred_count: u32,
    pub last_activity: u64,
    pub flagged: bool,
}

// -----------------------------------------------------------------------------
// Dynamic Pricing
// -----------------------------------------------------------------------------

/// Shape of the price decay curve used by a [`DutchAuctionListing`].
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PriceCurve {
    /// Price falls by a constant amount per second.
    Linear = 0,
    /// Price falls faster early, slower as it approaches the floor
    /// (approximated by halving the remaining premium in four steps across
    /// the auction duration).
    Exponential = 1,
}

/// A single NFT listed for sale at a price that decays over time from
/// `start_price` down to `floor_price`, instead of a fixed price. Anyone can
/// buy at the current computed price; the earlier someone buys, the more
/// they pay.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DutchAuctionListing {
    pub listing_id: BytesN<32>,
    pub seller: Address,
    pub token_id: BytesN<32>,
    pub start_price: i128,
    pub floor_price: i128,
    pub start_time: u64,
    pub end_time: u64,
    pub curve: PriceCurve,
    pub status: OrderStatus,
}

/// A repeatable NFT "drop" whose mint price rises algorithmically with the
/// number of units already minted (a bonding curve), so early buyers pay
/// less than later buyers. Useful for collections where demand should be
/// reflected directly in price rather than left to secondary-market
/// speculation.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BondingCurveDrop {
    pub drop_id: BytesN<32>,
    pub creator: Address,
    pub base_price: i128,
    /// Price increases by `slope_bps` (basis points of `base_price`) for
    /// every unit already minted: `price = base_price + base_price *
    /// slope_bps * minted / 10_000`.
    pub slope_bps: u32,
    pub max_supply: Option<u32>,
    pub minted: u32,
    pub metadata_template: NFTMetadata,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PricingAnalytics {
    pub total_auctions_created: u64,
    pub total_auctions_settled: u64,
    pub total_auction_volume: i128,
    pub total_drops_created: u64,
    pub total_drop_mints: u64,
    pub total_drop_volume: i128,
}

// -----------------------------------------------------------------------------
// Fair Launch
// -----------------------------------------------------------------------------

/// Configuration for a fair-launch token sale with whitelist and public phases.
///
/// Phases:
///   0 = NotStarted  – before `whitelist_start`
///   1 = Whitelist   – [`whitelist_start`, `whitelist_end`)
///   2 = Public      – [`public_start`, `public_end`)
///   3 = Ended       – after `public_end`
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FairLaunchConfig {
    pub whitelist_start: u64,
    pub whitelist_end: u64,
    pub public_start: u64,
    pub public_end: u64,
    pub base_price: i128,
    pub max_whitelist_per_wallet: i128,
    pub max_public_per_wallet: i128,
    pub total_supply_cap: i128,
    pub anti_whale_bps: u32, // max % of total supply per wallet (bps)
}

/// Aggregate statistics for an ongoing or completed fair launch.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FairLaunchAnalytics {
    pub total_sold: i128,
    pub whitelist_sold: i128,
    pub public_sold: i128,
    pub unique_buyers: u32,
    pub current_price: i128,
}

// -----------------------------------------------------------------------------
// Price Oracle
// -----------------------------------------------------------------------------

/// Global (and per-pair-overridable) oracle configuration.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleConfig {
    /// Minimum seconds that must elapse between accepted price updates.
    /// Prevents spam / too-frequent updates; configurable per pair.
    pub update_interval: u64,
    /// Maximum allowed variance in basis points between the incoming price and
    /// the last accepted price before the fallback is preferred.
    /// 500 = 5 %, 10 000 = 100 % (effectively disables the check).
    pub max_variance_bps: u32,
    /// Number of historic price entries to retain per asset pair (ring-buffer).
    /// Must be in 1..=100.
    pub history_size: u32,
    /// Multiplier applied to `update_interval` to determine when a price feed
    /// is considered stale.  E.g. `3` ⇒ stale after `3 × update_interval` s.
    pub stale_multiplier: u64,
}

/// A single price observation stored in the history ring-buffer.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OraclePriceEntry {
    /// Price in the smallest unit of the quote asset (e.g. stroops for XLM).
    pub price: i128,
    /// Ledger timestamp (seconds since Unix epoch) when the entry was accepted.
    pub timestamp: u64,
    /// Address of the oracle contract that provided this price.
    pub source: Address,
    /// `true` if this entry was sourced from the fallback oracle.
    pub is_fallback: bool,
}

/// Ring-buffer of recent price observations for one asset pair.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceHistory {
    /// Ordered oldest-to-newest list of price observations.
    pub entries: Vec<OraclePriceEntry>,
    /// Most recently accepted price (redundant but avoids a full scan).
    pub last_price: i128,
    /// Timestamp of the most recently accepted price.
    pub last_updated: u64,
    /// Total number of updates accepted since the pair was registered.
    pub update_count: u64,
}

/// One registered source's latest quote for an asset pair (#1053).
///
/// Stored on [`OracleAnalytics`] rather than as its own storage key: `DataKey`
/// is already at the 50-variant `contracttype` cap.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleSourceQuote {
    pub source: Address,
    pub asset_pair: BytesN<32>,
    pub price: i128,
    pub timestamp: u64,
}

/// Instance-storage keys for the swap staleness guard (#1662).
///
/// Kept separate from `DataKey`, which is already at the 50-variant
/// `contracttype` cap.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OracleGuardKey {
    /// Maximum age, in ledgers, of the last oracle update for swaps to be
    /// allowed. `0` or unset disables the check.
    MaxPriceAgeLedgers,
    /// Ledger sequence of the last accepted oracle price update.
    LastOracleUpdate,
}

/// Aggregate statistics across all oracle price-feed activity.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleAnalytics {
    /// Number of price updates accepted from the primary oracle.
    pub primary_updates: u64,
    /// Number of price updates accepted from the fallback oracle.
    pub fallback_updates: u64,
    /// Number of times an incoming price was rejected for excessive variance.
    pub variance_rejections: u64,
    /// Number of times both oracles were stale and no price could be accepted.
    pub stale_rejections: u64,
    /// Total number of distinct asset pairs registered.
    pub registered_pairs: u32,
    /// Independent oracle sources, at most five (#1053).
    pub sources: Vec<Address>,
    /// Latest quote from each registered source, per asset pair (#1053).
    pub quotes: Vec<OracleSourceQuote>,
}

// -----------------------------------------------------------------------------
// NFT Staking
// -----------------------------------------------------------------------------

/// Global configuration for the NFT staking module.
///
/// Rewards are expressed as `reward_rate_bps` basis points of the staked
/// NFT's `rarity` score per `reward_interval` seconds.  E.g. `rate = 500`
/// and `interval = 86400` means 5 % of rarity points are earned daily.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NftStakeConfig {
    /// Basis-point reward rate per `reward_interval` (100 = 1 %).
    pub reward_rate_bps: u32,
    /// Seconds between reward accrual snapshots.
    pub reward_interval: u64,
    /// Minimum seconds an NFT must remain staked before it can be unstaked
    /// (0 = no lock).
    pub min_lock_period: u64,
    /// When `true`, new stakes and unstakes are disabled.
    pub paused: bool,
}

/// A single staked-NFT position held by an owner.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NftStakedPosition {
    /// Token ID of the staked NFT.
    pub token_id: BytesN<32>,
    /// Address that staked the NFT.
    pub owner: Address,
    /// Ledger timestamp when the NFT was staked.
    pub staked_at: u64,
    /// Accumulated rewards not yet claimed (in virtual currency units).
    pub pending_rewards: i128,
    /// Last timestamp at which rewards were snapshotted.
    pub last_reward_ts: u64,
}

/// Aggregate statistics for the NFT staking module.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NftStakingAnalytics {
    /// Total number of NFTs currently staked.
    pub total_staked: u64,
    /// Cumulative rewards distributed via the staking module.
    pub total_rewards_distributed: i128,
    /// Total number of unique stakers (monotonically increasing).
    pub unique_stakers: u32,
}

// -----------------------------------------------------------------------------
// Collection Floor Price History (#917)
// -----------------------------------------------------------------------------

/// A single price observation in a collection's sale history.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CollectionPriceEntry {
    /// Sale price of the individual NFT that settled.
    pub price: i128,
    /// Floor price of the collection *after* this sale was recorded.
    pub floor_after: i128,
    /// Ledger timestamp when the sale settled.
    pub timestamp: u64,
}

/// Ring-buffer of recent sale price observations for one collection (#917).
/// Stores the last `max_entries` sales; older entries are evicted.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CollectionPriceHistory {
    /// Ordered oldest-to-newest list of price entries (max 50).
    pub entries: Vec<CollectionPriceEntry>,
    /// Maximum entries retained (configurable, default 50).
    pub max_entries: u32,
}

/// Tiered trading-rebate configuration (#916). Tiers are evaluated against a
/// trader's accumulated volume since the last monthly run; the highest tier
/// whose threshold is met wins.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RebateConfig {
    pub tier1_min_volume: i128,
    pub tier2_min_volume: i128,
    pub tier3_min_volume: i128,
    pub tier1_bps: u32, // 100 = 1%
    pub tier2_bps: u32, // 200 = 2%
    pub tier3_bps: u32, // 500 = 5%
    /// Minimum time (seconds) that must elapse between monthly runs.
    pub period_seconds: u64,
}

/// A single historical rebate payout, for dashboard visibility (#916).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RebatePayout {
    pub volume: i128,
    pub bps: u32,
    pub amount: i128,
    pub paid_at: u64,
}
