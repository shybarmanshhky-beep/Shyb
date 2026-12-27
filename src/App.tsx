import { useEffect, useMemo, useState } from 'react';
import { lazy, Suspense } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { GameState, JoinOptions, Player, Territory } from './types';
import AdminDashboard from './AdminDashboard';

const defaultName = localStorage.getItem('openbattle-name') || '';
const playerKey = getPlayerKey();
const WorldMap = lazy(() => import('./WorldMap'));

function getPlayerKey() {
  const existing = localStorage.getItem('openbattle-player-key');
  if (existing) return existing;
  const key = crypto.randomUUID();
  localStorage.setItem('openbattle-player-key', key);
  return key;
}
const socket: Socket = io({ autoConnect: false, reconnection: true, auth: { playerKey, playerName: defaultName } });

type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
};

function App() {
  const [name, setName] = useState(defaultName);
  const [online, setOnline] = useState(0);
  const [connection, setConnection] = useState<'offline' | 'connecting' | 'online'>('offline');
  const [state, setState] = useState<GameState | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [roomCode, setRoomCode] = useState('');
  const [notice, setNotice] = useState('');
  const [queueing, setQueueing] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<InstallPrompt | null>(null);
  const [section, setSection] = useState<'home' | 'game' | 'rank' | 'admin'>('home');

  useEffect(() => {
    const onInstall = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as InstallPrompt);
    };
    window.addEventListener('beforeinstallprompt', onInstall);
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js');
    socket.connect();
    const connected = () => setConnection('online');
    const disconnected = () => setConnection('offline');
    const count = (value: number) => setOnline(value);
    const snapshot = (value: GameState) => {
      setState(value);
      localStorage.setItem('openbattle-current-room', value.roomId);
      if (value.status === 'playing') setQueueing(false);
      if (value.status !== 'waiting') setSection('game');
    };
    const waiting = () => {
      setQueueing(true);
      setNotice('در صف مسابقه هستید؛ به محض ورود حریف، بازی آغاز می‌شود.');
      setSection('game');
    };
    const cancelled = () => {
      setQueueing(false);
      setNotice('از صف مسابقه خارج شدی.');
    };
    const created = (code: string) => {
      setRoomCode(code);
      setNotice(`اتاق خصوصی ${code} ساخته شد؛ کد را برای دوستت بفرست.`);
      setSection('game');
    };
    const error = (message: string) => setNotice(message);
    const finished = () => setNotice('مسابقه به پایان رسید؛ نتیجه در گزارش میدان ثبت شده است.');
    const botCreated = () => setSection('game');
    const announcement = (value: string) => { if (value) setNotice(value); };
    socket.on('connect', connected);
    socket.on('disconnect', disconnected);
    socket.on('online:count', count);
    socket.on('game:state', snapshot);
    socket.on('matchmaking:waiting', waiting);
    socket.on('matchmaking:cancelled', cancelled);
    socket.on('room:created', created);
    socket.on('server:error', error);
    socket.on('game:finished', finished);
    socket.on('bot:created', botCreated);
    socket.on('game:announcement', announcement);
    return () => {
      window.removeEventListener('beforeinstallprompt', onInstall);
      socket.off('connect', connected);
      socket.off('disconnect', disconnected);
      socket.off('online:count', count);
      socket.off('game:state', snapshot);
      socket.off('matchmaking:waiting', waiting);
      socket.off('matchmaking:cancelled', cancelled);
      socket.off('room:created', created);
      socket.off('server:error', error);
      socket.off('game:finished', finished);
      socket.off('bot:created', botCreated);
      socket.off('game:announcement', announcement);
      socket.disconnect();
    };
  }, []);

  const me = state?.players.find((player) => player.id === playerKey);
  const selectedTerritory = state?.territories.find((territory) => territory.id === selected);
  const ownedCount = state?.territories.filter((territory) => territory.ownerId === me?.id).length ?? 0;
  const myRank = useMemo(() => {
    if (!state) return 0;
    return [...state.players].sort((a, b) => territoryScore(state, b) - territoryScore(state, a)).findIndex((player) => player.id === me?.id) + 1;
  }, [state, me?.id]);

  function ensureName(): string | null {
    const cleanName = name.trim().slice(0, 18);
    if (cleanName.length < 2) {
      setNotice('برای ورود، یک نام حداقل دوحرفی انتخاب کن.');
      return null;
    }
    localStorage.setItem('openbattle-name', cleanName);
    setName(cleanName);
    return cleanName;
  }

  function joinMatch(options: JoinOptions) {
    const cleanName = ensureName();
    if (!cleanName) return;
    socket.auth = { playerKey, playerName: cleanName };
    setNotice('');
    if (!socket.connected) {
      setNotice('اتصال به سرور برقرار نیست؛ کمی بعد دوباره تلاش کن.');
      return;
    }
    socket.emit('matchmaking:join', { ...options, name: cleanName });
  }

  function returnHome() {
    if (queueing) socket.emit('matchmaking:cancel');
    setQueueing(false);
    setSection('home');
  }

  function createRoom() {
    const cleanName = ensureName();
    if (!cleanName) return;
    socket.auth = { playerKey, playerName: cleanName };
    socket.emit('room:create', { name: cleanName });
  }

  function joinRoom() {
    const cleanName = ensureName();
    if (!cleanName) return;
    socket.auth = { playerKey, playerName: cleanName };
    socket.emit('room:join', { name: cleanName, roomCode: roomCode.trim().toUpperCase() });
  }

  function startBotGame() {
    const cleanName = ensureName();
    if (!cleanName) return;
    socket.auth = { playerKey, playerName: cleanName };
    socket.emit('bot:start', { name: cleanName });
  }

  async function installApp() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }

  function attackTarget(target: Territory) {
    if (!selectedTerritory || !me || selectedTerritory.ownerId !== me.id) {
      setNotice('برای حمله، ابتدا یکی از قلمروهای خودت را انتخاب کن.');
      return;
    }
    if (target.ownerId === me.id) {
      setSelected(target.id);
      return;
    }
    socket.emit('game:attack', { fromId: selectedTerritory.id, toId: target.id });
  }

  return (
    <div className="app-shell" dir="rtl">
      <aside className="sidebar">
        <button className="brand" onClick={returnHome} aria-label="بازگشت به صفحهٔ اصلی">
          <span className="brand-mark"><span /><span /><span /><span /></span>
          <span className="brand-copy"><b>میدان نبرد</b><small>استراتژی. اتحاد. پیروزی.</small></span>
        </button>
        <div className="side-caption">میدان فرماندهی</div>
        <nav className="main-nav" aria-label="ناوبری اصلی">
          <button className={section === 'home' ? 'nav-item active' : 'nav-item'} onClick={returnHome}><span>⌂</span> خانه</button>
          <button className={section === 'game' ? 'nav-item active' : 'nav-item'} onClick={() => state ? setSection('game') : setNotice('هنوز وارد مسابقه‌ای نشده‌ای.')}><span>◎</span> میدان بازی</button>
          <button className={section === 'rank' ? 'nav-item active' : 'nav-item'} onClick={() => setSection('rank')}><span>♜</span> رتبه‌بندی</button>
          <button className={section === 'admin' ? 'nav-item active' : 'nav-item'} onClick={() => setSection('admin')}><span>⚙</span> مدیریت</button>
        </nav>
        <div className="side-caption side-caption-spaced">اجتماع</div>
        <div className="online-card"><span className="live-dot" /><span><b>{online.toLocaleString('fa-IR')}</b> فرمانده آنلاین</span><span className="online-bars">▂▅▇</span></div>
        <div className="sidebar-bottom">
          <div className="season-card">
            <div className="season-icon">♜</div>
            <div><b>نسخهٔ آزمایشی</b><small>فصل رتبه‌بندی فعال نیست</small></div>
            <span className="season-arrow">←</span>
          </div>
          <button className="profile-mini" onClick={() => document.getElementById('commander-name')?.focus()}>
            <span className="avatar">ف</span>
            <span className="profile-name"><b>{name || 'فرمانده مهمان'}</b><small>پروفایل فرمانده</small></span>
            <span className="profile-menu">•••</span>
          </button>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb"><span>میدان نبرد</span><i>/</i><b>{section === 'game' ? 'میدان بازی' : section === 'rank' ? 'رتبه‌بندی' : section === 'admin' ? 'مدیریت' : 'صفحهٔ اصلی'}</b></div>
          <div className="top-actions">
            <span className={`connection ${connection}`}><i />{connection === 'online' ? 'سرور متصل' : connection === 'connecting' ? 'در حال اتصال' : 'اتصال قطع'}</span>
            {installPrompt && <button className="install-button" onClick={() => void installApp()}>نصب بازی</button>}
            <button className="icon-button" aria-label="اعلان‌ها" onClick={() => setNotice('در حال حاضر اعلان تازه‌ای نداری.')}>♧<span className="notification-dot" /></button>
            <button className="language-pill" onClick={() => setNotice('زبان بازی در حال حاضر فارسی است.')}>فا <span>⌄</span></button>
          </div>
        </header>

        {section === 'home' && <Home
          name={name}
          setName={setName}
          online={online}
          onQuick={() => joinMatch({ name: name.trim() })}
          onCreate={createRoom}
          roomCode={roomCode}
          setRoomCode={setRoomCode}
          onJoin={joinRoom}
          notice={notice}
          onBot={startBotGame}
        />}
        {section === 'game' && <GameView
          state={state}
          me={me}
          selected={selected}
          setSelected={(id) => {
            if (id === null) {
              setSelected(null);
              return;
            }
            if (selectedTerritory && state?.territories.find((item) => item.id === id)?.ownerId !== me?.id) {
              const target = state?.territories.find((item) => item.id === id);
              if (target) attackTarget(target);
            } else setSelected(id);
          }}
          onAttack={() => setSelected(null)}
          ownedCount={ownedCount}
          rank={myRank}
          queueing={queueing}
          notice={notice}
          onBack={returnHome}
          onQuick={() => joinMatch({ name: name.trim() })}
        />}
        {section === 'rank' && <RankView />}
        {section === 'admin' && <AdminDashboard onNotice={setNotice} />}
        <footer className="page-footer"><span>© ۱۴۰۵ میدان نبرد</span><span>ساخته‌شده برای فرماندهانی که عقب‌نشینی بلد نیستند.</span><button onClick={() => setNotice('برای گسترش قلمرو، یکی از خانه‌های خودت را انتخاب کن و سپس روی خانهٔ همسایه بزن. هر ۵ ثانیه نیرو و منبع می‌گیری؛ تصرف قلمرو ۲ منبع هزینه دارد.')}>راهنمای بازی</button></footer>
      </main>
      {notice && <div className="toast" role="status"><span>✦</span>{notice}<button onClick={() => setNotice('')} aria-label="بستن">×</button></div>}
    </div>
  );
}

