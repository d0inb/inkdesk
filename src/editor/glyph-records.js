// Keep position-specific styling separate from the sample library and the
// global variation seed. Imported pages use page-local UTF-16 offsets so
// reselecting or omitting other pages cannot affect their adjustments.
const GlyphRecords = (() => {
  'use strict';
  const defaults = { size: 100, dy: 0, dx: 0, lift: 0, swing: 0 };
  const limits = {
    size: [60, 150, 1],
    dy: [-3, 3, 0.01],
    dx: [-3, 3, 0.01],
    lift: [0, 1.5, 0.01],
    swing: [0, 25, 1],
  };
  const clamp = (n, k) => {
    const [lo, hi, step] = limits[k];
    return +(Math.round(PenModel.clip(n, lo, hi) / step) * step).toFixed(2);
  };
  function check(raw, text) {
    const result = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
    for (const [key, v] of Object.entries(raw)) {
      const i = Number(key);
      if (
        !Number.isSafeInteger(i) ||
        i < 0 ||
        i >= text.length ||
        String(i) !== key ||
        typeof v?.ch !== 'string' ||
        [...v.ch].length !== 1 ||
        !v.ch.trim() ||
        String.fromCodePoint(text.codePointAt(i)) !== v.ch
      )
        continue;
      const t = { ch: v.ch };
      for (const k of Object.keys(limits))
        if (Number.isFinite(v[k])) {
          const value = clamp(v[k], k);
          if (value !== defaults[k]) t[k] = value;
        }
      if (Object.keys(t).length === 1) continue;
      if (Number.isSafeInteger(v.seed) && v.seed > 0 && v.seed < 2147483647 && (t.lift || t.swing))
        t.seed = v.seed;
      if (Number.isSafeInteger(v.ord) && v.ord > 0 && v.ord < 1e12) t.ord = v.ord;
      if (
        Array.isArray(v.pose) &&
        v.pose.length === 4 &&
        v.pose.every(Number.isFinite) &&
        Number.isSafeInteger(v.pose[0]) &&
        v.pose[0] >= 0 &&
        v.pose[0] <= 4294967295 &&
        v.pose[1] >= 0.6 - 1e-8 &&
        v.pose[1] <= 1.5 + 1e-8 &&
        Math.abs(v.pose[2]) <= 3 &&
        Math.abs(v.pose[3]) <= 3
      )
        t.pose = v.pose.slice();
      result[i] = t;
    }
    return result;
  }
  function load(safe, obj) {
    if (!safe.paged) {
      const d = check(obj.tunes, safe.text);
      if (Object.keys(d).length) safe.tunes = d;
      return;
    }
    const maps = obj.paged?.tunes;
    if (!maps || typeof maps !== 'object' || Array.isArray(maps)) return;
    const pages = sourcePages(safe.paged.source);
    for (const [key, value] of Object.entries(maps)) {
      const n = Number(key);
      if (!Number.isInteger(n) || n < 1 || n > pages.length || String(n) !== key) continue;
      const d = check(value, PageInk.text([pages[n - 1]]));
      if (Object.keys(d).length) (safe.paged.tunes ??= {})[n] = d;
    }
  }
  function get(paged = state.paged, n = paged?.current) {
    return paged ? paged.tunes?.[n] : state.tunes;
  }
  function store(d) {
    const slot = state.paged,
      has = d && Object.keys(d).length;
    if (!slot) {
      if (has) state.tunes = d;
      else delete state.tunes;
      return;
    }
    if (has) (slot.tunes ??= {})[slot.current] = d;
    else if (slot.tunes) {
      delete slot.tunes[slot.current];
      if (!Object.keys(slot.tunes).length) delete slot.tunes;
    }
  }
  function actual(d) {
    if (!d) return;
    const out = {};
    for (const [i, e] of Object.entries(d)) {
      if (!(e.lift || e.swing)) {
        out[i] = e;
        continue;
      }
      const R = PenModel.random(e.seed || 1);
      const dy = R.n(),
        size = R.n();
      out[i] = {
        ...e,
        dy: clamp((e.dy || 0) + dy * (e.lift || 0), 'dy'),
        size: clamp((e.size || 100) + size * (e.swing || 0), 'size'),
      };
    }
    return out;
  }
  // Always edit from the clean, laid-out page. Weak keys let closed pages
  // go immediately. A slider never has to reflow the document or retrace
  // an already transformed glyph.
  const cache = new WeakMap();
  function signature(pg, cfg, offset) {
    let h = 2166136261;
    const mix = (n) => {
      h = Math.imul(h ^ (n | 0), 16777619);
    };
    const str = (s) => {
      for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
    };
    str(
      JSON.stringify([cfg.pen, cfg.top, cfg.reach, cfg.margin, cfg.shiftX, pg.inkFrame, pg.rules, pg.images])
    );
    for (const g of pg.items) {
      mix(g.src - offset);
      mix(g.row);
      str(g.gid || g.ch || '');
      for (const path of g.paths || []) {
        mix(path.length);
        for (const p of path) {
          mix(Math.round(p[0] * 1000));
          mix(Math.round(p[1] * 1000));
        }
      }
    }
    return h >>> 0;
  }
  function fit(pg, cfg, d, offset, editing = null) {
    const last = cache.get(pg),
      base = last?.base || pg,
      clean = { ...base, id: pg.id };
    if (!d || !Object.keys(d).length) return clean;
    const tag = last?.tag ?? signature(base, cfg, offset);
    const saved = editing ? last?.poses || {} : {};
    if (!editing)
      for (const [key, v] of Object.entries(d)) if (v.pose?.[0] === tag) saved[key] = v.pose.slice(1);
    const plan = { saved, editing, solved: {} };
    const result = GlyphFit.apply(clean, cfg, actual(d), offset, plan);
    if (plan.blocked) return null;
    cache.set(result, { base, tag, poses: plan.solved });
    return result;
  }
  function update(pg, cfg, d, offset, editing) {
    const result = fit(pg, cfg, d, offset, editing);
    if (!result) return null;
    const info = cache.get(result);
    if (info && editing) {
      for (const g of result.items) {
        const i = g.src - offset,
          t = d[i];
        if (!t) continue;
        const pose = info.poses[i];
        if (pose) d[i] = { ...t, pose: [info.tag, ...pose] };
        else if (t.pose) {
          d[i] = { ...t };
          delete d[i].pose;
        }
      }
    }
    return result;
  }
  function page(pg, cfg, slot, offset = 0) {
    const d = slot?.tunes?.[pg.number];
    return d ? fit(pg, cfg, d, offset) : pg;
  }
  function flow(view) {
    if (!state.tunes) return view;
    for (const [i, p] of view.pages.entries()) {
      const d = {};
      for (const g of p.items) if (state.tunes[g.src]) d[g.src] = state.tunes[g.src];
      if (Object.keys(d).length) view.pages[i] = fit(p, view.cfg, d, 0);
    }
    return view;
  }
  function move(text, span) {
    if (!state.tunes || text === state.text) return;
    const before = state.text,
      after = {};
    let a = 0,
      b = 0;
    // The insertion point disambiguates edits inside a run such as 工工工.
    if (span && span.text === before) {
      let { start, end } = span;
      if (start === end && text.length < before.length) {
        if (/Backward$/i.test(span.kind)) start -= before.length - text.length;
        else end += before.length - text.length;
      }
      if (
        start >= 0 &&
        end <= before.length &&
        start <= end &&
        start + before.length - end <= text.length &&
        text.startsWith(before.slice(0, start)) &&
        text.endsWith(before.slice(end))
      ) {
        a = start;
        b = before.length - end;
      } else span = null;
    } else span = null;
    if (!span) {
      while (a < Math.min(before.length, text.length) && before[a] === text[a]) a++;
      while (
        b < Math.min(before.length, text.length) - a &&
        before[before.length - b - 1] === text[text.length - b - 1]
      )
        b++;
    }
    for (const [key, v] of Object.entries(state.tunes)) {
      const i = +key,
        j = i + v.ch.length <= a ? i : i >= before.length - b ? i + text.length - before.length : -1;
      if (j >= 0 && text.startsWith(v.ch, j)) after[j] = v;
    }
    store(after);
  }
  function toFlow(slot) {
    const d = {};
    let at = 0;
    for (const [p, src] of selectedSources(slot).entries()) {
      if (p) at += 2;
      const removed = new Set(slot.omitted?.[src.number] || []),
        map = slot.tunes?.[src.number];
      let first = true,
        pos = 0;
      for (const [i, line] of src.lines.entries()) {
        if (!removed.has(i)) {
          if (!first) at++;
          first = false;
          if (map) for (let j = 0; j < line.s.length; j++) if (map[pos + j]) d[at + j] = map[pos + j];
          at += line.s.length;
        }
        pos += line.s.length + 1;
      }
    }
    return d;
  }
  return { defaults, limits, clamp, check, load, get, store, actual, page, flow, move, toFlow, update };
})();
