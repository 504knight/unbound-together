-- Co-op gym battles (Phase 4 slice 1): one row per battle, for history and support.
-- Inputs, checksums and the start state stay in memory (internal/battle).

CREATE TABLE battles (
    id            uuid PRIMARY KEY,
    room_id       uuid NOT NULL REFERENCES rooms ON DELETE CASCADE,
    trainer_id    integer NOT NULL,
    gym           smallint NOT NULL,
    host_user_id  uuid NOT NULL REFERENCES users,
    guest_user_id uuid NOT NULL REFERENCES users,
    state         text NOT NULL,                  -- a BattleState name, e.g. BATTLE_STATE_COMPLETED
    outcome       smallint,                       -- gBattleOutcome once COMPLETED: 1 won, 2 lost
    reason        text NOT NULL DEFAULT '',
    created_at    timestamptz NOT NULL DEFAULT now(),
    ended_at      timestamptz
);

CREATE INDEX battles_room ON battles (room_id, created_at);
