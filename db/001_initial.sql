CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (length(email) BETWEEN 5 AND 254)
);

CREATE TABLE profiles (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  username VARCHAR(24) NOT NULL UNIQUE,
  avatar_url TEXT,
  wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
  rating INTEGER NOT NULL DEFAULT 1000 CHECK (rating >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code VARCHAR(8) UNIQUE,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'active', 'finished', 'cancelled')),
  max_players SMALLINT NOT NULL DEFAULT 2 CHECK (max_players BETWEEN 2 AND 4),
  winner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (finished_at IS NULL OR started_at IS NOT NULL)
);
CREATE INDEX matches_status_created_idx ON matches(status, created_at);

CREATE TABLE match_players (
  match_id UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seat SMALLINT NOT NULL CHECK (seat BETWEEN 1 AND 4),
  color VARCHAR(7) NOT NULL,
  eliminated_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, user_id),
  UNIQUE (match_id, seat)
);
CREATE INDEX match_players_user_joined_idx ON match_players(user_id, joined_at DESC);

CREATE TABLE territories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  map_key VARCHAR(32) NOT NULL,
  owner_id UUID,
  q SMALLINT NOT NULL,
  r SMALLINT NOT NULL,
  terrain TEXT NOT NULL CHECK (terrain IN ('plain', 'forest', 'mountain')),
  army INTEGER NOT NULL DEFAULT 0 CHECK (army >= 0),
  UNIQUE (match_id, map_key),
  UNIQUE (match_id, q, r),
  UNIQUE (match_id, id),
  FOREIGN KEY (match_id, owner_id) REFERENCES match_players(match_id, user_id) ON DELETE CASCADE
);
CREATE INDEX territories_owner_match_idx ON territories(match_id, owner_id);

CREATE TABLE attacks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  player_id UUID NOT NULL,
  source_territory_id UUID NOT NULL,
  target_territory_id UUID NOT NULL,
  attackers INTEGER NOT NULL CHECK (attackers > 0),
  defenders INTEGER NOT NULL CHECK (defenders >= 0),
  conquered BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (match_id, player_id) REFERENCES match_players(match_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (match_id, source_territory_id) REFERENCES territories(match_id, id) ON DELETE CASCADE,
  FOREIGN KEY (match_id, target_territory_id) REFERENCES territories(match_id, id) ON DELETE CASCADE,
  CHECK (source_territory_id <> target_territory_id)
);
CREATE INDEX attacks_match_created_idx ON attacks(match_id, created_at DESC);

CREATE TABLE resources (
  match_id UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_type TEXT NOT NULL,
  amount BIGINT NOT NULL DEFAULT 0 CHECK (amount >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, user_id, resource_type),
  FOREIGN KEY (match_id, user_id) REFERENCES match_players(match_id, user_id) ON DELETE CASCADE
);

CREATE TABLE rankings (
  season_key VARCHAR(32) NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL DEFAULT 1000 CHECK (rating >= 0),
  wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (season_key, user_id)
);
CREATE INDEX rankings_season_rating_idx ON rankings(season_key, rating DESC, wins DESC);

CREATE TABLE friendships (
  requester_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'blocked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (requester_id, addressee_id),
  CHECK (requester_id <> addressee_id)
);
CREATE INDEX friendships_addressee_status_idx ON friendships(addressee_id, status);

CREATE TABLE game_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL UNIQUE REFERENCES matches(id) ON DELETE CASCADE,
  winner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  finished_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX game_history_finished_idx ON game_history(finished_at DESC);
