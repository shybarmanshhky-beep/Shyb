export type Player = {
  id: string;
  name: string;
  color: string;
  resources: number;
  connected: boolean;
  eliminated: boolean;
  bot?: boolean;
};

export type Territory = {
  id: string;
  q: number;
  r: number;
  ownerId: string | null;
  army: number;
  terrain: 'plain' | 'forest' | 'mountain';
};

export type GameState = {
  roomId: string;
  status: 'waiting' | 'playing' | 'finished';
  players: Player[];
  territories: Territory[];
  startedAt: number | null;
  winnerId: string | null;
  log: string[];
};

export type JoinOptions = {
  name: string;
  roomCode?: string;
};
