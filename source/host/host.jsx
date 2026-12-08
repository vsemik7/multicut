/*
 * Multicut (derived from Podclip, MIT; see LICENSE-podclip.txt) — ExtendScript host code.
 *
 * Runs inside Premiere. Bridges between the panel and the active sequence.
 *
 * Phase 1 surface:
 *   Podclip.getSequenceSummary()      -> JSON describing active sequence tracks
 *   Podclip.getSequenceInfo()         -> JSON describing tracks + clips
 *   Podclip.getSequenceIDs()                    -> project sequence IDs
 *   Podclip.duplicateActiveSequence(sequenceID) -> clone sequence
 *   Podclip.resolveDuplicatedSequence(ids)      -> identify clone
 *   Podclip.activateSequence(sequenceID)        -> open sequence
 *   Podclip.getActiveSequenceID()               -> active sequence ID
 *   Podclip.applyEditDecisions(json)  -> razor + toggle Enabled per the EDL
 *   Podclip.ping()                    -> "pong" (sanity check)
 */

#target premierepro

// ExtendScript does not guarantee a global JSON object. Other Premiere panels
// sometimes load one into the shared scripting engine, which made Multicut's
// host bridge depend on panel load order. Provide the small JSON surface used
// below when the host does not already provide it.
if (typeof JSON === "undefined") JSON = {};
(function (json) {
  if (typeof json.stringify !== "function") {
    json.stringify = function (value) {
      var stack = [];

      function quote(text) {
        var out = '"', i, ch, code;
        text = String(text);
        for (i = 0; i < text.length; i++) {
          ch = text.charAt(i);
          code = text.charCodeAt(i);
          if (ch === '"') out += '\\"';
          else if (ch === "\\") out += "\\\\";
          else if (ch === "\b") out += "\\b";
          else if (ch === "\f") out += "\\f";
          else if (ch === "\n") out += "\\n";
          else if (ch === "\r") out += "\\r";
          else if (ch === "\t") out += "\\t";
          else if (code < 32 || code === 0x2028 || code === 0x2029) {
            out += "\\u" + ("0000" + code.toString(16)).slice(-4);
          } else out += ch;
        }
        return out + '"';
      }

      function encode(item) {
        var type = typeof item, i, key, part, parts = [], isArray;
        if (item === null) return "null";
        if (type === "string") return quote(item);
        if (type === "number") return isFinite(item) ? String(item) : "null";
        if (type === "boolean") return item ? "true" : "false";
        if (type !== "object") return undefined;

        for (i = 0; i < stack.length; i++) {
          if (stack[i] === item) throw new Error("Converting circular structure to JSON");
        }
        stack.push(item);
        isArray = Object.prototype.toString.call(item) === "[object Array]";
        if (isArray) {
          for (i = 0; i < item.length; i++) {
            part = encode(item[i]);
            parts.push(part === undefined ? "null" : part);
          }
          stack.pop();
          return "[" + parts.join(",") + "]";
        }
        for (key in item) {
          if (Object.prototype.hasOwnProperty.call(item, key)) {
            part = encode(item[key]);
            if (part !== undefined) parts.push(quote(key) + ":" + part);
          }
        }
        stack.pop();
        return "{" + parts.join(",") + "}";
      }

      return encode(value);
    };
  }

  if (typeof json.parse !== "function") {
    json.parse = function (text) {
      text = String(text);
      var pos = 0;

      function fail() { throw new Error("Invalid JSON at position " + pos); }
      function whitespace() {
        while (text.charAt(pos) === " " || text.charAt(pos) === "\t" || text.charAt(pos) === "\r" || text.charAt(pos) === "\n") pos++;
      }
      function stringValue() {
        var out = "", ch, esc, hex;
        if (text.charAt(pos++) !== '"') fail();
        while (pos < text.length) {
          ch = text.charAt(pos++);
          if (ch === '"') return out;
          if (ch === "\\") {
            esc = text.charAt(pos++);
            if (esc === '"' || esc === "\\" || esc === "/") out += esc;
            else if (esc === "b") out += "\b";
            else if (esc === "f") out += "\f";
            else if (esc === "n") out += "\n";
            else if (esc === "r") out += "\r";
            else if (esc === "t") out += "\t";
            else if (esc === "u") {
              hex = text.substr(pos, 4);
              if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail();
              out += String.fromCharCode(parseInt(hex, 16));
              pos += 4;
            } else fail();
          } else {
            if (ch.charCodeAt(0) < 32) fail();
            out += ch;
          }
        }
        fail();
      }
      function numberValue() {
        var match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+\-]?[0-9]+)?/.exec(text.slice(pos));
        if (!match) fail();
        pos += match[0].length;
        return Number(match[0]);
      }
      function value() {
        var ch, result, key;
        whitespace();
        ch = text.charAt(pos);
        if (ch === '"') return stringValue();
        if (ch === "{") {
          pos++;
          result = {};
          whitespace();
          if (text.charAt(pos) === "}") { pos++; return result; }
          while (pos < text.length) {
            whitespace();
            if (text.charAt(pos) !== '"') fail();
            key = stringValue();
            whitespace();
            if (text.charAt(pos++) !== ":") fail();
            result[key] = value();
            whitespace();
            ch = text.charAt(pos++);
            if (ch === "}") return result;
            if (ch !== ",") fail();
          }
          fail();
        }
        if (ch === "[") {
          pos++;
          result = [];
          whitespace();
          if (text.charAt(pos) === "]") { pos++; return result; }
          while (pos < text.length) {
            result.push(value());
            whitespace();
            ch = text.charAt(pos++);
            if (ch === "]") return result;
            if (ch !== ",") fail();
          }
          fail();
        }
        if (ch === "-" || (ch >= "0" && ch <= "9")) return numberValue();
        if (text.substr(pos, 4) === "true") { pos += 4; return true; }
        if (text.substr(pos, 5) === "false") { pos += 5; return false; }
        if (text.substr(pos, 4) === "null") { pos += 4; return null; }
        fail();
      }

      var result = value();
      whitespace();
      if (pos !== text.length) fail();
      return result;
    };
  }
})(JSON);

