// Online races for SaltySails Play, over Supabase Realtime (no database: just
// realtime channels, nothing is stored).
//
//  - Lobby: a channel where every open room is announced (presence), so anyone
//    with the app can see the rooms and join one; or join with the 4-letter code
//    or a link (…/play/#ABCD).
//  - Room: a channel per race (`room:CODE`). Players show up by presence. The
//    player who made the room is the host: their phone runs the race and sends a
//    snapshot of it about once a second. Every other phone runs its own copy of
//    the race between snapshots (the wind is the same everywhere, so the copies
//    agree closely) and eases its boats to the host's positions when a snapshot
//    comes. TACK/GYBE and GO presses go to everyone: the host's race uses them,
//    the other phones show them at once.
//
// Messages (broadcast): setup (host → all: lesson, course, fleet, countdown),
// snap (host → all), hb (host heartbeat while no snapshots go), pause, away
// (the host's app went to the background), end, cmd (player → all), need
// (a phone that missed the set-up asks for it again).
//
// Free tier: about 1 message a second from the host while racing, a few from
// each player per race. The key below is Supabase's *publishable* key: it is
// meant to be in the page.
import { MAX_PLAYERS, esc, cleanName, newCode, parseCode, playersFrom, seats, colourOf, initial, boatLetters, buildFleet, roomsFrom, cleanSetup, resultsFrom, ordinal } from './net-core.js';
import { STRATEGIES, SCENARIOS } from '../sim.js';
import { BOAT_PRESETS } from '../race.js';

const SUPABASE_URL = 'https://zyyezejolhmbdznilqzn.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Ih0TPNxiz5TEm_OTCZN5wA_qHg5pZMX';
const SNAP_MS = 1000; // host → players: a snapshot a second (the copies run in between)
const HB_MS = 2500; // host heartbeat when no snapshots go (paused, counting down)
const SILENT_MS = 5000; // no word from the host's phone this long: it's asleep or offline
const GONE_MS = 12000; // the host not in the room this long: the room is closed
const COUNTDOWN_MS = 5000;
// localStorage 'ss.netDebug' = true: log the messages in the console
const DEBUG = (() => {
  try {
    return localStorage.getItem('ss.netDebug') === 'true';
  } catch {
    return false;
  }
})();
const KNOWN = { strategies: Object.keys(STRATEGIES), boats: Object.keys(BOAT_PRESETS), scenarios: SCENARIOS.map((s) => s.id) };

const clock = (min) => {
  const s = Math.round(Math.abs(min) * 60);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

let clientPromise = null;
/** Load the Supabase client (vendored, so it works offline once cached) and connect. */
function client() {
  if (!clientPromise)
    clientPromise = new Promise((resolve, reject) => {
      const done = () => resolve(window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { realtime: { params: { eventsPerSecond: 10 } } }));
      if (window.supabase?.createClient) return done();
      const s = document.createElement('script');
      s.src = '/vendor/supabase/supabase.js';
      s.onload = done;
      s.onerror = () => {
        clientPromise = null;
        s.remove();
        reject(new Error('could not load the online library'));
      };
      document.head.appendChild(s);
    });
  return clientPromise;
}

