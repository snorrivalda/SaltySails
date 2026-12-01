// Online races for SaltySails Play, over Supabase Realtime (no database: just
// realtime channels).
//
//  - Lobby: a channel where every open room is announced (presence), so anyone
//    with the app can see the rooms and join one; or join with the 4-letter code.
//  - Room: a channel per race. Players show up by presence. The player who made
//    the room is the host: their phone runs the race and sends snapshots of it a
//    few times a second; every other phone runs a copy between snapshots (so the
//    boats move smoothly) and sends its TACK/GYBE and GO presses to the host.
//
// The key below is Supabase's *publishable* key: it is meant to be in the page.

const SUPABASE_URL = 'https://zyyezejolhmbdznilqzn.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Ih0TPNxiz5TEm_OTCZN5wA_qHg5pZMX';
const SNAP_MS = 333; // host → players: about 3 snapshots a second
const MAX_PLAYERS = 12;
const COLOURS = ['#ff006e', '#3a86ff', '#ffbe0b', '#8338ec', '#06d6a0', '#fb5607', '#00b4d8', '#e63946', '#2a9d8f', '#f4a261', '#9b5de5', '#43aa8b'];
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O (look like 1/0)

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);
const cleanName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 16);

let clientPromise = null;
/** Load the Supabase client (vendored, so it works offline once cached) and connect. */
function client() {
  if (!clientPromise)
    clientPromise = new Promise((resolve, reject) => {
      const done = () => resolve(window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { realtime: { params: { eventsPerSecond: 20 } } }));
      if (window.supabase?.createClient) return done();
      const s = document.createElement('script');
      s.src = '/vendor/supabase/supabase.js';
      s.onload = done;
      s.onerror = () => {
        clientPromise = null;
        reject(new Error('could not load the online library'));
      };
      document.head.appendChild(s);
    });
  return clientPromise;
}

