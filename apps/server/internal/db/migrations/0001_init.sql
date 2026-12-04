-- Durable facts only: players, rooms, and each room's shared campaign.
-- Sessions, presence and resume stay in memory (internal/session).

CREATE TABLE users (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash   bytea NOT NULL UNIQUE,          -- SHA-256 of the device's user token
    display_name text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE campaigns (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    rom_sha1   text NOT NULL,
    version    bigint NOT NULL DEFAULT 0,        -- head: the latest event's version
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rooms (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    invite_code text NOT NULL UNIQUE,
    campaign_id uuid NOT NULL UNIQUE REFERENCES campaigns,
    rom_sha1    text NOT NULL,
    created_by  uuid REFERENCES users,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE room_members (
    room_id   uuid NOT NULL REFERENCES rooms ON DELETE CASCADE,
    user_id   uuid NOT NULL REFERENCES users,
    joined_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (room_id, user_id),
    UNIQUE (user_id)                              -- one room per player
);

CREATE TABLE campaign_events (
    campaign_id uuid NOT NULL REFERENCES campaigns,
    version     bigint NOT NULL,
    event_id    text NOT NULL,                    -- deterministic, e.g. gym:1
    recipe_id   text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (campaign_id, version),
    UNIQUE (campaign_id, event_id)                -- idempotency
);

CREATE TABLE campaign_acks (
    campaign_id     uuid NOT NULL REFERENCES campaigns,
    user_id         uuid NOT NULL REFERENCES users,
    applied_version bigint NOT NULL,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (campaign_id, user_id)
);