export function initOnline({ store, toast, course, sim: simUi, selectTab }) {
  const root = document.getElementById('net-root');
  const me = {
    id: store.get('playId', null) ?? `p${Math.random().toString(36).slice(2, 10)}`,
    name: cleanName(store.get('playName', '')),
    autoLay: store.get('playAutoLay', true),
  };
  store.set('playId', me.id);
  const opts = { speed: 2, ai: true, ...store.get('playNetOpts', {}) };

  let sb = null;
  let lobby = null; // lobby channel
  let lobbyOn = false;
  let rooms = []; // open rooms (from lobby presence)
  let announced = '';
  let room = null; // the room we are in (see enter())
  let tabOn = false;
  let ticker = null;
  let wake = null;

  // ---------------------------------------------------------------- overlay on the chart
  const overlay = document.createElement('div');
  overlay.id = 'net-overlay';
  overlay.innerHTML = '<div class="net-banner" hidden></div><div class="net-count" hidden></div><div class="net-card" hidden></div>';
  document.body.appendChild(overlay);
  const [banner, countEl, card] = overlay.children;
  card.addEventListener('click', (e) => {
    if (e.target.closest('[data-act="close"]')) card.hidden = true;
    if (e.target.closest('[data-act="again"]')) start();
  });

  // ---------------------------------------------------------------- lobby
  async function connect() {
    if (lobby) return true;
    try {
      sb = await client();
    } catch (e) {
      render(`Can't go online: ${e.message}. Check the connection and open this tab again.`);
      return false;
    }
    if (lobby) return true;
    lobby = sb.channel('lobby', { config: { presence: { key: me.id } } });
    lobby
      .on('presence', { event: 'sync' }, () => {
        rooms = roomsFrom(lobby.presenceState());
        render();
      })
      .subscribe((status) => {
        lobbyOn = status === 'SUBSCRIBED';
        if (lobbyOn) {
          announced = ''; // a reconnect: announce the room again
          announce();
        }
        render();
      });
    return true;
  }
  /** Host: announce (or update) the room in the lobby, when something changed. */
  function announce() {
    if (!room?.host || !lobbyOn) return;
    const cfg = room.cfg ?? simUi.onlineSetup();
    const info = { code: room.code, host: me.name, title: cfg.title, boat: BOAT_PRESETS[cfg.boat]?.label ?? cfg.boat, n: room.players.length, status: room.status === 'countdown' ? 'racing' : room.status, at: room.at };
    const key = JSON.stringify(info);
    if (key === announced) return;
    announced = key;
    lobby.track(info).catch(() => (announced = ''));
  }

  // ---------------------------------------------------------------- rooms
  async function create() {
    if (!checkName()) return;
    if (!course.getCourse()) {
      toast('Lay a course first (Course tab)');
      selectTab('course');
      return;
    }
    if (!(await connect())) return;
    await enter(newCode(rooms.map((r) => r.code)), true);
  }
  async function join(code) {
    if (!checkName()) return;
    if (room?.code === code) return;
    if (!(await connect())) return;
    await enter(code, false);
  }
  function checkName() {
    const input = root.querySelector('#net-name');
    if (input) me.name = cleanName(input.value);
    store.set('playName', me.name);
    if (!me.name) {
      toast('Write your name (or a nickname) first');
      root.querySelector('#net-name')?.focus();
      return false;
    }
    return true;
  }

  async function enter(code, host, tries = 0) {
    if (room) await leave();
    const channel = sb.channel(`room:${code}`, { config: { presence: { key: me.id }, broadcast: { self: false, ack: false } } });
    const now = Date.now();
    room = {
      code,
      host,
      tries,
      channel,
      conn: 'connecting',
      players: [],
      status: host ? 'waiting' : 'joining',
      at: now, // when I came in: my place in the queue for a boat
      joinedAt: now,
      hostSeenAt: now,
      hostMsgAt: now,
      lastSent: 0,
      lastSnap: 0,
      lastSetup: 0,
      lastNeed: 0,
      cfg: null,
      course: null,
      raceId: null,
      fleetIds: new Set(),
      known: new Set(),
      autoed: new Set(),
      started: false, // the race is set up on this phone (shown on the chart)
      paused: false,
      away: false,
      silent: false,
      results: null,
      countEnd: 0,
    };
    const r = room;
    const on = (event, fn) =>
      channel.on('broadcast', { event }, ({ payload }) => {
        if (DEBUG) console.log('online <-', event, JSON.stringify(payload).length);
        if (room !== r || !payload || typeof payload !== 'object') return;
        try {
          fn(payload);
        } catch (e) {
          console.warn('online: bad message', event, e);
        }
      });
    channel.on('presence', { event: 'sync' }, () => room === r && onPresence());
    on('setup', onSetup);
    on('snap', onSnap);
    on('hb', onHeartbeat);
    on('pause', (p) => {
      if (r.host || p.r !== r.raceId) return;
      hostSpoke();
      r.paused = !!p.on;
      hold();
      render();
    });
    on('away', (p) => {
      if (r.host) return;
      hostSpoke();
      r.away = !!p.on;
      hold();
      render();
    });
    on('cmd', (p) => {
      if (p.r !== r.raceId || typeof p.id !== 'string' || !r.fleetIds.has(p.id) || !['tack', 'go', 'steer', 'turn'].includes(p.a)) return;
      if ((p.a === 'steer' || p.a === 'turn') && !Number.isFinite(p.d)) return;
      simUi.command(p.id, p.a, p.d);
    });
    on('need', () => {
      if (r.host && r.started && r.status !== 'finished') sendSetup();
    });
    on('end', (p) => {
      if (r.host) return;
      if (p.close) {
        toast('The host closed the room');
        leave();
      } else if (r.started && p.r === r.raceId) {
        toast('The host ended the race');
        stopRace(r);
        r.status = 'waiting';
        render();
      }
    });
    channel.subscribe(async (status) => {
      if (room !== r) return;
      if (status === 'SUBSCRIBED') {
        r.conn = 'on';
        await channel.track({ name: me.name, autoLay: me.autoLay, host, at: r.at }).catch(() => {});
        if (host) announce();
        // back after a lost connection mid-race: make sure we have the race
        if (!host && r.started) send('need', { r: r.raceId });
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') r.conn = 'lost';
      render();
    });
    history.replaceState(null, '', `#${code}`);
    clearInterval(ticker);
    ticker = setInterval(tick, 1000);
    render();
  }

  async function leave() {
    const r = room;
    if (!r) return;
    room = null;
    clearInterval(ticker);
    // tell everyone the room is closed (wait a moment for it to go out, but not long: the page may be closing)
    if (r.host && r.conn === 'on') await Promise.race([r.channel.send({ type: 'broadcast', event: 'end', payload: { close: true } }).catch(() => {}), new Promise((ok) => setTimeout(ok, 400))]);
    if (r.host) {
      announced = '';
      lobby?.untrack().catch(() => {});
    }
    if (r.started) stopRace(r);
    r.channel.untrack().catch(() => {});
    sb?.removeChannel(r.channel);
    if (parseCode(location.hash)) history.replaceState(null, '', location.pathname + location.search);
    showOverlay();
    render();
  }

  function send(event, payload) {
    if (!room || room.conn !== 'on') return;
    room.lastSent = Date.now();
    if (DEBUG) console.log('online ->', event, JSON.stringify(payload).length);
    room.channel.send({ type: 'broadcast', event, payload }).catch(() => {});
  }

  function onPresence() {
    const r = room;
    r.players = playersFrom(r.channel.presenceState());
    const now = Date.now();
    const hosts = r.players.filter((p) => p.host);
    if (hosts.length) r.hostSeenAt = now;
    if (r.host) {
      // Someone else made a room with this code first: make another one.
      const clash = hosts.find((p) => p.id !== me.id && (p.at < r.at || (p.at === r.at && p.id < me.id)));
      if (clash && r.status === 'waiting' && r.tries < 3) {
        toast('That room code was just taken — making another one');
        enter(newCode([...rooms.map((x) => x.code), r.code]), true, r.tries + 1);
        return;
      }
      const ids = new Set(r.players.map((p) => p.id));
      if (r.started && r.status !== 'finished') {
        // someone new (or back): send them the race
        if ([...ids].some((id) => !r.known.has(id))) sendSetup();
        // a sailor left mid-race: their boat sails itself home
        for (const id of r.fleetIds)
          if (!ids.has(id) && !r.autoed.has(id) && id !== me.id) {
            r.autoed.add(id);
            simUi.command(id, 'auto');
          }
      }
      r.known = ids;
      announce();
    } else if (r.status === 'joining' && hosts.length) r.status = 'waiting';
    render();
  }

  /** Every second: the host's heartbeat; guests watch for a sleeping or vanished host. */
  function tick() {
    const r = room;
    if (!r) return;
    const now = Date.now();
    if (r.host) {
      if (r.started && r.status !== 'finished' && now - r.lastSent > HB_MS) send('hb', { r: r.raceId, paused: r.paused, status: r.status });
      if (r.status === 'countdown') showOverlay();
      return;
    }
    if (!r.players.some((p) => p.host) && now - r.hostSeenAt > GONE_MS) {
      toast(r.status === 'joining' ? `There is no room ${r.code} — check the code` : 'The host has left — the room is closed', 5000);
      leave();
      return;
    }
    const silent = r.started && r.status !== 'finished' && now - r.hostMsgAt > SILENT_MS;
    if (silent !== r.silent) {
      r.silent = silent;
      hold();
      render();
    }
    if (r.status === 'countdown') showOverlay();
  }

  // ---------------------------------------------------------------- the race
  /** Host: start (or start again) a race with everyone in the room. */
  function start() {
    const r = room;
    if (!r?.host || r.status === 'countdown' || r.status === 'racing') return;
    const setup = simUi.onlineSetup();
    if (!course.getCourse()) {
      toast('Lay a course first (Course tab)');
      return;
    }
    if (!setup.coastReady) {
      toast('Loading the coastline and tide table — try again in a moment');
      return;
    }
    const { computers, coastReady, ...cfg } = setup; // eslint-disable-line no-unused-vars
    r.cfg = { ...cfg, fleet: buildFleet(r.players, opts.ai ? computers : []), speed: opts.speed };
    r.course = course.getCourse();
    r.raceId = `${r.code}-${Date.now().toString(36)}`;
    r.fleetIds = new Set(r.cfg.fleet.filter((e) => typeof e === 'object').map((e) => e.id));
    r.autoed = new Set();
    r.known = new Set(r.players.map((p) => p.id));
    r.paused = false;
    r.results = null;
    r.status = 'countdown';
    r.countEnd = Date.now() + COUNTDOWN_MS;
    sendSetup(true);
    begin('host');
    announce();
    render();
  }

  /** Host: the race as it is now, for everyone (and late joiners). */
  function sendSetup(force = false) {
    const r = room;
    const now = Date.now();
    if (!force && now - r.lastSetup < 1000) {
      clearTimeout(r.setupTimer);
      r.setupTimer = setTimeout(() => room === r && r.started && sendSetup(true), 1000);
      return;
    }
    r.lastSetup = now;
    send('setup', { cfg: r.cfg, course: r.course, raceId: r.raceId, countdown: r.status === 'countdown' ? Math.max(0, r.countEnd - now) : 0, paused: r.paused });
  }

  function onSetup(m) {
    const r = room;
    if (r.host) return;
    hostSpoke();
    const s = cleanSetup(m, KNOWN);
    if (!s) return console.warn('online: a set-up we cannot sail');
    if (r.started && s.raceId === r.raceId) return; // already sailing this one
    r.cfg = s.cfg;
    r.course = s.course;
    r.raceId = s.raceId;
    r.fleetIds = new Set(s.cfg.fleet.filter((e) => typeof e === 'object').map((e) => e.id));
    r.paused = s.paused;
    r.results = null;
    r.status = s.countdown > 0 ? 'countdown' : 'racing';
    r.countEnd = Date.now() + s.countdown;
    course.setCourse(s.course);
    begin('guest');
    if (r.status === 'racing') toast(r.fleetIds.has(me.id) ? 'The race is on — your boat is the one marked YOU' : 'You joined after the start: watching this race. You sail in the next one.', 4000);
    render();
  }

  /** Set the race up on this phone; it starts after the countdown. */
  function begin(role) {
    const r = room;
    r.started = true;
    r.lastSnap = 0;
    r.hostMsgAt = Date.now();
    r.silent = false;
    simUi.startOnline({
      role,
      cfg: r.cfg,
      myId: me.id,
      hold: true,
      send: (cmd) => send('cmd', { ...cmd, id: me.id, r: r.raceId }),
      setPaused: (on) => {
        r.paused = on;
        send('pause', { on, r: r.raceId });
        render();
      },
      onFrame: role === 'host' ? onFrame : null,
    });
    keepAwake(true);
    collapseSheet(true);
    card.hidden = true;
    if (r.status === 'countdown') {
      clearTimeout(r.countTimer);
      r.countTimer = setTimeout(go, Math.max(0, r.countEnd - Date.now()));
      showOverlay();
    } else go();
  }
  function go() {
    const r = room;
    if (!r?.started || r.status === 'finished') return;
    clearTimeout(r.countTimer);
    const wasCounting = r.status === 'countdown';
    r.status = 'racing';
    hold();
    if (wasCounting) {
      countEl.textContent = 'GO!';
      countEl.hidden = false;
      setTimeout(() => {
        if (countEl.textContent === 'GO!') countEl.hidden = true;
      }, 1000);
    }
    if (r.host) announce();
    render();
  }
  /** Pause this phone's copy when the host paused, the host's phone is away or silent. */
  function hold() {
    const r = room;
    if (!r?.started || r.status === 'countdown' || r.status === 'finished') return;
    simUi.pauseOnline(r.paused || (!r.host && (r.away || r.silent)));
    showOverlay();
  }

  /** Host: each frame of the race (send a snapshot now and then, and at the end). */
  function onFrame(sim, final) {
    const r = room;
    if (!r?.host) return;
    const now = performance.now();
    if (!final && now - r.lastSnap < SNAP_MS) return;
    r.lastSnap = now;
    const s = sim.snapshot();
    if (final) s.done = true;
    const id = r.raceId;
    send('snap', { r: id, s });
    if (final) {
      // the last one matters: send it again in case it was lost (unless a new race has started)
      setTimeout(() => room === r && r.raceId === id && send('snap', { r: id, s }), 1500);
      finished();
    }
  }

  function onSnap(p) {
    const r = room;
    if (r.host) return;
    hostSpoke();
    if (p.r !== r.raceId || !r.started) return needSetup();
    if (r.status === 'countdown') go(); // the host's clock ran out first
    if (r.status === 'finished') return;
    if (r.silent || r.away) {
      r.silent = r.away = false;
      hold();
    }
    simUi.applySnapshot(p.s);
    if (p.s?.done) finished();
  }
  function onHeartbeat(p) {
    const r = room;
    if (r.host) return;
    hostSpoke();
    if (p.r && p.r !== r.raceId) return needSetup();
    if (!r.started) return;
    // A heartbeat while racing and not paused means the host's race isn't moving
    // (its app is in the background: timers run, the race doesn't).
    const stuck = p.status === 'racing' && !p.paused;
    if (!!p.paused !== r.paused || stuck !== r.away) {
      r.paused = !!p.paused;
      r.away = stuck;
      hold();
      render();
    }
  }
  function hostSpoke() {
    room.hostMsgAt = room.hostSeenAt = Date.now();
    if (room.silent) {
      room.silent = false;
      hold();
      render();
    }
  }
  function needSetup() {
    const r = room;
    if (Date.now() - r.lastNeed < 3000) return;
    r.lastNeed = Date.now();
    send('need', {});
  }

  function finished() {
    const r = room;
    if (!r || r.status === 'finished') return;
    r.status = 'finished';
    const sim = simUi.getSim();
    r.results = sim ? resultsFrom(sim.ranking()) : [];
    keepAwake(false);
    if (r.host) announce();
    showResults();
    render();
  }

  /** Stop the race on this phone and go back to your own course. */
  function stopRace(r) {
    clearTimeout(r.countTimer);
    r.started = false;
    r.results = null;
    simUi.stopOnline();
    course.setCourse(store.get('playCourse', null));
    keepAwake(false);
    card.hidden = true;
    countEl.hidden = true;
  }
  /** Host: end the race now (everyone stays in the room). */
  function endRace() {
    const r = room;
    if (!r?.host) return;
    send('end', { r: r.raceId });
    stopRace(r);
    r.status = 'waiting';
    announce();
    render();
  }

  // ---------------------------------------------------------------- phone things
  async function keepAwake(on) {
    try {
      if (on && !wake && navigator.wakeLock && document.visibilityState === 'visible') {
        wake = await navigator.wakeLock.request('screen');
        wake.addEventListener('release', () => (wake = null));
      } else if (!on && wake) {
        const w = wake;
        wake = null;
        await w.release();
      }
    } catch {
      /* not allowed here: the screen may go off */
    }
  }
  document.addEventListener('visibilitychange', () => {
    const r = room;
    if (!r) return;
    const hidden = document.visibilityState === 'hidden';
    if (r.host && r.started && r.status !== 'finished') send('away', { on: hidden });
    if (!hidden && r.started && r.status !== 'finished') {
      keepAwake(true);
      if (!r.host) r.hostMsgAt = Date.now(); // give the host a moment to be heard again
    }
  });
  function collapseSheet(on) {
    if (document.body.classList.contains('sheet-collapsed') !== on) document.getElementById('sheet-toggle')?.click();
  }

  // ---------------------------------------------------------------- overlay
  function showOverlay() {
    const r = room;
    let msg = '';
    if (r) {
      if (r.conn === 'lost') msg = 'Connection lost — reconnecting…';
      else if (r.started && r.status !== 'finished') {
        if (!r.host && r.away) msg = "The host's app is in the background — the race waits until they're back";
        else if (!r.host && r.silent) msg = "No word from the host's phone — it may have gone to sleep. The race waits for it.";
        else if (r.paused) msg = r.host ? 'Paused — press Continue to race on' : 'The host paused the race';
        else if (!r.host && !r.fleetIds.has(me.id)) msg = 'Watching — you sail in the next race';
      }
    }
    // the lesson's Start/Pause button waits for the countdown
    document.body.classList.toggle('net-counting', r?.status === 'countdown');
    banner.textContent = msg;
    banner.hidden = !msg;
    if (r?.status === 'countdown') {
      const s = Math.max(1, Math.ceil((r.countEnd - Date.now()) / 1000));
      countEl.innerHTML = `<small>Race starts in</small>${s}`;
      countEl.hidden = false;
    } else if (countEl.textContent !== 'GO!') countEl.hidden = true;
  }

  function resultsTable(res) {
    return `<table class="rc-tbl net-results"><thead><tr><th>#</th><th>Boat</th><th>Time</th><th>Behind</th></tr></thead><tbody>${res
      .map(
        (x) => `<tr class="${x.id === me.id ? 'sim-me' : ''}"><td>${x.place}</td>
        <td><span class="sim-dot" style="background:${esc(x.color)}">${esc(x.short)}</span> ${esc(x.label)}${x.id === me.id ? ' <b>(you)</b>' : x.player ? '' : ' <span class="muted small">computer</span>'}</td>
        <td>${x.time != null ? clock(x.time) : 'DNF'}</td><td>${x.gap ? `+${clock(x.gap)}` : x.time != null ? '—' : ''}</td></tr>`,
      )
      .join('')}</tbody></table>`;
  }
  function showResults() {
    const r = room;
    if (!r?.results) return;
    const mine = r.results.find((x) => x.id === me.id);
    const head = mine ? (mine.time != null ? `You came ${ordinal(mine.place)} of ${r.results.length}` : 'You did not finish') : 'Race finished';
    card.innerHTML = `<h3>🏁 ${esc(head)}</h3>${resultsTable(r.results)}
      <div class="row">${r.host ? '<button class="primary" data-act="again">Race again</button>' : '<span class="muted small grow">The host can start another race in this room.</span>'}<button data-act="close">Close</button></div>`;
    card.hidden = false;
  }

  // ---------------------------------------------------------------- the panel
  // Built once per view, then only the changing parts are updated, so typing in
  // a field isn't wiped out by a presence update.
  let viewKey = '';
  let actionsKey = '';
  function render(note = '') {
    showOverlay();
    if (!root) return;
    const key = room ? `room:${room.code}:${room.host}` : 'lobby';
    if (key !== viewKey) {
      viewKey = key;
      actionsKey = '';
      if (room) buildRoom();
      else buildLobby();
    }
    if (room) updateRoom();
    else updateLobby(note);
  }

  function buildLobby() {
    root.innerHTML = `
      <p class="sim-header" id="net-note" hidden></p>
      <div class="form-grid">
        <label>Your name <input id="net-name" maxlength="16" autocomplete="nickname" placeholder="First name or nickname" value="${esc(me.name)}"></label>
        <label>Join with a code <span class="row"><input id="net-code" maxlength="4" placeholder="ABCD" autocapitalize="characters" autocomplete="off" style="text-transform:uppercase"><button id="net-join">Join</button></span></label>
      </div>
      <label class="check"><input type="checkbox" id="net-autolay" ${me.autoLay ? 'checked' : ''}> <span>Tack on the laylines for me</span></label>
      <button id="net-create" class="primary">Create a race room</button>
      <p class="muted small">A room sails the lesson, boat and settings on your <b>Sail</b> tab, on your <b>Course</b>. Your phone runs the race for everyone, so keep the app open on screen until the end.</p>
      <h3>Open rooms</h3>
      <div id="net-rooms"></div>
      <p class="muted small">Rooms are public: anyone with the app can see a room, its host's name and the sailors in it. Use a first name or a nickname. Nothing is stored — a room is gone when its host leaves. Up to ${MAX_PLAYERS} sailors a race; more can watch.</p>`;
    root.querySelector('#net-create').onclick = create;
    const joinTyped = () => {
      const c = parseCode(root.querySelector('#net-code').value);
      if (c) join(c);
      else toast('A room code is 4 letters');
    };
    root.querySelector('#net-join').onclick = joinTyped;
    root.querySelector('#net-code').onkeydown = (e) => e.key === 'Enter' && joinTyped();
    root.querySelector('#net-name').onchange = (e) => store.set('playName', (me.name = cleanName(e.target.value)));
    root.querySelector('#net-autolay').onchange = (e) => store.set('playAutoLay', (me.autoLay = e.target.checked));
    root.querySelector('#net-rooms').onclick = (e) => {
      const b = e.target.closest('[data-join]');
      if (b) join(b.dataset.join);
    };
  }
  function updateLobby(note) {
    const n = root.querySelector('#net-note');
    n.textContent = note;
    n.hidden = !note;
    root.querySelector('#net-rooms').innerHTML = rooms.length
      ? `<ul class="list net-rooms">${rooms
          .map((r) => {
            const full = r.n >= MAX_PLAYERS;
            const what = r.status === 'waiting' ? (full ? 'full — join to watch' : 'waiting to start') : r.status === 'racing' ? 'racing — join to watch' : 'finished';
            return `<li><div class="grow"><div class="title">${esc(r.code)} · ${esc(r.host)}</div>
              <div class="sub">${esc(r.title)} · ${esc(r.boat)} · ${r.n}/${MAX_PLAYERS} sailors · ${what}</div></div>
              <button data-join="${esc(r.code)}">${r.status === 'waiting' && !full ? 'Join' : 'Watch'}</button></li>`;
          })
          .join('')}</ul>`
      : `<p class="muted">${!lobby ? 'Connecting…' : !lobbyOn ? 'Connecting to the lobby…' : 'No open rooms right now. Create one and share the code!'}</p>`;
  }

  function buildRoom() {
    root.innerHTML = `
      <div class="net-code">Room <b>${esc(room.code)}</b> <button id="net-share" title="Share the link to this room">🔗 Share</button></div>
      <p class="small" id="net-status"></p>
      <ul class="list net-players" id="net-players"></ul>
      <div id="net-actions"></div>
      <div id="net-res"></div>
      <button id="net-leave">${room.host ? 'Close the room' : 'Leave the room'}</button>`;
    root.querySelector('#net-leave').onclick = leave;
    root.querySelector('#net-share').onclick = async () => {
      const link = `${location.origin}${location.pathname}#${room.code}`;
      try {
        if (navigator.share) await navigator.share({ title: 'SaltySails race', text: `Join my sailing race: room ${room.code}`, url: link });
        else {
          await navigator.clipboard.writeText(link);
          toast('Link copied');
        }
      } catch {
        /* cancelled */
      }
    };
    root.querySelector('#net-actions').addEventListener('click', (e) => {
      if (e.target.closest('#net-start')) start();
      if (e.target.closest('#net-stop')) endRace();
      if (e.target.closest('#net-pause')) {
        const r = room;
        if (!r?.host || r.status !== 'racing') return;
        document.getElementById('sim-play').click(); // the lesson's own pause, which tells everyone
      }
    });
    root.querySelector('#net-actions').addEventListener('change', (e) => {
      if (e.target.id === 'net-speed') opts.speed = Number(e.target.value) || 1;
      if (e.target.id === 'net-ai') opts.ai = e.target.checked;
      store.set('playNetOpts', opts);
    });
  }
  function updateRoom() {
    const r = room;
    const cfg = r.cfg ?? (r.host ? simUi.onlineSetup() : null);
    const statusText = {
      joining: `Looking for room ${esc(r.code)}…`,
      waiting: 'Waiting to start',
      countdown: '<b>Starting…</b>',
      racing: r.paused ? '<b>Paused</b>' : '<b>Racing</b>',
      finished: '<b>Finished</b>',
    }[r.status];
    root.querySelector('#net-status').innerHTML = `${statusText}${cfg ? ` · ${esc(cfg.title)} · ${esc(BOAT_PRESETS[cfg.boat]?.label ?? cfg.boat)}${r.cfg ? ` · ×${r.cfg.speed}` : ''}` : ''}${r.conn === 'lost' ? ' · <span class="sim-header">reconnecting…</span>' : ''}`;
    const { sail } = seats(r.players);
    const letters = boatLetters(sail.map((p) => p.name));
    const inRace = (id) => !r.started || r.fleetIds.has(id);
    root.querySelector('#net-players').innerHTML = r.players
      .map((p) => {
        const i = sail.indexOf(p);
        const tag = p.host ? 'host' : i < 0 ? 'watching' : !inRace(p.id) ? 'next race' : '';
        return `<li><span class="sim-dot" style="background:${i < 0 ? '#777' : colourOf(i)}">${esc(i < 0 ? initial(p.name) : letters[i])}</span> <span class="grow">${esc(p.name)}${p.id === me.id ? ' <b>(you)</b>' : ''}</span><span class="muted small">${tag}</span></li>`;
      })
      .join('');
    const aKey = `${r.status}|${r.paused}|${r.host}`;
    if (aKey !== actionsKey) {
      actionsKey = aKey;
      root.querySelector('#net-actions').innerHTML = r.host
        ? r.status === 'racing' || r.status === 'countdown'
          ? `<div class="row"><button id="net-pause">${r.paused ? '▶ Continue' : '⏸ Pause'}</button><button id="net-stop" class="danger">End the race</button></div>
             <p class="muted small">Keep this app open on screen: the race runs on your phone. If it goes to sleep the race waits for it.</p>`
          : `<div class="form-grid">
              <label>Race speed <select id="net-speed">${[1, 2, 3, 5].map((v) => `<option value="${v}" ${v === opts.speed ? 'selected' : ''}>×${v}${v === 1 ? ' (real time)' : ''}</option>`).join('')}</select></label>
            </div>
            <label class="check"><input type="checkbox" id="net-ai" ${opts.ai ? 'checked' : ''}> <span>Add the computer boats from the Sail tab</span></label>
            <button id="net-start" class="primary">${r.status === 'finished' ? 'Race again' : 'Start the race'}</button>
            <p class="muted small">Pick the lesson, boat and settings on the Sail tab and the course on the Course tab before you start. Share the room code or link to invite friends.</p>`
        : r.status === 'racing' || r.status === 'countdown'
          ? r.fleetIds.has(me.id)
            ? '<p class="small">Use the TACK / GYBE button on the chart. Your boat is the one marked <b>YOU</b>.</p>'
            : '<p class="small">You joined after the start: you are watching this race and sail in the next one.</p>'
          : r.status === 'joining'
            ? '<p class="muted">Connecting…</p>'
            : `<p class="muted">Waiting for the host to start ${r.status === 'finished' ? 'another' : 'the'} race…</p>`;
    }
    root.querySelector('#net-res').innerHTML = r.results ? `<h3>Results</h3>${resultsTable(r.results)}` : '';
  }

  window.addEventListener('pagehide', () => {
    if (room) leave();
  });
  // a room link opened while the app is already open
  window.addEventListener('hashchange', () => {
    const c = parseCode(location.hash);
    if (c && c !== room?.code) {
      selectTab('online');
      api.joinCode(c);
    }
  });

  render();

  const api = {
    setActive(on) {
      tabOn = on;
      if (on) connect();
      // the race stays on the chart under the other tabs too (and keeps running)
      else if (room?.started) {
        simUi.setActive(true);
        if (room.status === 'racing') hold();
      }
      render();
    },
    joinCode(code) {
      const c = parseCode(code);
      if (!c) return;
      if (me.name) join(c);
      else {
        render();
        toast(`Write your name, then join room ${c}`);
        const input = root.querySelector('#net-code');
        if (input) input.value = c;
        root.querySelector('#net-name')?.focus();
      }
    },
    isTabOn: () => tabOn,
  };
  return api;
}