type HomeProps = {
  name: string;
  setName: (name: string) => void;
  online: number;
  onQuick: () => void;
  onCreate: () => void;
  roomCode: string;
  setRoomCode: (code: string) => void;
  onJoin: () => void;
  notice: string;
  onBot: () => void;
};

function Home({ name, setName, online, onQuick, onCreate, roomCode, setRoomCode, onJoin, onBot }: HomeProps) {
  return (
    <div className="home-page">
      <div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-line" /> خوش آمدی به میدان، فرمانده <span className="spark">✦</span></div><h1>سرنوشت قلمرو را <em>تو رقم بزن.</em></h1><p className="welcome-copy">هوشمندانه گسترش پیدا کن، متحد شو و برای تاج‌وتخت بجنگ.<br />هر حرکت می‌تواند تاریخ را عوض کند.</p></div><div className="season-badge"><span>نسخهٔ آزمایشی</span><b>فصل رتبه‌بندی فعال نیست</b></div></div>

      <section className="hero-card">
        <div className="hero-grid" />
        <div className="hero-content">
          <div className="hero-tag"><span /> دنیای تازه، نبردی تازه</div>
          <h2>قلمروت را بساز.<br /><span>افسانه‌ات را زندگی کن.</span></h2>
          <p>فرماندهی ارتش را به‌دست بگیر و در نبردی زنده،<br />قلمروهای ناشناخته را یکی‌یکی فتح کن.</p>
          <div className="hero-actions"><button className="primary-button" onClick={onQuick}>ورود به نبرد <span>←</span></button>          <div className="hero-proof"><span><b>{online.toLocaleString('fa-IR')}</b> فرمانده آنلاین</span></div></div>
        </div>
        <div className="hero-art" aria-hidden="true"><div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" /><div className="hero-sigil"><div className="sigil-inner">♜</div><span className="sigil-star star-one">✦</span><span className="sigil-star star-two">✧</span></div><div className="territory-chip chip-one"><span /> دژ آذر</div><div className="territory-chip chip-two"><span /> مرز شمالی</div><div className="territory-chip chip-three"><span /> دشت سپید</div></div>
        <div className="hero-index"><b>نسخهٔ آزمایشی</b><i /></div>
      </section>

      <section className="play-panel">
        <div className="panel-heading"><div><span className="section-label">آماده‌ای فرمانده؟</span><h3>مسیرت را به سوی پیروزی انتخاب کن</h3></div><span className="panel-emblem">⚔</span></div>
        <div className="play-grid">
          <div className="play-option primary-option">
            <div className="option-top"><span className="option-icon crossed">⚔</span><span className="option-status">پیشنهاد ما</span></div>
            <h4>نبرد سریع</h4><p>وارد صف شو؛ مسابقه با اتصال فرماندهٔ دوم آغاز می‌شود.</p><button onClick={onQuick}>پیدا کردن حریف <span>←</span></button><div className="option-foot"><i /> صف زندهٔ دونفره</div>
          </div>
          <div className="play-option">
            <div className="option-top"><span className="option-icon">♧</span><span className="option-mini-label">دعوت از همراهان</span></div>
            <h4>اتاق خصوصی</h4><p>یک میدان اختصاصی بساز و دوستانت را دعوت کن.</p><button className="secondary-action" onClick={onCreate}>ساخت اتاق <span>←</span></button><div className="option-foot">اتاق اختصاصی · کد ۶ رقمی</div>
          </div>
          <div className="play-option">
            <div className="option-top"><span className="option-icon">⌘</span><span className="option-mini-label">کد دعوت داری؟</span></div>
            <h4>ورود به اتاق</h4><p>با کد فرماندهی، مستقیم وارد نبرد دوستانه شو.</p><div className="join-row"><input aria-label="کد اتاق" placeholder="مثلاً A4K2Q9" maxLength={6} value={roomCode} onChange={(event) => setRoomCode(event.target.value.toUpperCase())} /><button aria-label="ورود به اتاق" onClick={onJoin}>←</button></div><div className="option-foot">کد را از میزبان اتاق بگیر</div>
          </div>
          <div className="play-option bot-option">
            <div className="option-top"><span className="option-icon purple">♟</span><span className="option-mini-label">حریف همیشه آماده</span></div>
            <h4>نبرد با ربات</h4><p>بدون انتظار بازی کن؛ سختی حریف از تنظیمات مدیر می‌آید.</p><button className="secondary-action" onClick={onBot}>شروع نبرد تک‌نفره <span>←</span></button><div className="option-foot"><i /> بازی و نتیجه روی سرور ذخیره می‌شود</div>
          </div>
        </div>
        <div className="commander-row">
          <label className="commander-input"><span>نام فرمانده</span><input id="commander-name" placeholder="نامت را وارد کن..." value={name} maxLength={18} onChange={(event) => setName(event.target.value)} /><i>✎</i></label>
          <label className="size-select"><span>اندازهٔ میدان</span><input value="دوئل · ۲ نفر" readOnly /></label>
          <div className="integrity-note"><span>◈</span> قوانین بازی سمت سرور اجرا می‌شوند.</div>
        </div>
      </section>

      <section className="bottom-grid">
        <div className="feature-card"><div className="feature-icon">♜</div><div><b>نقشه‌ای زنده</b><p>هیچ دو نبردی شبیه هم نیست.</p></div><span>۰۱</span></div>
        <div className="feature-card"><div className="feature-icon green">♧</div><div><b>تصمیم‌های سرنوشت‌ساز</b><p>منابع را مدیریت کن؛ هر ارتش هزینه دارد.</p></div><span>۰۲</span></div>
        <div className="feature-card"><div className="feature-icon purple">✧</div><div><b>نبرد رو در رو</b><p>با حریف واقعی رقابت کن، نه با شانس.</p></div><span>۰۳</span></div>
      </section>
    </div>
  );
}