export function initOnline({ store, toast, course, sim: simUi, selectTab }) {
  const root = document.getElementById('net-root');
  const me = {
    id: store.get('playId', null) ?? `p${Math.random().toString(36).slice(2, 9)}`,
    name: store.get('playName', ''),
    autoLay: store.get('playAutoLay', true),
  };
  store.set('playId', me.id);

  let sb = null;
  let lobby = null; // lobby channel
  let rooms = []; // open rooms (from lobby presence)
  let room = null; // { code, host: bool, channel, players: Map, status, cfg }
  let lastSnap = 0;
  let hostSeenAt = 0;
  let watchdog = null;
  let tabOn = false;

  // ---------------------------------------------------------------- lobby
  async function connect() {
    if (lobby) return;
    try {
      sb = await client();
    } catch (e) {
      render(`Can't go online: ${e.message}. Check the connection and open this tab again.`);
      return;
    }
    lobby = sb.channel('lobby', { config: { presence: { key: me.id } } });
    lobby
      .on('presence', { event: 'sync' }, () => {
        const state = lobby.presenceState();
        rooms = Object.values(state)
          .flat()
          .filter((p) => p.code)
          .sort((a, b) => (a.status === b.status ? b.at - a.at : a.status === 'waiting' ? -1 : 1));
        render();
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') render();
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') render('Lost the connection to the online lobby — it will retry.');
      });
  }
  /** Host: announce (or update) the room in the lobby. */
  function announce() {
    if (!room?.host || !lobby) return;
    const cfg = room.cfg ?? simUi.onlineSetup();
    lobby.track({ code: room.code, host: me.name, title: cfg.title, boat: cfg.boat, n: room.players.size, status: room.status, at: room.at });
  }

  // ---------------------------------------------------------------- rooms
  function newCode() {
    const taken = new Set(rooms.map((r) => r.code));
    for (;;) {
      const c = Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('');
      if (!taken.has(c)) return c;
    }
  }
  async function create() {
    if (!checkName()) return;
    if (!course.getCourse()) {
      toast('Lay a course first (Course tab)');
      selectTab('course');
      return;
    }
    await connect();
    if (!sb) return;
    await enter(newCode(), true);
  }
  async function join(code) {
    if (!checkName()) return;
    await connect();
    if (!sb) return;
    await enter(code.toUpperCase(), false);
  }
  function checkName() {
    me.name = cleanName(root.querySelector('#net-name')?.value ?? me.name);
    store.set('playName', me.name);
    if (!me.name) {
      toast('Write your name (or a nickname) first');
      root.querySelector('#net-name')?.focus();
      return false;
    }
    return true;
  }

  async function enter(code, host) {
    if (room) await leave();
    const channel = sb.channel(`room:${code}`, { config: { presence: { key: me.id }, broadcast: { self: false, ack: false } } });
    room = { code, host, channel, players: new Map(), status: 'waiting', at: Date.now(), cfg: null, racing: false };
    hostSeenAt = Date.now();
    channel
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState();
        room.players = new Map(
          Object.entries(state)
            .map(([id, ps]) => [id, ps[0]])
            .sort((a, b) => a[1].at - b[1].at),
        );
        if ([...room.players.values()].some((p) => p.host)) hostSeenAt = Date.now();
        if (room.host) {
          announce();
          // late joiners get the race as it is (they watch unless they were in it)
          if (room.status === 'racing') send('setup', setupMsg());
        }
        render();
      })
      .on('broadcast', { event: 'setup' }, ({ payload }) => onSetup(payload))
      .on('broadcast', { event: 'snap' }, ({ payload }) => {
        hostSeenAt = Date.now();
        if (room?.racing) simUi.applySnapshot(payload);
      })
      .on('broadcast', { event: 'cmd' }, ({ payload }) => {
        if (room?.host && room.racing) simUi.command(payload.id, payload.a);
      })
      .on('broadcast', { event: 'pause' }, ({ payload }) => {
        if (room?.racing && !room.host) simUi.pauseOnline(payload.on);
      })
      .on('broadcast', { event: 'end' }, () => {
        if (!room || room.host) return;
        toast('The host ended the race');
        endRace();
        room.status = 'waiting';
        render();
      })
      .subscribe(async (status) => {
        if (status !== 'SUBSCRIBED') return;
        await channel.track({ name: me.name, autoLay: me.autoLay, host, at: Date.now() });
        if (host) announce();
      });
    location.hash = code;
    clearInterval(watchdog);
    watchdog = setInterval(() => {
      if (room && !room.host && Date.now() - hostSeenAt > 15000) {
        toast('The host has left the room');
        leave();
      }
    }, 3000);
    render();
  }

  async function leave() {
    clearInterval(watchdog);
    if (!room) return;
    const r = room;
    room = null;
    if (r.racing) endRace();
    if (r.host) {
      if (r.status === 'racing') r.channel.send({ type: 'broadcast', event: 'end', payload: {} });
      await lobby?.untrack();
    }
    await r.channel.untrack().catch(() => {});
    sb?.removeChannel(r.channel);
    if (location.hash) history.replaceState(null, '', location.pathname);
    render();
  }

  const send = (event, payload) => room?.channel.send({ type: 'broadcast', event, payload });

  // ---------------------------------------------------------------- the race
  function setupMsg() {
    return { cfg: room.cfg, course: room.course, raceId: room.raceId };
  }
  function start() {
    if (!room?.host) return;
    const setup = simUi.onlineSetup();
    if (!setup.coastReady) {
      toast('Loading the coastline — try again in a moment');
      return;
    }
    const players = [...room.players.entries()].slice(0, MAX_PLAYERS);
    const fleet = [
      ...players.map(([id, p], i) => ({ id, strategy: 'user', label: p.name, color: COLOURS[i % COLOURS.length], short: (p.name[0] || '?').toUpperCase(), you: { autoLayline: !!p.autoLay } })),
      ...(root.querySelector('#net-ai')?.checked ? setup.computers : []),
    ];
    room.cfg = { ...setup, fleet, speed: Number(root.querySelector('#net-speed')?.value) || 1 };
    room.course = course.getCourse();
    room.raceId = `${room.code}-${Date.now()}`;
    room.status = 'racing';
    send('setup', setupMsg());
    beginRace('host', room.cfg);
    announce();
    render();
  }
  function onSetup({ cfg, course: c, raceId }) {
    if (!room || room.host) return;
    if (room.racing && room.raceId === raceId) return; // already sailing this one
    room.cfg = cfg;
    room.raceId = raceId;
    room.status = 'racing';
    course.setCourse(c);
    beginRace('guest', cfg);
    render();
  }
  function beginRace(role, cfg) {
    room.racing = true;
    lastSnap = 0;
    simUi.startOnline({
      role,
      cfg,
      myId: me.id,
      send: (cmd) => send('cmd', { id: me.id, ...cmd }),
      setPaused: (on) => send('pause', { on }),
      onFrame: (sim, final) => {
        const now = performance.now();
        if (!final && now - lastSnap < SNAP_MS) return;
        lastSnap = now;
        send('snap', sim.snapshot());
        if (final && room) {
          room.status = 'finished';
          announce();
          render();
        }
      },
    });
    if (role === 'guest') toast('The race is on! Your boat is highlighted — TACK / GYBE on the chart.');
  }
  function endRace() {
    if (!room) return;
    room.racing = false;
    simUi.stopOnline();
    course.setCourse(store.get('playCourse', null));
  }
  function stopRace() {
    if (!room?.host) return;
    send('end', {});
    endRace();
    room.status = 'waiting';
    announce();
    render();
  }

  // ---------------------------------------------------------------- view
  function render(note = '') {
    if (!root) return;
    if (!room) {
      const list = rooms.length
        ? `<ul class="list net-rooms">${rooms
            .map(
              (r) => `<li><div class="grow"><div class="title">${esc(r.code)} · ${esc(r.host)}</div>
                <div class="sub">${esc(r.title)} · ${esc(r.boat)} · ${r.n} sailor${r.n === 1 ? '' : 's'} · ${r.status === 'waiting' ? 'waiting to start' : r.status === 'racing' ? 'racing — join to watch' : 'finished'}</div></div>
                <button data-join="${esc(r.code)}">${r.status === 'waiting' ? 'Join' : 'Watch'}</button></li>`,
            )
            .join('')}</ul>`
        : `<p class="muted">${lobby ? 'No open rooms right now. Create one and share the code!' : 'Connecting…'}</p>`;
      root.innerHTML = `
        ${note ? `<p class="sim-header">${esc(note)}</p>` : ''}
        <div class="form-grid">
          <label>Your name <input id="net-name" maxlength="16" autocomplete="nickname" placeholder="First name or nickname" value="${esc(me.name)}"></label>
          <label>Join with a code <span class="row"><input id="net-code" maxlength="4" placeholder="ABCD" autocapitalize="characters" style="text-transform:uppercase"><button id="net-join">Join</button></span></label>
        </div>
        <label class="check"><input type="checkbox" id="net-autolay" ${me.autoLay ? 'checked' : ''}> <span>Tack on the laylines for me</span></label>
        <button id="net-create" class="primary">Create a race room</button>
        <p class="muted small">A room sails the lesson, boat and settings on your <b>Sail</b> tab, on your <b>Course</b>. Your phone runs the race for everyone, so keep the app open until the end.</p>
        <h3>Open rooms</h3>
        ${list}
        <p class="muted small">Rooms are public: anyone with the app can see a room, its host's name and the sailors in it. Use a first name or a nickname. Nothing is stored — a room is gone when its host leaves.</p>`;
      root.querySelector('#net-create').onclick = create;
      root.querySelector('#net-join').onclick = () => {
        const c = root.querySelector('#net-code').value.trim().toUpperCase();
        if (/^[A-Z]{4}$/.test(c)) join(c);
        else toast('A room code is 4 letters');
      };
      root.querySelector('#net-name').onchange = (e) => store.set('playName', (me.name = cleanName(e.target.value)));
      root.querySelector('#net-autolay').onchange = (e) => store.set('playAutoLay', (me.autoLay = e.target.checked));
      root.querySelectorAll('[data-join]').forEach((b) => (b.onclick = () => join(b.dataset.join)));
      return;
    }
    const players = [...room.players.entries()];
    const link = `${location.origin}${location.pathname}#${room.code}`;
    const cfg = room.cfg ?? (room.host ? simUi.onlineSetup() : null);
    root.innerHTML = `
      <div class="net-code">Room <b>${esc(room.code)}</b> <button id="net-share" title="Copy the link to this room">🔗 Share</button></div>
      <p class="small">${room.status === 'racing' ? '<b>Racing</b>' : room.status === 'finished' ? '<b>Finished</b>' : 'Waiting to start'}${cfg ? ` · ${esc(cfg.title)} · ${esc(cfg.boat)}` : ''}</p>
      <ul class="list net-players">${players
        .map(([id, p], i) => `<li><span class="sim-dot" style="background:${COLOURS[i % COLOURS.length]}">${esc((p.name[0] || '?').toUpperCase())}</span> <span class="grow">${esc(p.name)}${id === me.id ? ' (you)' : ''}</span>${p.host ? '<span class="muted small">host</span>' : ''}</li>`)
        .join('')}</ul>
      ${
        room.host
          ? room.status === 'racing'
            ? '<button id="net-stop" class="danger">End the race</button>'
            : `<div class="form-grid">
                <label>Race speed <select id="net-speed"><option value="1">×1 (real time)</option><option value="2" selected>×2</option><option value="3">×3</option><option value="5">×5</option></select></label>
              </div>
              <label class="check"><input type="checkbox" id="net-ai" checked> <span>Add the computer boats from the Sail tab</span></label>
              <button id="net-start" class="primary">${room.status === 'finished' ? 'Race again' : 'Start the race'}</button>
              <p class="muted small">Pick the lesson, boat and settings on the Sail tab and the course on the Course tab before you start. Up to ${MAX_PLAYERS} sailors.</p>`
          : room.status === 'racing'
            ? '<p class="small">Use the TACK / GYBE button on the chart. Your boat is the highlighted one.</p>'
            : '<p class="muted">Waiting for the host to start the race…</p>'
      }
      <button id="net-leave">Leave the room</button>`;
    root.querySelector('#net-leave').onclick = leave;
    root.querySelector('#net-share').onclick = async () => {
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
    root.querySelector('#net-start')?.addEventListener('click', start);
    root.querySelector('#net-stop')?.addEventListener('click', stopRace);
  }

  window.addEventListener('pagehide', () => {
    if (room) leave();
  });

  render();

  return {
    setActive(on) {
      tabOn = on;
      if (on) connect();
      render();
    },
    joinCode(code) {
      if (me.name) join(code);
      else {
        render();
        toast(`Write your name, then join room ${code}`);
        const input = root.querySelector('#net-code');
        if (input) input.value = code;
      }
    },
    isTabOn: () => tabOn,
  };
}
