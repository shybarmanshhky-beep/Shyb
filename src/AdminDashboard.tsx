import { useEffect, useState, type FormEvent } from 'react';

type Overview = {
  online: number;
  registeredGuests: number;
  bannedGuests: number;
  rooms: number;
  activeRooms: number;
  finishedRooms: number;
  settings: Settings;
};

type Settings = {
  botDifficulty: 'easy' | 'balanced' | 'hard';
  maintenance: boolean;
  matchmakingEnabled: boolean;
  announcement: string;
};

type Match = {
  roomId: string;
  privacy: string;
  status: string;
  players: { name: string; bot: boolean; connected: boolean }[];
  territories: number;
  startedAt: number | null;
  winner: string | null;
};

type Guest = {
  id: string;
  username: string;
  wins: number;
  losses: number;
  banned: number;
  last_seen: string;
};

type Audit = {
  admin_username: string;
  action: string;
  details: string;
  created_at: string;
};

type Tab = 'overview' | 'matches' | 'players' | 'reports' | 'settings';

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...options, credentials: 'same-origin', headers: { ...(options?.body ? { 'content-type': 'application/json' } : {}), ...options?.headers } });
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error || 'درخواست ناموفق بود.');
  return data;
}

export default function AdminDashboard({ onNotice }: { onNotice: (message: string) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [admin, setAdmin] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [matches, setMatches] = useState<Match[]>([]);
  const [guests, setGuests] = useState<Guest[]>([]);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [settings, setSettings] = useState<Settings>({ botDifficulty: 'balanced', maintenance: false, matchmakingEnabled: true, announcement: '' });
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  async function loadAdmin() {
    try {
      const identity = await api<{ username: string | null }>('/api/admin/me');
      setAdmin(identity.username);
    } catch {
      setAdmin(null);
    }
  }

  useEffect(() => { void loadAdmin(); }, []);

  async function loadTab(selected: Tab) {
    if (!admin) return;
    setLoading(true);
    setMessage('');
    try {
      if (selected === 'overview') {
        const result = await api<Overview>('/api/admin/overview');
        setOverview(result);
        setSettings(result.settings);
      } else if (selected === 'matches') {
        setMatches((await api<{ matches: Match[] }>('/api/admin/matches')).matches);
      } else if (selected === 'players') {
        setGuests((await api<{ players: Guest[] }>('/api/admin/players')).players);
      } else if (selected === 'reports') {
        setAudit((await api<{ entries: Audit[] }>('/api/admin/audit')).entries);
      } else {
        setSettings(await api<Settings>('/api/admin/settings'));
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'اطلاعات پنل بارگذاری نشد.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (admin) void loadTab(tab);
  }, [admin, tab]);

  async function login(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setMessage('');
    try {
      const result = await api<{ username: string }>('/api/admin/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      setAdmin(result.username);
      setPassword('');
      setMessage('ورود مدیر با موفقیت انجام شد.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'ورود ناموفق بود.');
    } finally {
      setLoading(false);
    }
  }

  async function logout() {
    try {
      await api('/api/admin/logout', { method: 'POST' });
      setAdmin(null);
      setOverview(null);
      onNotice('از پنل مدیریت خارج شدی.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'خروج ناموفق بود.');
    }
  }

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setMessage('');
    try {
      const updated = await api<Settings>('/api/admin/settings', { method: 'PUT', body: JSON.stringify(settings) });
      setSettings(updated);
      setMessage('تنظیمات ذخیره شد.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'تنظیمات ذخیره نشد.');
    } finally {
      setLoading(false);
    }
  }

  async function endMatch(roomId: string) {
    if (!window.confirm(`مسابقهٔ ${roomId} متوقف شود؟`)) return;
    try {
      await api('/api/admin/end-match', { method: 'POST', body: JSON.stringify({ roomId }) });
      await loadTab('matches');
      onNotice('مسابقه توسط مدیر متوقف شد.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'توقف مسابقه ناموفق بود.');
    }
  }

  async function banGuest(player: Guest) {
    const banned = !player.banned;
    try {
      await api('/api/admin/player-ban', { method: 'POST', body: JSON.stringify({ playerId: player.id, banned }) });
      await loadTab('players');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'تغییر دسترسی بازیکن ناموفق بود.');
    }
  }

  if (!admin) return <section className="admin-login-page">
    <div className="admin-login-card">
      <span className="admin-crown">♜</span>
      <div className="eyebrow"><span className="eyebrow-line" /> مدیریت میدان</div>
      <h1>ورود مدیر</h1>
      <p>برای ورود، نام کاربری و گذرواژه‌ای را وارد کن که میزبان در تنظیمات امن سرور تعریف کرده است.</p>
      <form onSubmit={(event) => void login(event)} className="admin-login-form">
        <label>نام کاربری<input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required maxLength={40} /></label>
        <label>گذرواژه<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required maxLength={256} /></label>
        <button className="primary-button" disabled={loading}>{loading ? 'در حال بررسی…' : 'ورود امن به پنل'}</button>
      </form>
      {message && <p className="admin-message" role="status">{message}</p>}
      <small>گذرواژه با scrypt نگهداری می‌شود؛ نشست در کوکی امن و HttpOnly است.</small>
    </div>
  </section>;

  return <section className="admin-page">
    <div className="admin-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> مرکز فرماندهی</div><h1>پنل <em>مدیریت</em></h1><p>مدیر: {admin} · اطلاعات از پایگاه دادهٔ پایدار خوانده می‌شود.</p></div><button className="admin-logout" onClick={() => void logout()}>خروج امن</button></div>
    <nav className="admin-tabs" aria-label="بخش‌های مدیریت">
      {([['overview', 'نمای کلی'], ['matches', 'مسابقه‌ها'], ['players', 'بازیکنان'], ['reports', 'گزارش‌ها'], ['settings', 'تنظیمات بازی']] as const).map(([key, label]) => <button key={key} className={tab === key ? 'selected' : ''} onClick={() => setTab(key)}>{label}</button>)}
    </nav>
    {message && <p className="admin-message" role="status">{message}</p>}
    {loading && <div className="admin-loading">در حال دریافت اطلاعات…</div>}
    {!loading && tab === 'overview' && overview && <div className="admin-overview">
      <div className="admin-stat-grid">
        <article><span>اتصال‌های آنلاین</span><b>{overview.online.toLocaleString('fa-IR')}</b></article>
        <article><span>بازیکنان ذخیره‌شده</span><b>{overview.registeredGuests.toLocaleString('fa-IR')}</b></article>
        <article><span>مسابقه‌های در جریان</span><b>{overview.activeRooms.toLocaleString('fa-IR')}</b></article>
        <article><span>مسابقه‌های پایان‌یافته</span><b>{overview.finishedRooms.toLocaleString('fa-IR')}</b></article>
      </div>
      <article className="admin-info-card"><h2>وضعیت سرویس</h2><p>حساب‌های مسدودشده: <b>{overview.bannedGuests.toLocaleString('fa-IR')}</b></p><p>درجهٔ سختی ربات: <b>{difficultyLabel[overview.settings.botDifficulty]}</b></p><p>صف مسابقه: <b>{overview.settings.matchmakingEnabled ? 'فعال' : 'غیرفعال'}</b> · حالت نگهداری: <b>{overview.settings.maintenance ? 'روشن' : 'خاموش'}</b></p></article>
    </div>}
    {!loading && tab === 'matches' && <div className="admin-table-wrap"><table><thead><tr><th>کد</th><th>حالت</th><th>فرماندهان</th><th>قلمرو</th><th>برنده</th><th>مدیریت</th></tr></thead><tbody>{matches.map((match) => <tr key={match.roomId}><td>{match.roomId}</td><td>{statusLabel[match.status] || match.status}</td><td>{match.players.map((player) => `${player.name}${player.bot ? ' (ربات)' : ''}`).join('، ')}</td><td>{match.territories}</td><td>{match.winner || '—'}</td><td>{['playing', 'waiting'].includes(match.status) && <button className="table-action" onClick={() => void endMatch(match.roomId)}>توقف</button>}</td></tr>)}</tbody></table>{matches.length === 0 && <p>هنوز مسابقه‌ای ثبت نشده است.</p>}</div>}
    {!loading && tab === 'players' && <div className="admin-table-wrap"><table><thead><tr><th>نام فرمانده</th><th>برد</th><th>باخت</th><th>آخرین حضور</th><th>وضعیت</th><th>دسترسی</th></tr></thead><tbody>{guests.map((guest) => <tr key={guest.id}><td>{guest.username}</td><td>{guest.wins}</td><td>{guest.losses}</td><td>{guest.last_seen}</td><td>{guest.banned ? 'مسدود' : 'فعال'}</td><td><button className="table-action" onClick={() => void banGuest(guest)}>{guest.banned ? 'رفع مسدودی' : 'مسدودکردن'}</button></td></tr>)}</tbody></table>{guests.length === 0 && <p>هنوز بازیکنی ثبت نشده است.</p>}</div>}
    {!loading && tab === 'reports' && <div className="admin-table-wrap"><table><thead><tr><th>زمان</th><th>مدیر</th><th>رویداد</th><th>جزئیات</th></tr></thead><tbody>{audit.map((entry, index) => <tr key={`${entry.created_at}-${index}`}><td>{entry.created_at}</td><td>{entry.admin_username}</td><td>{entry.action}</td><td>{entry.details}</td></tr>)}</tbody></table>{audit.length === 0 && <p>هنوز رویداد مدیریتی ثبت نشده است.</p>}</div>}
    {!loading && tab === 'settings' && <form className="admin-settings" onSubmit={(event) => void saveSettings(event)}>
      <label>سختی ربات<select value={settings.botDifficulty} onChange={(event) => setSettings({ ...settings, botDifficulty: event.target.value as Settings['botDifficulty'] })}><option value="easy">آسان</option><option value="balanced">متعادل</option><option value="hard">سخت</option></select></label>
      <label className="admin-toggle"><input type="checkbox" checked={settings.matchmakingEnabled} onChange={(event) => setSettings({ ...settings, matchmakingEnabled: event.target.checked })} /> صف مسابقه فعال باشد</label>
      <label className="admin-toggle"><input type="checkbox" checked={settings.maintenance} onChange={(event) => setSettings({ ...settings, maintenance: event.target.checked })} /> حالت نگهداری سایت</label>
      <label>پیام اطلاع‌رسانی برای بازیکنان<textarea maxLength={240} value={settings.announcement} onChange={(event) => setSettings({ ...settings, announcement: event.target.value })} placeholder="پیام اختیاری برای بازیکنان" /></label>
      <button className="primary-button" disabled={loading}>ذخیرهٔ تنظیمات</button>
    </form>}
  </section>;
}

const difficultyLabel: Record<Settings['botDifficulty'], string> = { easy: 'آسان', balanced: 'متعادل', hard: 'سخت' };
const statusLabel: Record<string, string> = { waiting: 'در انتظار', playing: 'در جریان', finished: 'پایان‌یافته' };