function GameView({ state, me, selected, setSelected, onAttack, ownedCount, rank, queueing, notice, onBack, onQuick }: {
  state: GameState | null;
  me: Player | undefined;
  selected: string | null;
  setSelected: (id: string | null) => void;
  onAttack: () => void;
  ownedCount: number;
  rank: number;
  queueing: boolean;
  notice: string;
  onBack: () => void;
  onQuick: () => void;
}) {
  if (!state && queueing) return <section className="game-empty"><span className="empty-emblem"><span className="spinner" /></span><h2>در حال پیدا کردن حریف</h2><p>به محض ورود فرماندهٔ دوم، مسابقه آغاز می‌شود. می‌توانی هر زمان جستجو را لغو کنی.</p><button className="cancel-button" onClick={onBack}>لغو جستجو</button></section>;
  if (!state) return <section className="game-empty"><span className="empty-emblem">⚔</span><h2>میدان هنوز آماده نیست</h2><p>برای شروع نبرد، از صفحهٔ اصلی وارد صف مسابقه شو یا یک اتاق بساز.</p><button className="primary-button" onClick={onQuick}>پیدا کردن حریف <span>←</span></button><button className="text-action" onClick={onBack}>بازگشت به خانه</button></section>;
  const chosen = state.territories.find((territory) => territory.id === selected);
  return <div className="game-page">
    <div className="game-header"><div><button className="back-link" onClick={onBack}>← بازگشت</button><div className="eyebrow"><span className="eyebrow-line" /> میدان نبرد · {state.roomId}</div><h1>{state.status === 'waiting' ? 'در انتظار فرماندهان...' : state.status === 'finished' ? 'نبرد به پایان رسید' : 'نبرد برای قلمرو'}</h1></div><div className="match-clock"><span className="live-dot" />{state.status === 'playing' ? formatTime(state.startedAt) : state.status === 'waiting' ? 'آماده‌باش' : 'پایان نبرد'}</div></div>
    <div className="game-layout">
      <section className="map-panel">
        <div className="map-toolbar"><div><span className="section-label">نقشهٔ نبرد</span><b>سرزمین‌های ناشناخته</b></div><div className="map-tools"><span>کشیدن · پینچ یا اسکرول برای بزرگ‌نمایی</span><button aria-label="پاک‌کردن انتخاب" onClick={() => setSelected(null)}>×</button></div></div>
        {state.status === 'waiting' && <div className="waiting-banner"><span className="spinner" /> منتظر ورود فرماندهٔ دوم هستیم… <span>می‌توانی کد اتاق <b>{state.roomId}</b> را به اشتراک بگذاری.</span></div>}
        <Suspense fallback={<div className="map-loading">در حال آماده‌سازی نقشه…</div>}><WorldMap state={state} selectedId={selected} onSelect={setSelected} /></Suspense>
        <div className="map-legend"><span><i className="legend-you" /> قلمرو تو</span><span><i className="legend-enemy" /> حریف</span><span><i className="legend-neutral" /> سرزمین آزاد</span><span className="map-territory-count">{state.territories.length} قلمرو</span></div>
      </section>
      <aside className="game-aside">
        <div className="game-side-card"><div className="aside-title"><b>فرماندهان</b><span>{state.players.length}/۲</span></div><div className="player-list">{state.players.map((player) => <div className="player-row" key={player.id}><span className="player-color" style={{ background: player.color }} /><span className="player-name">{player.name}{player.id === me?.id && <small> (تو)</small>}</span><span className={player.connected ? 'player-live' : 'player-disconnected'}>{player.connected ? 'آنلاین' : 'قطع'}</span></div>)}</div></div>
        <div className="game-side-card"><div className="aside-title"><b>وضعیت تو</b><span className="rank-chip">رتبهٔ {rank || '—'}</span></div><div className="stat-grid"><div><span>قلمروها</span><b>{ownedCount.toLocaleString('fa-IR')}</b></div><div><span>ارتش</span><b>{(state.territories.filter((territory) => territory.ownerId === me?.id).reduce((sum, territory) => sum + territory.army, 0)).toLocaleString('fa-IR')}</b></div><div><span>منابع</span><b>{(me?.resources ?? 0).toLocaleString('fa-IR')} <small>◈</small></b></div><div><span>حالت</span><b className="status-value">{me?.eliminated ? 'حذف‌شده' : state.status === 'playing' ? 'در نبرد' : 'آماده'}</b></div></div></div>
        <div className="game-side-card command-card"><div className="aside-title"><b>فرمان حمله</b><span className="command-icon">⚔</span></div><p>قلمرو خودت را انتخاب کن، بعد روی قلمرو همسایه کلیک کن تا حمله آغاز شود.</p><div className="selected-territory">{chosen ? <><span className="selection-mark" /> قلمرو انتخاب‌شده <b>{chosen.ownerId === me?.id ? 'تحت فرمان تو' : 'قلمرو آزاد / دشمن'}</b></> : 'هنوز قلمرویی انتخاب نشده'}</div><button className="attack-button" onClick={onAttack} disabled={!chosen}>پاک‌کردن انتخاب <span>×</span></button><small className="command-foot">هر حمله از نیروهای همان قلمرو استفاده می‌کند.</small></div>
        <div className="game-side-card log-card"><div className="aside-title"><b>گزارش میدان</b><span className="live-dot" /></div><div className="battle-log">{state.log.slice(-4).reverse().map((line, index) => <div key={`${line}-${index}`}><i />{line}</div>)}</div></div>
      </aside>
    </div>
    {notice && <p className="inline-notice">{notice}</p>}
  </div>;
}

function RankView() {
  return <section className="rank-page"><div className="eyebrow"><span className="eyebrow-line" /> تالار فرماندهان</div><h1>رتبه‌بندی <em>فرمانروایان</em></h1><div className="empty-ranking"><span>♜</span><h2>فصل رقابتی هنوز آغاز نشده</h2><p>رتبه‌بندی واقعی پس از راه‌اندازی پایگاه داده و ثبت نتایج مسابقات نمایش داده می‌شود.</p><div className="rank-note">این نسخه آمار یا رتبهٔ ساختگی نشان نمی‌دهد.</div></div></section>;
}

function territoryScore(state: GameState, player: Player) {
  return state.territories.filter((territory) => territory.ownerId === player.id).length;
}

function formatTime(startedAt: number | null) {
  if (!startedAt) return '۰۰:۰۰';
  const seconds = Math.floor((Date.now() - startedAt) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export default App;
