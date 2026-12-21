-- #1719: optimistic-lock version for tournament bracket writes.
CREATE TABLE IF NOT EXISTS tournament_brackets (
    tournament_id UUID PRIMARY KEY REFERENCES tournaments(id) ON DELETE CASCADE,
    version BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- #1720: automated next-round scheduling. No row / NULL keeps manual scheduling.
CREATE TABLE IF NOT EXISTS tournament_schedule_config (
    tournament_id UUID PRIMARY KEY REFERENCES tournaments(id) ON DELETE CASCADE,
    auto_schedule_interval_minutes INTEGER
        CHECK (auto_schedule_interval_minutes IS NULL OR auto_schedule_interval_minutes > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Admin overrides of auto-scheduled match times survive later auto-scheduling.
CREATE TABLE IF NOT EXISTS tournament_match_schedule_overrides (
    match_id UUID PRIMARY KEY REFERENCES tournament_matches(id) ON DELETE CASCADE,
    scheduled_time TIMESTAMPTZ NOT NULL,
    overridden_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
