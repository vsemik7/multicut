/* Multicut — cut decision algorithm (based on Podclip, MIT). Pure function, no DOM. */
(function () {
  var SAMPLE_MS = 50;
  var ONSET_DB = 6;    // how far below the threshold a phrase may start
  var ONSET_BACK = 6;  // samples (0.3 s) we may walk back to find it
  var OVERLAP_HOLD = { off: Infinity, low: 1.2, medium: 0.6, high: 0.25 }; // seconds of crosstalk before going wide

  function decideEdits(curves, st, totalDur, range) {
    var sps = 1000 / SAMPLE_MS;
    var from = range ? Math.floor(range.from * sps) : 0;
    var to = range ? Math.floor(range.to * sps) : Math.floor(totalDur * sps);
    var N = st.speakerCount, C = st.cameraCount;

    var cams = [];
    for (var c = 1; c <= C; c++) {
      var set = {};
      for (var s = 1; s <= N; s++) if (st.tags["V" + c + "_A" + s]) set["A" + s] = true;
      cams.push({ cam: c, set: set, size: Object.keys(set).length });
    }
    var widest = cams.slice().sort(function (a, b) { return b.size - a.size || a.cam - b.cam; })[0].cam;
    function keyOf(set) { return Object.keys(set).sort().join(","); }
    function pickCamera(active) {
      var n = Object.keys(active).length;
      if (!n) return null;
      var k = keyOf(active), i, best = null;
      for (i = 0; i < cams.length; i++) if (cams[i].size && keyOf(cams[i].set) === k) return cams[i].cam;
      for (i = 0; i < cams.length; i++) {
        var ok = cams[i].size >= n;
        for (var a in active) if (!cams[i].set[a]) ok = false;
        if (ok && (!best || cams[i].size < best.size)) best = cams[i];
      }
      return best ? best.cam : null;
    }
    // camera for a single speaker: smallest shot that shows them
    var singleCam = {};
    for (s = 1; s <= N; s++) {
      var one = {}; one["A" + s] = true;
      singleCam["A" + s] = pickCamera(one);
    }
    function db(k, i) { var cv = curves[k]; var v = cv ? cv[i] : -120; return (v === undefined || !isFinite(v)) ? -120 : v; }
    // the threshold is crossed a little after the first sound of a phrase:
    // walk back over the rising edge (up to ONSET_BACK) so a soft first
    // syllable is not cut off
    function phraseStart(k, j) {
      var floor = st.thresholds[k] - ONSET_DB, lim = Math.max(from, j - ONSET_BACK);
      while (j > lim && db(k, j - 1) > floor && db(k, j - 1) <= db(k, j) + 1) j--;
      return j;
    }
    function loudest(set, i) {
      var best = null, bd = -Infinity;
      for (var k in set) { var v = db(k, i); if (v > bd) { bd = v; best = k; } }
      return best;
    }

    var attackN = Math.max(1, Math.round(st.attack * sps));
    var releaseN = Math.round(st.release * sps);
    var minShotN = Math.max(1, Math.round(st.minShot * sps));
    var delayN = Math.round(st.delayCuts * sps);
    var leadN = Math.round(st.leadIn * sps);
    var overlapN = OVERLAP_HOLD[st.wideFreq] === Infinity ? Infinity : Math.round(OVERLAP_HOLD[st.wideFreq] * sps);
    var silenceN = st.silenceWide > 0 ? Math.round(st.silenceWide * sps) : Infinity;

    var att = {}, rel = {}, latch = {}, onset = {};
    for (s = 1; s <= N; s++) { att["A" + s] = 0; rel["A" + s] = 0; latch["A" + s] = false; onset["A" + s] = -1; }

    var current = null, candidate = null, candSince = -1, candOnset = -1, lastCut = from;
    var overlapSince = -1, silentFor = 0;
    var events = [];

    for (var i = from; i < to; i++) {
      var q = {};
      for (s = 1; s <= N; s++) {
        var k = "A" + s;
        if (db(k, i) > st.thresholds[k]) {
          att[k]++; rel[k] = releaseN;
          // remember where this phrase really started (first sample above threshold)
          if (att[k] >= attackN) { if (!latch[k]) onset[k] = phraseStart(k, i - att[k] + 1); latch[k] = true; }
        } else {
          att[k] = 0;
          if (rel[k] > 0) rel[k]--; else { latch[k] = false; onset[k] = -1; }
        }
        if (latch[k]) q[k] = true;
      }
      // dominance: one mic clearly louder -> others are bleed
      var qk = Object.keys(q);
      if (qk.length > 1) {
        var vals = qk.map(function (kk) { return { k: kk, v: db(kk, i) }; }).sort(function (a, b) { return b.v - a.v; });
        if (vals[0].v - vals[1].v >= st.dominance) { q = {}; q[vals[0].k] = true; qk = [vals[0].k]; }
      }

      var want;
      if (qk.length === 0) {
        silentFor++;
        overlapSince = -1;
        want = (silentFor >= silenceN && C > 1) ? widest : current;
      } else {
        silentFor = 0;
        if (qk.length > 1) {
          if (overlapSince < 0) overlapSince = i;
          if (i - overlapSince < overlapN) {
            var l = loudest(q, i); var only = {}; only[l] = true; q = only;
          }
        } else {
          overlapSince = -1;
        }
        want = pickCamera(q);
        if (want === null) {
          // nobody's camera shows them all: keep the shot while the person in
          // it is still talking/laughing instead of chasing whoever is loudest
          // this instant (bleed makes that flicker)
          var curSet = current !== null && cams[current - 1] ? cams[current - 1].set : null, stay = false;
          if (curSet) for (var cq in q) if (curSet[cq]) stay = true;
          if (stay) want = current;
          else {
            var ld = loudest(q, i);
            want = (ld && singleCam[ld]) || current;
          }
        }
      }
      if (want === null) want = current;

      if (want === current) { candidate = null; candSince = -1; candOnset = -1; continue; }
      if (candidate !== want) {
        candidate = want; candSince = i;
        // the cut belongs at the start of the speech that triggered it, not at
        // the moment it was detected (attack + delay later)
        candOnset = i;
        // only a phrase that is just being recognised moves the cut back; a
        // speaker who has been talking for a while keeps the cut where the
        // switch actually happens
        for (var qq in q) if (onset[qq] >= 0 && i - onset[qq] <= attackN + ONSET_BACK + 1 && onset[qq] < candOnset) candOnset = onset[qq];
        if (current !== null || delayN > 0) continue;
      }
      if (current === null || ((i - candSince) >= delayN && (i - lastCut) >= minShotN)) {
        var cutAt = current === null ? from : Math.max(lastCut + 1, candOnset - leadN);
        events.push({ sample: cutAt, cam: candidate });
        current = candidate; lastCut = cutAt; candidate = null; candSince = -1;
      }
    }

    if (!events.length) events.push({ sample: from, cam: widest });
    if (events[0].sample > from) events[0].sample = from;

    events = normalize(events);
    events = mergeShort(events, minShotN, to);
    if (st.maxShot > 0 && C > 1) events = addCutaways(events, Math.round(st.maxShot * sps), Math.max(1, Math.round(st.cutawayLen * sps)), minShotN, to);
    var reactionCount = 0;
    if (st.reactions && C > 1) events = addReactions(events);

    // Reactions: someone who laughs (a short loud burst where their mic is
    // clearly the loudest) gets their own shot for as long as they laugh.
    // When another person starts laughing meanwhile, the cut goes on to them
    // instead of back to the main shot, so a group laugh plays as a chain.
    function addReactions(list) {
      var minN = Math.max(1, Math.round((st.reactionMin || 0.2) * sps));
      var lenN = Math.max(1, Math.round((st.reactionLen || 1.2) * sps)); // shortest reaction shot
      var maxLaughN = Math.round(4 * sps);      // longer than this is talking, not a laugh
      var maxShotN = Math.round(3 * sps);       // one person's reaction shot at most
      var holdN = Math.round(0.8 * sps);        // stay on a reaction at least this long before handing over
      var tailN = Math.round(0.2 * sps);        // keep the laugh's tail
      var gapClose = Math.round(0.25 * sps);    // short dips inside one laugh
      var gapN = Math.round(2 * sps);           // pause between separate reaction chains
      var edgeN = Math.round(0.6 * sps);
      var bursts = [];
      // per speaker: runs above their own threshold (small dips closed) in
      // which they were clearly the loudest for at least minN samples
      for (var sx = 1; sx <= N; sx++) {
        var kk = "A" + sx, thr = st.thresholds[kk];
        if (!singleCam[kk]) continue;
        var a = -1, lastOn = -1, lead = 0, peak = -1, peakDb = -120;
        for (var x = from; x <= to; x++) {
          var on = x < to && db(kk, x) > thr;
          if (on) {
            if (a < 0) { a = x; lead = 0; peak = -1; peakDb = -120; }
            if (db(kk, x) > peakDb) peakDb = db(kk, x);
            lastOn = x;
            var other = -Infinity;
            for (var oy = 1; oy <= N; oy++) if (oy !== sx) other = Math.max(other, db("A" + oy, x));
            if (db(kk, x) - other >= 3) { lead++; if (peak < 0) peak = x; }
          } else if (a >= 0 && (x - lastOn > gapClose || x >= to)) {
            var len = lastOn + 1 - a;
            // a sharp laugh may lead the others only briefly but stands out a lot
            if ((lead >= minN || (lead >= 2 && peakDb >= thr + 12)) && len >= minN && len <= maxLaughN) bursts.push({ k: kk, a: phraseStart(kk, Math.max(a, peak - ONSET_BACK)), b: lastOn + 1 });
            a = -1;
          }
        }
      }
      bursts.sort(function (p, q) { return p.a - q.a; });

      // build chains of overlapping laughs
      var chains = [], ch = null;
      bursts.forEach(function (bu) {
        if (ch && bu.a < ch.end + tailN) {
          var last = ch.shots[ch.shots.length - 1];
          if (bu.k === last.k) { ch.end = Math.max(ch.end, bu.b); last.b = Math.max(last.b, bu.b); return; }
          if (bu.b <= last.b) return;                 // laugh inside the current one: stay
          ch.shots.push({ k: bu.k, a: Math.max(bu.a, last.a + holdN), b: bu.b });
          ch.end = Math.max(ch.end, bu.b);
          return;
        }
        ch = { shots: [{ k: bu.k, a: bu.a, b: bu.b }], end: bu.b };
        chains.push(ch);
      });

      if (typeof window !== "undefined") window.__multicutChains = chains; // debugging
      var out = list.slice(), lastReaction = -Infinity;
      chains.forEach(function (c) {
        // shot that contains the chain start
        var idx = -1;
        for (var q = out.length - 1; q >= 0; q--) if (out[q].sample <= c.shots[0].a) { idx = q; break; }
        if (idx < 0) return;
        var shotCam = out[idx].cam;
        var shotStart = out[idx].sample, shotEnd = (idx + 1 < out.length) ? out[idx + 1].sample : to;
        // laughs of people already in the main shot add nothing
        var shots = c.shots.filter(function (sh) { var cm = cams[shotCam - 1]; return !(cm && cm.set[sh.k]); });
        if (!shots.length) return;
        var rs = Math.max(from, shots[0].a - leadN);
        if (rs - shotStart < edgeN) return;
        if (rs - lastReaction < gapN) return;
        var ev = [], t0 = rs;
        for (var j = 0; j < shots.length; j++) {
          var cam = singleCam[shots[j].k];
          var startAt = j === 0 ? rs : Math.max(shots[j].a - leadN, t0 + holdN);
          var nextA = j + 1 < shots.length ? Math.max(shots[j + 1].a - leadN, startAt + holdN) : Infinity;
          var stopAt = Math.min(nextA, Math.max(startAt + lenN, shots[j].b + tailN), startAt + maxShotN);
          if (stopAt - startAt < Math.min(lenN, holdN)) continue;
          if (ev.length && ev[ev.length - 1].cam === cam) { ev[ev.length - 1].end = stopAt; t0 = startAt; continue; }
          ev.push({ sample: startAt, cam: cam, end: stopAt });
          t0 = startAt;
          if (stopAt < nextA) break;                // chain broke: back to the main shot
        }
        // the chain lives inside the main shot; if it reaches the shot's end,
        // the next main cut simply takes over from the reaction
        ev = ev.filter(function (e) { return shotEnd - e.sample >= holdN; });
        if (!ev.length) return;
        var re = ev[ev.length - 1].end, runsOut = shotEnd - re < edgeN;
        if (runsOut) re = shotEnd;
        var ins = [];
        ev.forEach(function (e) { ins.push({ sample: e.sample, cam: e.cam }); });
        if (!runsOut) ins.push({ sample: re, cam: shotCam });
        Array.prototype.splice.apply(out, [idx + 1, 0].concat(ins));
        lastReaction = re;
        reactionCount += ev.length;
      });
      return normalize(out);
    }

    function normalize(list) {
      var out = [];
      list.forEach(function (e) {
        if (out.length && out[out.length - 1].cam === e.cam) return;
        if (out.length && e.sample <= out[out.length - 1].sample) { out[out.length - 1] = { sample: out[out.length - 1].sample, cam: e.cam }; return; }
        out.push({ sample: e.sample, cam: e.cam });
      });
      // drop same-cam neighbours created by replacement
      var clean = [];
      out.forEach(function (e) { if (!clean.length || clean[clean.length - 1].cam !== e.cam) clean.push(e); });
      return clean;
    }
    function mergeShort(list, minN, end) {
      var out = list.slice(), changed = true;
      while (changed && out.length > 1) {
        changed = false;
        for (var j = 0; j < out.length; j++) {
          var e = out[j].sample, f = (j + 1 < out.length) ? out[j + 1].sample : end;
          if (f - e < minN) {
            if (j === 0) out[1].sample = out[0].sample; // first shot too short: next one starts earlier
            out.splice(j, 1);
            out = normalize(out);
            changed = true;
            break;
          }
        }
      }
      return out;
    }
    function cutawayFor(cam) {
      var order = cams.slice().sort(function (a, b) { return b.size - a.size || a.cam - b.cam; });
      for (var j = 0; j < order.length; j++) if (order[j].cam !== cam) return order[j].cam;
      return null;
    }
    function addCutaways(list, maxN, cutN, minN, end) {
      var out = [];
      for (var j = 0; j < list.length; j++) {
        var start = list[j].sample, stop = (j + 1 < list.length) ? list[j + 1].sample : end, cam = list[j].cam;
        out.push({ sample: start, cam: cam });
        var other = cutawayFor(cam);
        if (other === null) continue;
        var pos = start;
        // insert a cutaway every maxN while enough of the shot remains after it
        while (stop - pos > maxN + cutN + minN) {
          out.push({ sample: pos + maxN, cam: other });
          out.push({ sample: pos + maxN + cutN, cam: cam });
          pos = pos + maxN + cutN;
        }
      }
      return normalize(out);
    }

    // per-camera segments
    var segs = {};
    for (c = 1; c <= C; c++) segs[c] = [];
    var stats = { shots: events.length, perCam: {}, min: Infinity, max: 0, total: (to - from) / sps };
    for (c = 1; c <= C; c++) stats.perCam[c] = { sec: 0, shots: 0 };
    for (var e = 0; e < events.length; e++) {
      var a = events[e].sample, b = (e + 1 < events.length) ? events[e + 1].sample : to;
      var len = (b - a) / sps;
      stats.perCam[events[e].cam].sec += len;
      stats.perCam[events[e].cam].shots++;
      if (e > 0 && e < events.length - 1) { stats.min = Math.min(stats.min, len); }
      stats.max = Math.max(stats.max, len);
      for (c = 1; c <= C; c++) segs[c].push({ startSec: a / sps, endSec: b / sps, enabled: events[e].cam === c });
    }
    if (!isFinite(stats.min)) stats.min = stats.max;
    stats.avg = stats.total / Math.max(1, events.length);

    var tracks = [];
    for (c = 1; c <= C; c++) tracks.push({ videoTrackIndex: c - 1, segments: segs[c] });
    stats.reactions = reactionCount;
    return { tracks: tracks, eventCount: events.length, stats: stats, events: events };
  }

  window.MulticutAlgo = { decideEdits: decideEdits, SAMPLE_MS: SAMPLE_MS };
})();
