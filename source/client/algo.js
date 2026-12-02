/* Multicut — cut decision algorithm (based on Podclip, MIT). Pure function, no DOM. */
(function () {
  var SAMPLE_MS = 50;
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

    var att = {}, rel = {}, latch = {};
    for (s = 1; s <= N; s++) { att["A" + s] = 0; rel["A" + s] = 0; latch["A" + s] = false; }

    var current = null, candidate = null, candSince = -1, lastCut = from;
    var overlapSince = -1, silentFor = 0;
    var events = [];

    for (var i = from; i < to; i++) {
      var q = {};
      for (s = 1; s <= N; s++) {
        var k = "A" + s;
        if (db(k, i) > st.thresholds[k]) {
          att[k]++; rel[k] = releaseN;
          if (att[k] >= attackN) latch[k] = true;
        } else {
          att[k] = 0;
          if (rel[k] > 0) rel[k]--; else latch[k] = false;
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
          var ld = loudest(q, i);
          want = (ld && singleCam[ld]) || current;
        }
      }
      if (want === null) want = current;

      if (want === current) { candidate = null; candSince = -1; continue; }
      if (candidate !== want) { candidate = want; candSince = i; if (current !== null || delayN > 0) continue; }
      if (current === null || ((i - candSince) >= delayN && (i - lastCut) >= minShotN)) {
        var cutAt = current === null ? from : Math.max(lastCut + 1, i - leadN);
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

    // Reactions: a short burst (laugh, "ahaha") where another mic is clearly
    // the loudest gets a short shot of that person, even below minimum shot.
    function addReactions(list) {
      var minN = Math.max(1, Math.round((st.reactionMin || 0.2) * sps));
      var maxN = Math.round(2.5 * sps);
      var lenN = Math.max(1, Math.round((st.reactionLen || 1.2) * sps));
      var gapN = Math.round(3 * sps);
      var edgeN = Math.round(0.6 * sps);
      var bursts = [];
      var cur = null, runStart = -1;
      for (var x = from; x <= to; x++) {
        var who = null;
        if (x < to) {
          var best = null, bv = -Infinity, sv = -Infinity;
          for (var sx = 1; sx <= N; sx++) {
            var kk = "A" + sx, v = db(kk, x);
            if (v > bv) { sv = bv; bv = v; best = kk; } else if (v > sv) sv = v;
          }
          if (best && bv > st.thresholds[best] && bv - sv >= 3) who = best;
        }
        if (who !== cur) {
          if (cur && x - runStart >= minN && x - runStart <= maxN) bursts.push({ k: cur, a: runStart, b: x });
          cur = who; runStart = x;
        }
      }
      var out = list.slice();
      var lastReaction = -Infinity;
      bursts.forEach(function (bu) {
        var cam = singleCam[bu.k];
        if (!cam) return;
        // shot that contains the burst start
        var idx = -1;
        for (var q = out.length - 1; q >= 0; q--) if (out[q].sample <= bu.a) { idx = q; break; }
        if (idx < 0) return;
        var shotCam = out[idx].cam;
        var cams0 = cams[cam - 1];
        if (shotCam === cam || (cams[shotCam - 1] && cams[shotCam - 1].set[bu.k])) return; // already in frame
        var rs = Math.max(from, bu.a - leadN), re = rs + lenN;
        var shotStart = out[idx].sample, shotEnd = (idx + 1 < out.length) ? out[idx + 1].sample : to;
        if (rs - shotStart < edgeN || shotEnd - re < edgeN) return;
        if (rs - lastReaction < gapN) return;
        out.splice(idx + 1, 0, { sample: rs, cam: cam }, { sample: re, cam: shotCam });
        lastReaction = re;
        reactionCount++;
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
