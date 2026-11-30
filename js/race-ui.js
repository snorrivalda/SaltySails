/* global L */
// Race tab: course designer, conditions at the start, leg analysis, laylines,
// start-line bias and the start timer. Maths in race.js.
import {
  BOAT_PRESETS,
  buildCourse,
  pointOf,
  labelOf,
  analyseCourse,
  laylines,
  lineBias,
  lineDistance,
  secondsToStart,
  syncToMinute,
  formatCountdown,
  rotateCourse,
  courseAxis,
} from './race.js';
import { destination, formatPosition, toGpx, norm360, bearing, distanceNm } from './geo.js';

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);
const r0 = (v) => (Number.isFinite(v) ? String(Math.round(v)).padStart(3, '0') : '—');
const mins = (m) => (Number.isFinite(m) ? `${Math.floor(m / 60) ? `${Math.floor(m / 60)} h ` : ''}${Math.round(m % 60)} min` : '—');
const KIND = { beat: 'Beat', reach: 'Reach', run: 'Run' };
const ROLE_CLASS = { start: 'start', finish: 'finish', gate: 'gate', mark: 'mark' };

export function initRace({ map, store, toast, getPos, pickPoint, startRoute, download, tides, pointForecast, selectTab }) {
  const $ = (id) => document.getElementById(id);
  let courses = store.get('raceCourses', []);
  let course = courses.find((c) => c.id === store.get('raceActive', null)) ?? null;
  let boat = { ...BOAT_PRESETS.sportboat, ...store.get('raceBoat', {}) };
  let startAt = store.get('raceStartAt', null); // countdown target (ms)
  const layer = L.layerGroup();
  let simMode = false;
  const listeners = [];
  const save = () => {
    store.set('raceCourses', courses);
    store.set('raceActive', course?.id ?? null);
    // let the simulator know (it restarts a lesson when its course is moved or changed)
    for (const fn of listeners) fn(course);
  };

  // ------------------------------------------------------------------ setup form
  const nextHour = () => {
    const d = new Date(Date.now() + 3600e3);
    d.setMinutes(0, 0, 0);
    return d;
  };
  const localValue = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $('rc-start').value = localValue(course?.startTime ? new Date(course.startTime) : nextHour());

  for (const [k, p] of Object.entries(BOAT_PRESETS)) $('rc-boat-preset').add(new Option(p.label, k));
  $('rc-boat-preset').add(new Option('My boat (edited)', 'custom'));
  const boatFields = ['tackTwa', 'upSpeed', 'reachSpeed', 'gybeTwa', 'downSpeed', 'lengthM'];
  function fillBoat() {
    for (const f of boatFields) $(`rc-${f}`).value = boat[f];
    const match = Object.entries(BOAT_PRESETS).find(([, p]) => boatFields.every((f) => p[f] === boat[f]));
    $('rc-boat-preset').value = match ? match[0] : 'custom';
  }
  $('rc-boat-preset').addEventListener('change', (e) => {
    if (BOAT_PRESETS[e.target.value]) boat = { ...BOAT_PRESETS[e.target.value] };
    store.set('raceBoat', boat);
    fillBoat();
    render();
  });
  for (const f of boatFields)
    $(`rc-${f}`).addEventListener('change', () => {
      const v = Number($(`rc-${f}`).value);
      if (Number.isFinite(v) && v > 0) boat[f] = v;
      store.set('raceBoat', boat);
      fillBoat();
      render();
    });
  fillBoat();

  async function committeePosition() {
    const src = $('rc-cb').value;
    if (src === 'own') return getPos() ? { lat: getPos().lat, lon: getPos().lon } : null;
    if (src === 'centre') {
      const c = map.getCenter();
      return { lat: c.lat, lon: c.lng };
    }
    return new Promise((resolve) => pickPoint(resolve)); // 'pick'
  }

  // The windward-gate option only applies to windward–leeward courses.
  const syncTypeOptions = () => ($('rc-topgate-row').hidden = $('rc-type').value !== 'wl');
  $('rc-type').addEventListener('change', syncTypeOptions);
  $('rc-topgate').checked = store.get('raceTopGate', false);
  $('rc-topgate').addEventListener('change', () => store.set('raceTopGate', $('rc-topgate').checked));
  syncTypeOptions();

  $('rc-create').addEventListener('click', async () => {
    const twd = Number($('rc-twd').value);
    if (!Number.isFinite(twd)) return toast('Enter the wind direction (°T, from)');
    const committee = await committeePosition();
    if (!committee) return toast('No GPS fix — choose chart centre or pick on the chart');
    const c = buildCourse({
      type: $('rc-type').value,
      committee,
      twd: norm360(twd),
      legNm: Number($('rc-leg').value) || 0.2,
      lineM: Number($('rc-line').value) || 30,
      laps: Math.max(1, Math.round(Number($('rc-laps').value) || 2)),
      topGate: $('rc-topgate').checked,
    });
    course = {
      ...c,
      id: Math.random().toString(36).slice(2, 9),
      name: $('rc-name').value.trim() || `${{ wl: 'W/L', triangle: 'Triangle', training: 'Training' }[c.type] ?? 'Course'} ${new Date().toLocaleDateString()}`,
      tws: Number($('rc-tws').value) || null,
      current: currentFromForm(),
      startTime: new Date($('rc-start').value).getTime() || nextHour().getTime(),
    };
    courses.push(course);
    save();
    if (!map.hasLayer(layer)) layer.addTo(map);
    map.fitBounds(L.latLngBounds(Object.values(course.marks).map((m) => [m.lat, m.lon])).pad(0.25));
    $('rc-setup').open = false;
    render();
    toast('Course laid. Drag marks on the chart to adjust.');
  });

  const currentFromForm = () => {
    const set = Number($('rc-cset').value);
    const kn = Number($('rc-ckn').value);
    return Number.isFinite(set) && kn > 0 ? { set: norm360(set), kn } : null;
  };
  for (const id of ['rc-twd', 'rc-tws', 'rc-cset', 'rc-ckn', 'rc-start'])
    $(id).addEventListener('change', () => {
      if (!course) return;
      const twd = Number($('rc-twd').value);
      if (Number.isFinite(twd)) course.twd = norm360(twd);
      course.tws = Number($('rc-tws').value) || null;
      course.current = currentFromForm();
      course.startTime = new Date($('rc-start').value).getTime() || course.startTime;
      save();
      render();
    });

  // Fill wind and current from the forecast at the course for the start time.
  $('rc-forecast').addEventListener('click', async () => {
    const pos = course ? pointOf(course, 'START') : getPos() ?? { lat: map.getCenter().lat, lon: map.getCenter().lng };
    const t = (new Date($('rc-start').value).getTime() || Date.now()) / 1000;
    $('rc-forecast').disabled = true;
    try {
      const s = await pointForecast(pos);
      let i = 0;
      for (let k = 1; k < s.time.length; k++) if (Math.abs(s.time[k] - t) < Math.abs(s.time[i] - t)) i = k;
      if (Math.abs(s.time[i] - t) > 3 * 3600) throw new Error('start time outside the forecast');
      $('rc-twd').value = Math.round(s.wind_direction_10m[i]);
      $('rc-tws').value = Math.round(s.wind_speed_10m[i]);
      if (Number.isFinite(s.ocean_current_direction[i])) {
        $('rc-cset').value = Math.round(s.ocean_current_direction[i]);
        $('rc-ckn').value = (s.current_kn[i] ?? 0).toFixed(1);
      }
      $('rc-wx-note').textContent = `Forecast for ${new Date(s.time[i] * 1000).toISOString().slice(11, 16)} GMT: wind ${Math.round(s.wind_direction_10m[i])}° ${Math.round(s.wind_speed_10m[i])} kn, gusts ${Math.round(s.wind_gusts_10m[i])} kn; waves ${Number.isFinite(s.wave_height[i]) ? s.wave_height[i].toFixed(1) : '—'} m (Open-Meteo model).`;
      $('rc-twd').dispatchEvent(new Event('change'));
    } catch (e) {
      toast(`Forecast unavailable${e?.message ? `: ${e.message}` : ''}`);
    } finally {
      $('rc-forecast').disabled = false;
    }
  });

  // ------------------------------------------------------------------ course list
  function fillCourseList() {
    const sel = $('rc-course');
    sel.innerHTML = '';
    sel.add(new Option(courses.length ? '— choose a course —' : 'No courses yet', ''));
    for (const c of courses) sel.add(new Option(c.name, c.id));
    sel.value = course?.id ?? '';
  }
  $('rc-course').addEventListener('change', (e) => {
    course = courses.find((c) => c.id === e.target.value) ?? null;
    save();
    if (course) {
      syncForm();
      if (!map.hasLayer(layer)) layer.addTo(map);
      map.fitBounds(L.latLngBounds(Object.values(course.marks).map((m) => [m.lat, m.lon])).pad(0.25));
    }
    render();
  });
  $('rc-delete').addEventListener('click', () => {
    if (!course || !confirm(`Delete course "${course.name}"?`)) return;
    courses = courses.filter((c) => c !== course);
    course = null;
    save();
    render();
  });
  $('rc-relay').addEventListener('click', () => {
    if (!course) return;
    const c = buildCourse({
      type: course.type,
      committee: course.marks.SB,
      twd: course.twd,
      legNm: Number($('rc-leg').value) || 0.2,
      lineM: Number($('rc-line').value) || 30,
      laps: Math.max(1, Math.round(Number($('rc-laps').value) || 2)),
      topGate: course.type === 'wl' ? $('rc-topgate').checked : false,
    });
    Object.assign(course, { marks: { ...c.marks, ...customMarks(course) }, sequence: course.type === 'custom' ? course.sequence : c.sequence });
    save();
    render();
    toast('Course re-laid square to the wind');
  });
  const customMarks = (c) => (c.type === 'custom' ? Object.fromEntries(Object.entries(c.marks).filter(([k]) => k.startsWith('C'))) : {});
  $('rc-move').addEventListener('click', () => {
    if (!course) return;
    toast('Tap the chart where the middle of the course should go');
    pickPoint((p) => moveCourse(p));
  });
  $('rc-rotate').addEventListener('click', () => {
    if (!course) return;
    let twd = Number($('rc-twd').value);
    if (!Number.isFinite(twd) || Math.abs(angleOff(courseAxis(course), twd)) < 1) {
      const ans = prompt('New wind direction (°T, from)', String(Math.round(courseAxis(course))));
      if (ans === null) return;
      twd = Number(ans);
      if (!Number.isFinite(twd)) return toast('Enter the wind direction in degrees');
    }
    turnCourse(twd);
  });
  $('rc-addmark').addEventListener('click', () => {
    if (!course) return toast('Create a course first');
    pickPoint((p) => {
      const id = `C${Object.keys(course.marks).filter((k) => k.startsWith('C')).length + 1}`;
      course.marks[id] = { name: String(Object.keys(course.marks).filter((k) => k.startsWith('C')).length + 1), role: 'mark', ...p };
      course.sequence.splice(course.sequence.length - 1, 0, id); // before the finish
      save();
      render();
    });
  });
  $('rc-gpx').addEventListener('click', () => {
    if (!course) return;
    const pts = course.sequence.map((id) => ({ ...pointOf(course, id) }));
    download(
      `${course.name.replace(/[^\w-]+/g, '_')}.gpx`,
      toGpx({
        name: course.name,
        waypoints: Object.values(course.marks).map((m) => ({ lat: m.lat, lon: m.lon, name: m.name })),
        routes: [{ name: course.name, points: pts, prefix: 'LEG' }],
      }),
    );
  });
  $('rc-sail').addEventListener('click', () => {
    if (!course) return;
    const ids = course.sequence.slice(1); // from the start towards the first mark…
    startRoute(course.name, ids.map((id) => pointOf(course, id)));
    selectTab('nav');
  });

  function syncForm() {
    $('rc-twd').value = course.twd ?? '';
    $('rc-tws').value = course.tws ?? '';
    $('rc-cset').value = course.current?.set ?? '';
    $('rc-ckn').value = course.current?.kn ?? '';
    if (course.startTime) $('rc-start').value = localValue(new Date(course.startTime));
    if (course.type === 'wl') $('rc-topgate').checked = !!course.topGate;
  }

  // ------------------------------------------------------------------ rendering
  function render() {
    fillCourseList();
    $('rc-has-course').hidden = !course;
    if (!course) {
      layer.clearLayers();
      $('rc-setup').open = true;
      return;
    }
    renderAnalysis();
    drawCourse();
    renderTide();
  }

  function renderAnalysis() {
    const legs = analyseCourse(course, boat, course.twd, course.current);
    const b = lineBias(course.marks.SB, course.marks.SP, course.twd, boat.lengthM);
    $('rc-bias').innerHTML =
      b.favoured === 'square'
        ? `<b>Line square</b> to the wind (±${Math.abs(b.bias).toFixed(0)}°) · ${Math.round(b.lengthM)} m`
        : `<b>${b.favoured === 'boat' ? 'Committee-boat' : 'Pin'} end favoured</b> by ${Math.abs(b.bias).toFixed(0)}° ≈ ${Math.round(b.gainM)} m (${b.gainBoatLengths.toFixed(1)} boat lengths) · line ${Math.round(b.lengthM)} m`;
    const total = legs.at(-1)?.totalMinutes;
    $('rc-legs').innerHTML = `<table class="rc-tbl"><thead><tr><th>#</th><th>To</th><th>BRG</th><th>NM</th><th>TWA</th><th>Leg</th><th>Time</th></tr></thead><tbody>${legs
      .map(
        (l) => `<tr class="k-${l.kind}"><td>${l.n}</td><td>${esc(labelOf(course, l.toId))}</td><td>${r0(l.brg)}°</td><td>${l.dist.toFixed(2)}</td>
        <td>${Math.round(Math.abs(l.twa))}°${l.twa > 0 ? 'p' : 's'}</td><td>${KIND[l.kind]}${l.longTack ? `<small><br>long: ${l.longTack}</small>` : ''}</td><td>${mins(l.minutes)}</td></tr>`,
      )
      .join('')}</tbody></table>
      <p class="muted small">Course ${legs.reduce((a, l) => a + l.dist, 0).toFixed(2)} NM · estimated ${mins(total)} with your targets${course.current ? `, current ${r0(course.current.set)}° ${course.current.kn} kn` : ''}. TWA “p/s” = rhumb line to port/starboard of the wind. Beats and runs are timed at your tacking/gybing angles; “long” = the tack that points closer to the mark.</p>`;
  }

  function drawCourse() {
    layer.clearLayers();
    const m = course.marks;
    const ll = (p) => [p.lat, p.lon];
    // course legs
    L.polyline(course.sequence.map((id) => ll(pointOf(course, id))), { color: '#ffb703', weight: 2, dashArray: '6 6', interactive: false }).addTo(layer);
    // start and finish lines
    L.polyline([ll(m.SB), ll(m.SP)], { color: '#2ec27e', weight: 3, interactive: false }).addTo(layer);
    if (m.FB) L.polyline([ll(m.FB), ll(m.FP)], { color: '#4cc9f0', weight: 3, dashArray: '2 4', interactive: false }).addTo(layer);
    // laylines at each mark rounded after a beat (upwind) or a run (downwind)
    if ($('rc-laylines').checked && !simMode) {
      const legs = analyseCourse(course, boat, course.twd, course.current);
      const done = new Set();
      for (const l of legs) {
        if ((l.kind !== 'beat' && l.kind !== 'run') || done.has(l.toId + l.kind)) continue;
        done.add(l.toId + l.kind);
        const len = Math.min(1.5, Math.max(0.3, l.dist * 0.8));
        for (const ln of laylines(course.twd, boat, l.kind === 'beat' ? 'up' : 'down', course.current)) {
          const end = destination(l.to, ln.bearingFromMark, len);
          L.polyline([ll(l.to), ll(end)], { color: ln.tack === 'starboard' ? '#2ec27e' : '#ff5252', weight: 1.5, opacity: 0.85, dashArray: '4 4', interactive: false }).addTo(layer);
        }
      }
    }
    // wind arrow beside the middle of the first leg, clear of the start area
    // (the simulator draws its own wind field instead)
    const s = pointOf(course, 'START');
    const first = pointOf(course, course.sequence[1] ?? 'FINISH');
    const mid = { lat: (s.lat + first.lat) / 2, lon: (s.lon + first.lon) / 2 };
    if (!simMode)
      L.marker(ll(destination(mid, norm360(course.twd + 90), 0.2)), {
        interactive: false,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="rc-wind" style="transform:translate(-50%,-50%) rotate(${course.twd + 180}deg)">⬆</div><div class="rc-wind-l">${r0(course.twd)}°${course.tws ? ` ${course.tws} kn` : ''}</div>` }),
      }).addTo(layer);
    // draggable marks
    for (const [id, mk] of Object.entries(m)) {
      const marker = L.marker(ll(mk), {
        draggable: true,
        autoPan: true,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="rc-mark ${ROLE_CLASS[mk.role] ?? 'mark'}">${esc({ SB: 'S', SP: 'P', FB: 'F', FP: 'F' }[id] ?? mk.name)}</div>` }),
      })
        .bindTooltip(`${esc(mk.name)}<br>${formatPosition(mk, 'ddm')}`, { direction: 'top', offset: [0, -10] })
        .on('dragend', (e) => {
          const p = e.target.getLatLng();
          course.marks[id] = { ...mk, lat: p.lat, lon: p.lng };
          save();
          render();
        })
        .addTo(layer);
      void marker;
    }
    // handle to drag the whole course (also in the simulator)
    L.marker(ll(courseCentre()), {
        draggable: true,
        autoPan: true,
        zIndexOffset: 500,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="rc-move" title="Drag to move the whole course">✥</div>' }),
      })
        .bindTooltip('Drag to move the whole course', { direction: 'top', offset: [0, -14] })
        .on('dragend', (e) => {
          const p = e.target.getLatLng();
          moveCourse({ lat: p.lat, lon: p.lng });
        })
        .addTo(layer);
    // handle to turn the course to a new wind: drag it round the start line
    const pivot = pointOf(course, 'START');
    const top = pointOf(course, course.sequence[1] ?? 'FINISH');
    const axis = courseAxis(course);
    const reach = distanceNm(pivot, top);
    L.marker(ll(destination(pivot, axis, reach * 1.25 + 0.02)), {
      draggable: true,
      autoPan: true,
      zIndexOffset: 500,
      icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="rc-move rc-rot" title="Drag round to turn the course to a new wind">⟳</div>' }),
    })
      .bindTooltip('Drag round to turn the course to a new wind', { direction: 'top', offset: [0, -14] })
      .on('drag', (e) => {
        const p = e.target.getLatLng();
        e.target.setTooltipContent(`Wind from ${Math.round(bearing(pivot, { lat: p.lat, lon: p.lng }))}°`).openTooltip();
      })
      .on('dragend', (e) => {
        const p = e.target.getLatLng();
        turnCourse(bearing(pivot, { lat: p.lat, lon: p.lng }));
      })
      .addTo(layer);
  }

  /** Turn the whole course about the start line so the first mark is upwind of `twd`. */
  function turnCourse(twd) {
    const was = courseAxis(course);
    const turned = rotateCourse(course, twd);
    course.marks = turned.marks;
    course.twd = turned.twd;
    $('rc-twd').value = Math.round(course.twd);
    save();
    render();
    const by = Math.round(angleOff(was, course.twd));
    toast(by ? `Course turned ${Math.abs(by)}° ${by > 0 ? 'right' : 'left'} to ${Math.round(course.twd)}°` : `Course is already square to ${Math.round(course.twd)}°`);
  }
  const angleOff = (a, b) => ((((b - a) % 360) + 540) % 360) - 180;

  /** Middle of all the course's marks. */
  function courseCentre() {
    const ms = Object.values(course.marks);
    return { lat: ms.reduce((a, m) => a + m.lat, 0) / ms.length, lon: ms.reduce((a, m) => a + m.lon, 0) / ms.length };
  }

  /** Move every mark by the same distance and direction, so the centre lands on `to`. */
  function moveCourse(to) {
    const from = courseCentre();
    const d = distanceNm(from, to);
    const brg = bearing(from, to);
    for (const [id, m] of Object.entries(course.marks)) course.marks[id] = { ...m, ...destination(m, brg, d) };
    save();
    render();
    toast(`Course moved ${d < 1 ? `${Math.round(d * 1852)} m` : `${d.toFixed(1)} NM`}`);
  }

  async function renderTide() {
    const el = $('rc-tide');
    const t = (course.startTime ?? Date.now()) / 60000;
    const r = await tides.stateNear(pointOf(course, 'START'), t).catch(() => null);
    if (!r?.state) {
      el.textContent = '';
      return;
    }
    const fmt = (e) => `${new Date(e[0] * 60000).toISOString().slice(11, 16)} (${e[1].toFixed(1)} m)`;
    const nextH = r.state.upcoming.find((e) => e[2] === 'H');
    const nextL = r.state.upcoming.find((e) => e[2] === 'L');
    el.innerHTML = `Tide at start (${esc(r.station.name)}, ${r.nm.toFixed(0)} NM): <b>${r.state.height.toFixed(1)} m, ${r.state.rising ? 'rising' : 'falling'}</b> · next HW ${fmt(nextH)}, LW ${fmt(nextL)} GMT`;
  }

  // ------------------------------------------------------------------ start timer
  let tick = null;
  const announced = new Set();
  function setStart(ms) {
    startAt = ms;
    store.set('raceStartAt', ms);
    announced.clear();
    runTimer();
  }
  $('rc-t5').addEventListener('click', () => setStart(Date.now() + 5 * 60e3));
  $('rc-t3').addEventListener('click', () => setStart(Date.now() + 3 * 60e3));
  $('rc-tsync').addEventListener('click', () => startAt && setStart(syncToMinute(startAt)));
  $('rc-tstop').addEventListener('click', () => setStart(null));
  function runTimer() {
    clearInterval(tick);
    if (!startAt) {
      $('rc-countdown').textContent = '—:—';
      $('rc-countdown').className = 'rc-countdown';
      $('rc-line-live').textContent = 'Start the sequence on the warning signal (5 min) or preparatory (3 min); press Sync on each signal.';
      return;
    }
    const step = () => {
      const left = secondsToStart(startAt);
      $('rc-countdown').textContent = formatCountdown(left);
      $('rc-countdown').className = `rc-countdown ${left <= 60 && left > 0 ? 'last' : left <= 0 ? 'started' : ''}`;
      // vibrate on each whole minute, every second of the last 10 s, and at the start
      const whole = Math.ceil(left);
      if (whole >= 0 && (whole % 60 === 0 || whole <= 10) && !announced.has(whole)) {
        announced.add(whole);
        if (navigator.vibrate) navigator.vibrate(whole === 0 ? [600] : whole % 60 === 0 ? [250, 100, 250] : [80]);
      }
      // live distance/time to the line
      const p = getPos();
      if (course && p) {
        const d = lineDistance(p, course.marks.SB, course.marks.SP, course.twd, p.sog, p.cog);
        const burn = Number.isFinite(d.seconds) ? left - d.seconds : NaN;
        $('rc-line-live').innerHTML = d.onCourseSide
          ? `<b class="rc-ocs">Over the line by ${Math.abs(d.distM).toFixed(0)} m</b>`
          : `To line <b>${d.distM.toFixed(0)} m</b> · at ${Number.isFinite(p.sog) ? p.sog.toFixed(1) : '—'} kn <b>${Number.isFinite(d.seconds) ? formatCountdown(d.seconds) : 'not closing'}</b>${left > 0 && Number.isFinite(burn) ? ` · time to burn <b>${formatCountdown(burn)}</b>` : ''}`;
      } else $('rc-line-live').textContent = course ? 'Waiting for GPS…' : 'Create a course to see distance to the line.';
      if (left < -600) setStart(null);
    };
    step();
    tick = setInterval(step, 250);
  }

  $('rc-laylines').checked = store.get('raceLaylines', true);
  $('rc-laylines').addEventListener('change', () => {
    store.set('raceLaylines', $('rc-laylines').checked);
    render();
  });

  if (course) {
    syncForm();
    layer.addTo(map);
  }
  render();
  runTimer();

  return {
    layer,
    render,
    getCourse: () => course,
    /** Call fn(course) whenever the course is changed, moved or another one chosen. */
    onChange(fn) {
      listeners.push(fn);
    },
    getBoat: () => ({ ...boat }),
    /** A short windward–leeward course for training, laid at `centre`. */
    createTrainingCourse(centre, twd = 0) {
      const c = buildCourse({ type: 'training', committee: centre, twd: norm360(twd), legNm: 0.5, lineM: 100, laps: 2 });
      course = { ...c, id: Math.random().toString(36).slice(2, 9), name: 'Training course', tws: null, current: null, startTime: Date.now() };
      courses.push(course);
      save();
      syncForm();
      if (!map.hasLayer(layer)) layer.addTo(map);
      render();
      return course;
    },
    /** Re-draw the course without laylines etc. while the simulator runs. */
    setSimMode(on) {
      simMode = on;
      render();
    },
  };
}
