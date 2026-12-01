/* global L */
// Course editor for SaltySails Play: lay a course at the chart centre, drag the
// marks, move it (✥) and turn it to a new wind (⟳). The course maths is shared
// with the racing app (race.js). Exposes the same small interface the simulator
// uses: getCourse, onChange, setSimMode, createTrainingCourse, layer.
import { buildCourse, pointOf, rotateCourse, courseAxis } from '../race.js';
import { destination, norm360, bearing, distanceNm } from '../geo.js';

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);
const ROLE_CLASS = { start: 'start', finish: 'finish', gate: 'gate', mark: 'mark' };
const angleOff = (a, b) => ((((b - a) % 360) + 540) % 360) - 180;

export function initCourse({ map, store, toast, pickPoint }) {
  const $ = (id) => document.getElementById(id);
  const layer = L.layerGroup().addTo(map);
  let course = store.get('playCourse', null);
  const listeners = [];
  const save = () => {
    store.set('playCourse', course);
    for (const fn of listeners) fn(course);
  };

  // form
  const form = store.get('playCourseForm', { type: 'training', twd: 0, leg: 0.2, line: 30, laps: 2 });
  $('pc-type').value = form.type;
  $('pc-twd').value = course?.twd ?? form.twd;
  $('pc-leg').value = form.leg;
  $('pc-line').value = form.line;
  $('pc-laps').value = form.laps;
  const readForm = () => {
    const f = {
      type: $('pc-type').value,
      twd: norm360(Number($('pc-twd').value) || 0),
      leg: Math.max(0.05, Number($('pc-leg').value) || 0.2),
      line: Math.max(10, Number($('pc-line').value) || 30),
      laps: Math.max(1, Math.round(Number($('pc-laps').value) || 2)),
    };
    store.set('playCourseForm', f);
    return f;
  };
  for (const id of ['pc-type', 'pc-leg', 'pc-line', 'pc-laps']) $(id).addEventListener('change', readForm);

  function lay(centre, f = readForm()) {
    const c = buildCourse({ type: f.type, committee: centre, twd: f.twd, legNm: f.leg, lineM: f.line, laps: f.laps });
    course = { ...c, id: 'play', name: { training: 'Training course', wl: 'Windward–leeward', triangle: 'Triangle' }[f.type] ?? 'Course', tws: null, current: null, startTime: Date.now() };
    save();
    render();
    return course;
  }
  $('pc-lay').addEventListener('click', () => {
    const c = map.getCenter();
    lay({ lat: c.lat, lon: c.lng });
    map.fitBounds(L.latLngBounds(Object.values(course.marks).map((m) => [m.lat, m.lon])).pad(0.6));
    toast('Course laid. Drag the marks, ✥ to move it, ⟳ to turn it.');
  });
  $('pc-move').addEventListener('click', () => {
    if (!course) return toast('Lay a course first');
    toast('Tap the chart where the middle of the course should go');
    pickPoint((p) => moveCourse(p));
  });
  $('pc-rotate').addEventListener('click', () => {
    if (!course) return toast('Lay a course first');
    turnCourse(readForm().twd);
  });
  $('pc-twd').addEventListener('change', () => {
    readForm();
    if (course) turnCourse(readForm().twd);
  });

  // courses from the racing app (same site: shared storage)
  const saved = store.get('raceCourses', []);
  if (Array.isArray(saved) && saved.length) {
    $('pc-import').hidden = false;
    $('pc-saved').add(new Option('— use a saved course —', ''));
    for (const c of saved) $('pc-saved').add(new Option(c.name, c.id));
    $('pc-saved').addEventListener('change', () => {
      const c = saved.find((x) => x.id === $('pc-saved').value);
      if (!c) return;
      course = JSON.parse(JSON.stringify(c));
      $('pc-twd').value = Math.round(course.twd);
      save();
      render();
      map.fitBounds(L.latLngBounds(Object.values(course.marks).map((m) => [m.lat, m.lon])).pad(0.6));
    });
  }

  function courseCentre() {
    const ms = Object.values(course.marks);
    return { lat: ms.reduce((a, m) => a + m.lat, 0) / ms.length, lon: ms.reduce((a, m) => a + m.lon, 0) / ms.length };
  }
  function moveCourse(to) {
    const from = courseCentre();
    const d = distanceNm(from, to);
    const brg = bearing(from, to);
    for (const [id, m] of Object.entries(course.marks)) course.marks[id] = { ...m, ...destination(m, brg, d) };
    save();
    render();
  }
  function turnCourse(twd) {
    const was = courseAxis(course);
    const turned = rotateCourse(course, twd);
    course.marks = turned.marks;
    course.twd = turned.twd;
    $('pc-twd').value = Math.round(course.twd);
    readForm();
    save();
    render();
    const by = Math.round(angleOff(was, course.twd));
    if (by) toast(`Course turned ${Math.abs(by)}° ${by > 0 ? 'right' : 'left'} to ${Math.round(course.twd)}°`);
  }

  function render() {
    layer.clearLayers();
    $('pc-info').textContent = course ? `${course.name}: wind from ${Math.round(course.twd)}°, ${Object.keys(course.marks).length} marks, ${course.sequence.length - 1} legs.` : 'No course yet.';
    if (!course) return;
    const m = course.marks;
    const ll = (p) => [p.lat, p.lon];
    L.polyline(course.sequence.map((id) => ll(pointOf(course, id))), { color: '#ffb703', weight: 2, dashArray: '6 6', interactive: false }).addTo(layer);
    L.polyline([ll(m.SB), ll(m.SP)], { color: '#2ec27e', weight: 3, interactive: false }).addTo(layer);
    if (m.FB) L.polyline([ll(m.FB), ll(m.FP)], { color: '#4cc9f0', weight: 3, dashArray: '2 4', interactive: false }).addTo(layer);
    for (const [id, mk] of Object.entries(m)) {
      L.marker(ll(mk), {
        draggable: true,
        autoPan: true,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="rc-mark ${ROLE_CLASS[mk.role] ?? 'mark'}">${esc({ SB: 'S', SP: 'P', FB: 'F', FP: 'F' }[id] ?? mk.name)}</div>` }),
      })
        .bindTooltip(esc(mk.name), { direction: 'top', offset: [0, -10] })
        .on('dragend', (e) => {
          const p = e.target.getLatLng();
          course.marks[id] = { ...mk, lat: p.lat, lon: p.lng };
          save();
          render();
        })
        .addTo(layer);
    }
    L.marker(ll(courseCentre()), {
      draggable: true,
      autoPan: true,
      zIndexOffset: 500,
      icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="rc-move" title="Drag to move the whole course">✥</div>' }),
    })
      .on('dragend', (e) => {
        const p = e.target.getLatLng();
        moveCourse({ lat: p.lat, lon: p.lng });
      })
      .addTo(layer);
    const pivot = pointOf(course, 'START');
    const top = pointOf(course, course.sequence[1] ?? 'FINISH');
    L.marker(ll(destination(pivot, courseAxis(course), distanceNm(pivot, top) * 1.25 + 0.02)), {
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

  render();

  return {
    layer,
    render,
    getCourse: () => course,
    /** Replace the course (an online race uses the host's course). Not saved unless `keep`. */
    setCourse(c, keep = false) {
      course = c ? JSON.parse(JSON.stringify(c)) : null;
      if (keep) store.set('playCourse', course);
      for (const fn of listeners) fn(course);
      render();
    },
    onChange(fn) {
      listeners.push(fn);
    },
    windDir: () => readForm().twd,
    createTrainingCourse(centre, twd = 0) {
      $('pc-twd').value = Math.round(norm360(twd));
      return lay(centre, { ...readForm(), type: 'training' });
    },
    setSimMode() {},
  };
}