var MulticutHost = (function () {
  var TICKS_PER_SECOND = 254016000000; // Premiere's internal time unit

  function ping() {
    return "pong";
  }

  function ticksToSeconds(ticksStr) {
    // ticks come back from the API as strings to avoid 32-bit precision loss.
    var ticks = parseFloat(ticksStr);
    if (!isFinite(ticks)) return 0;
    return ticks / TICKS_PER_SECOND;
  }

  function getSequenceInfo() {
    var seq = app.project.activeSequence;
    if (!seq) {
      return JSON.stringify({ ok: false, error: "No active sequence." });
    }

    var fps = 1.0 / seq.timebase * TICKS_PER_SECOND;
    // seq.timebase is ticks per frame; fps = TICKS_PER_SECOND / timebase.
    // The expression above is just rearranged; keep simple form for clarity:
    fps = TICKS_PER_SECOND / parseFloat(seq.timebase);

    var info = {
      ok: true,
      name: seq.name,
      sequenceID: seq.sequenceID,
      fps: fps,
      sampleRate: seq.audioFrameRate ? parseFloat(seq.audioFrameRate.seconds) : null,
      audioTracks: [],
      videoTracks: [],
      inSec: null,
      outSec: null
    };
    // sequence In/Out (for "process only In-Out" mode)
    try { info.inSec = seq.getInPointAsTime().seconds; } catch (eIn) {}
    try { info.outSec = seq.getOutPointAsTime().seconds; } catch (eOut) {}

    var i, j, track, clip, clipInfo, clips;

    for (i = 0; i < seq.audioTracks.numTracks; i++) {
      track = seq.audioTracks[i];
      clips = [];
      for (j = 0; j < track.clips.numItems; j++) {
        clip = track.clips[j];
        clipInfo = {
          index: j,
          name: clip.name,
          startSec: ticksToSeconds(clip.start.ticks),
          endSec: ticksToSeconds(clip.end.ticks),
          inPointSec: ticksToSeconds(clip.inPoint.ticks),
          outPointSec: ticksToSeconds(clip.outPoint.ticks),
          mediaPath: clip.projectItem ? clip.projectItem.getMediaPath() : null
        };
        clips.push(clipInfo);
      }
      info.audioTracks.push({
        index: i,
        name: track.name || ("A" + (i + 1)),
        clips: clips
      });
    }

    for (i = 0; i < seq.videoTracks.numTracks; i++) {
      track = seq.videoTracks[i];
      clips = [];
      for (j = 0; j < track.clips.numItems; j++) {
        clip = track.clips[j];
        clipInfo = {
          index: j,
          name: clip.name,
          startSec: ticksToSeconds(clip.start.ticks),
          endSec: ticksToSeconds(clip.end.ticks)
        };
        clips.push(clipInfo);
      }
      info.videoTracks.push({
        index: i,
        name: track.name || ("V" + (i + 1)),
        clips: clips
      });
    }

    return JSON.stringify(info);
  }

  function getSequenceSummary() {
    var seq = app.project.activeSequence;
    if (!seq) {
      return JSON.stringify({ ok: false, error: "No active sequence." });
    }

    var fps = TICKS_PER_SECOND / parseFloat(seq.timebase);
    var info = {
      ok: true,
      name: seq.name,
      sequenceID: seq.sequenceID,
      fps: fps,
      sampleRate: seq.audioFrameRate ? parseFloat(seq.audioFrameRate.seconds) : null,
      audioTracks: [],
      videoTracks: []
    };

    var i, track;
    for (i = 0; i < seq.audioTracks.numTracks; i++) {
      track = seq.audioTracks[i];
      info.audioTracks.push({ index: i, name: track.name || ("A" + (i + 1)), clips: [] });
    }
    for (i = 0; i < seq.videoTracks.numTracks; i++) {
      track = seq.videoTracks[i];
      info.videoTracks.push({ index: i, name: track.name || ("V" + (i + 1)), clips: [] });
    }

    return JSON.stringify(info);
  }

  function duplicateActiveSequence(expectedSequenceID) {
    var seq = app.project.activeSequence;
    if (!seq) return JSON.stringify({ ok: false, error: "No active sequence." });
    if (expectedSequenceID && seq.sequenceID !== expectedSequenceID) {
      return JSON.stringify({
        ok: false,
        error: "The scanned timeline is no longer active. Click Scan Timeline on the sequence you want and run again."
      });
    }
    if (typeof seq.clone !== "function") {
      return JSON.stringify({ ok: false, error: "This Premiere version does not expose sequence.clone()." });
    }
    // Check the undocumented razor bridge before making a duplicate. A future
    // Premiere release may keep CEP working while removing the QE interface.
    try {
      app.enableQE();
      var qeSeq = qe.project.getActiveSequence();
      var qeTrack = qeSeq && qeSeq.getVideoTrackAt(0);
      if (!qeTrack || typeof qeTrack.razor !== "function") {
        return JSON.stringify({ ok: false, error: "This Premiere version does not expose QE video-track razor. No sequence was duplicated." });
      }
    } catch (compatibilityError) {
      return JSON.stringify({ ok: false, error: "Premiere QE razor is unavailable. No sequence was duplicated: " + compatibilityError.toString() });
    }

    try {
      seq.clone();
    } catch (e) {
      return JSON.stringify({ ok: false, error: "Could not duplicate sequence: " + e.toString() });
    }
    return JSON.stringify({ ok: true });
  }

  function getSequenceIDs() {
    return JSON.stringify(collectSequenceIDs());
  }

  function resolveDuplicatedSequence(beforeIDsJSON, originalName) {
    var beforeIDs;
    try {
      beforeIDs = JSON.parse(beforeIDsJSON);
    } catch (e) {
      return JSON.stringify({ ok: false, error: "Could not verify duplicated sequence: " + e.toString() });
    }
    if (app.project.sequences.numSequences <= beforeIDs.length) {
      return JSON.stringify({ ok: false, error: "Premiere did not create a duplicate sequence." });
    }

    var newSeq = findNewSequence(beforeIDs);
    if (!newSeq) return JSON.stringify({ ok: false, error: "Could not find duplicated sequence." });

    var duplicateSequenceID;
    var duplicateName;
    try {
      duplicateSequenceID = newSeq.sequenceID;
      duplicateName = newSeq.name || (originalName + " Copy");
    } catch (e1) {
      return JSON.stringify({ ok: false, error: "Duplicated sequence, but could not read its identity: " + e1.toString() });
    }

    return JSON.stringify({
      ok: true,
      originalName: originalName,
      duplicateName: duplicateName,
      sequenceID: duplicateSequenceID
    });
  }

  function activateSequence(sequenceID) {
    var seq = findSequenceByID(sequenceID);
    if (!seq) return JSON.stringify({ ok: false, error: "Could not find the duplicated sequence." });
    try {
      app.project.openSequence(sequenceID);
    } catch (e) {
      return JSON.stringify({ ok: false, error: "Could not open the duplicated sequence: " + e.toString() });
    }
    return JSON.stringify({ ok: true, sequenceID: sequenceID });
  }

  function getActiveSequenceID() {
    var seq = app.project.activeSequence;
    return JSON.stringify({ ok: true, sequenceID: seq ? seq.sequenceID : "" });
  }

  /*
   * applyEditDecisions(payload)
   *
   * payload: {
   *   tracks: [
   *     {
   *       videoTrackIndex: 0,
   *       segments: [
   *         { startSec: 0.0,   endSec: 2.3,  enabled: true  },
   *         { startSec: 2.3,   endSec: 2.6,  enabled: false },
   *         ...
   *       ]
   *     },
   *     ...
   *   ]
   * }
   *
   * For every distinct boundary time, razor the track if a clip crosses it.
   * Then walk segments and toggle each resulting sub-clip's Enabled flag.
   */
  function applyEditDecisions(jsonPayload) {
    // Multicut fast writer:
    //  - each track is razored only where ITS camera switches on/off
    //    (not at every shot boundary of every camera)
    //  - the clip collection is read once; state lookup is a binary search
    //  - disabled flag is written only when it changes; in delete mode the
    //    clip is removed directly without toggling first
    var seq = app.project.activeSequence;
    if (!seq) return JSON.stringify({ ok: false, error: "No active sequence." });
    var payload;
    try { payload = JSON.parse(jsonPayload); }
    catch (e) { return JSON.stringify({ ok: false, error: "Bad payload: " + e.toString() }); }
    if (payload.targetSequenceID && seq.sequenceID !== payload.targetSequenceID) {
      return JSON.stringify({ ok: false, error: "Refusing to write: the duplicated sequence is not active." });
    }
    var qeSeq;
    try {
      app.enableQE();
      qeSeq = qe.project.getActiveSequence();
      if (!qeSeq) return JSON.stringify({ ok: false, error: "Premiere QE timeline is unavailable." });
    } catch (qeError) {
      return JSON.stringify({ ok: false, error: "Premiere QE timeline is unavailable: " + qeError.toString() });
    }

    var fps = TICKS_PER_SECOND / parseFloat(seq.timebase);
    var del = !!payload.deleteDisabled;
    var razorCount = 0, toggleCount = 0, deleted = 0;
    var tRazor = 0, tToggle = 0, tDelete = 0, t0;
    var i, j, k;

    for (i = 0; i < payload.tracks.length; i++) {
      var plan = payload.tracks[i];
      var vTrack = seq.videoTracks[plan.videoTrackIndex];
      if (!vTrack) continue;
      var qeTrack = qeSeq.getVideoTrackAt(plan.videoTrackIndex);
      if (!qeTrack || typeof qeTrack.razor !== "function") {
        return JSON.stringify({ ok: false, error: "Premiere QE razor is unavailable for V" + (plan.videoTrackIndex + 1) + "." });
      }

      // runs of equal state, snapped to frames
      var runs = [];
      for (j = 0; j < plan.segments.length; j++) {
        var sg = plan.segments[j];
        var a = Math.round(sg.startSec * fps), b = Math.round(sg.endSec * fps);
        if (b <= a) continue;
        if (runs.length && runs[runs.length - 1].en === sg.enabled && runs[runs.length - 1].b === a) runs[runs.length - 1].b = b;
        else runs.push({ a: a, b: b, en: !!sg.enabled });
      }
      if (!runs.length) continue;

      // 1. razor at run edges only
      t0 = new Date().getTime();
      var cuts = [runs[0].a];
      for (j = 0; j < runs.length; j++) cuts.push(runs[j].b);
      for (j = 0; j < cuts.length; j++) {
        try { qeTrack.razor(framesToTimecode(cuts[j], fps)); razorCount++; } catch (eR) {}
      }
      tRazor += new Date().getTime() - t0;

      // 2. one pass over the clips
      t0 = new Date().getTime();
      var clips = vTrack.clips;
      var n = clips.numItems;
      var doomed = [];
      var lo0 = runs[0].a, hi0 = runs[runs.length - 1].b;
      for (k = 0; k < n; k++) {
        var clip = clips[k];
        var mid = (parseFloat(clip.start.ticks) + parseFloat(clip.end.ticks)) / 2 / TICKS_PER_SECOND * fps;
        if (mid < lo0 || mid >= hi0) continue;          // outside processed range: untouched
        var lo = 0, hi = runs.length - 1, r = -1;
        while (lo <= hi) {
          var m = (lo + hi) >> 1;
          if (mid < runs[m].a) hi = m - 1;
          else if (mid >= runs[m].b) lo = m + 1;
          else { r = m; break; }
        }
        if (r < 0) continue;
        var want = runs[r].en;
        if (del) {
          if (!want) doomed.push(clip);
          else if (clip.disabled) { clip.disabled = false; toggleCount++; }
        } else if (clip.disabled !== !want) {
          clip.disabled = !want; toggleCount++;
        }
      }
      tToggle += new Date().getTime() - t0;

      // 3. delete (back to front)
      t0 = new Date().getTime();
      for (k = doomed.length - 1; k >= 0; k--) {
        try { doomed[k].remove(0, 0); deleted++; } catch (eD) {}
      }
      tDelete += new Date().getTime() - t0;
    }

    return JSON.stringify({
      ok: true,
      razored: razorCount,
      toggled: toggleCount,
      deleted: del ? deleted : null,
      ms: { razor: tRazor, toggle: tToggle, del: tDelete }
    });
  }

  function framesToTimecode(totalFrames, fps) {
    var fpsInt = Math.round(fps);
    var ff = totalFrames % fpsInt;
    var totalSec = Math.floor(totalFrames / fpsInt);
    function pad(x) { return x < 10 ? "0" + x : "" + x; }
    return pad(Math.floor(totalSec / 3600)) + ":" + pad(Math.floor(totalSec / 60) % 60) + ":" + pad(totalSec % 60) + ":" + pad(ff);
  }

  function secondsToTimecodeString(sec, seq) {
    // Premiere's QE razor accepts a timecode string. Build HH:MM:SS:FF.
    var fps = TICKS_PER_SECOND / parseFloat(seq.timebase);
    var totalFrames = Math.round(sec * fps);
    var fpsInt = Math.round(fps);
    var ff = totalFrames % fpsInt;
    var totalSec = Math.floor(totalFrames / fpsInt);
    var ss = totalSec % 60;
    var mm = Math.floor(totalSec / 60) % 60;
    var hh = Math.floor(totalSec / 3600);
    function pad(n) { return n < 10 ? "0" + n : "" + n; }
    return pad(hh) + ":" + pad(mm) + ":" + pad(ss) + ":" + pad(ff);
  }

  function collectSequenceIDs() {
    var ids = [];
    for (var i = 0; i < app.project.sequences.numSequences; i++) {
      ids.push(app.project.sequences[i].sequenceID);
    }
    return ids;
  }

  function hasID(ids, id) {
    for (var i = 0; i < ids.length; i++) {
      if (ids[i] === id) return true;
    }
    return false;
  }

  function findNewSequence(beforeIDs) {
    for (var i = 0; i < app.project.sequences.numSequences; i++) {
      var seq = app.project.sequences[i];
      if (seq && !hasID(beforeIDs, seq.sequenceID)) return seq;
    }
    return null;
  }

  function findSequenceByID(sequenceID) {
    for (var i = 0; i < app.project.sequences.numSequences; i++) {
      var seq = app.project.sequences[i];
      if (seq && seq.sequenceID === sequenceID) return seq;
    }
    return null;
  }

  /*
   * render one timeline audio track (exactly as it plays: channel
   * routing, gain, edits) to a mono WAV by muting every other track.
   * Mute states are restored afterwards.
   */
  function exportTrackAudio(trackIndex, outPath, presetPath) {
    var seq = app.project.activeSequence;
    if (!seq) return JSON.stringify({ ok: false, error: "No active sequence." });
    var n = seq.audioTracks.numTracks;
    if (trackIndex < 0 || trackIndex >= n) return JSON.stringify({ ok: false, error: "No audio track A" + (trackIndex + 1) });
    var saved = [], i, r;
    // find the WAV preset inside whatever Premiere is running (any version)
    if (!presetPath || !(new File(presetPath)).exists) {
      var base = app.path.replace(/\/+$/, "");
      var cands = [
        base + "/Contents/Settings/EncoderPresets/WAV_Mono_16bit_16kHz.epr",
        base + "/Settings/EncoderPresets/WAV_Mono_16bit_16kHz.epr",
        base + "/Contents/Settings/EncoderPresets/Wave48mono16.epr",
        base + "/Settings/EncoderPresets/Wave48mono16.epr"
      ];
      presetPath = null;
      for (var c = 0; c < cands.length; c++) if ((new File(cands[c])).exists) { presetPath = cands[c]; break; }
      if (!presetPath) return JSON.stringify({ ok: false, error: "WAV export preset not found in " + base });
    }
    for (i = 0; i < n; i++) saved.push(seq.audioTracks[i].isMuted());
    try {
      for (i = 0; i < n; i++) seq.audioTracks[i].setMute(i === trackIndex ? 0 : 1);
      var f = new File(outPath);
      if (f.exists) f.remove();
      r = seq.exportAsMediaDirect(outPath, presetPath, 0);
    } catch (e) {
      r = "ERR " + e.toString();
    } finally {
      for (i = 0; i < n; i++) seq.audioTracks[i].setMute(saved[i] ? 1 : 0);
    }
    var out = new File(outPath);
    if (!out.exists || out.length < 1000) return JSON.stringify({ ok: false, error: "Export of A" + (trackIndex + 1) + " failed: " + r });
    return JSON.stringify({ ok: true, path: outPath, size: out.length });
  }

  return {
    exportTrackAudio: exportTrackAudio,
    ping: ping,
    getSequenceSummary: getSequenceSummary,
    getSequenceInfo: getSequenceInfo,
    getSequenceIDs: getSequenceIDs,
    duplicateActiveSequence: duplicateActiveSequence,
    resolveDuplicatedSequence: resolveDuplicatedSequence,
    activateSequence: activateSequence,
    getActiveSequenceID: getActiveSequenceID,
    applyEditDecisions: applyEditDecisions
  };
})();
