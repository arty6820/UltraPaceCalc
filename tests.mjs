import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const match = html.match(/<script\s+id=["']upc-core["'][^>]*>([\s\S]*?)<\/script>/i);
if (!match) {
  console.error('FAIL: Could not find <script id="upc-core"> in index.html');
  process.exit(1);
}

const sandbox = { module: { exports: {} }, exports: {} };
vm.runInNewContext(match[1], sandbox, { filename: 'upc-core.js' });
const UPC = sandbox.module.exports;

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error('FAIL:', name);
    console.error('  ', err && err.stack ? err.stack : err);
  }
}

function approx(actual, expected, tol = 1e-6, msg = '') {
  assert.ok(
    typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${msg ? msg + ': ' : ''}expected ${expected} +- ${tol}, got ${actual}`
  );
}

function makeFlatPlan(overrides = {}) {
  return {
    name: 'Test Plan',
    distance: 20,
    cutoffSec: 10 * 3600,
    startMinutes: 360,
    basePaceSec: 600,
    fadePct: 0,
    gainCostMinPer1000: 20,
    lossCostMinPer1000: 0,
    walk: { runMin: 0, walkMin: 0, walkPaceSec: 1200 },
    sunriseMinutes: 360,
    sunsetMinutes: 1200,
    scenarioPcts: { a: 0, b: 8, c: 16 },
    stations: [],
    finishSegment: { gain: 0, loss: 0, overridePaceSec: null },
    notes: '',
    ...overrides
  };
}

// 1. Formatting & Clock Rollover
test('formatPace handles rounding carry 60, floor, and invalid inputs', () => {
  assert.equal(UPC.formatPace(659.7), '11:00');
  assert.equal(UPC.formatPace(600), '10:00');
  assert.equal(UPC.formatPace(1009.8, { floor: true }), '16:49');
  assert.equal(UPC.formatPace(1009.8), '16:50');
  assert.equal(UPC.formatPace(600, { floor: true }), '10:00');
  assert.equal(UPC.formatPace(0), '\u2014');
  assert.equal(UPC.formatPace(-10), '\u2014');
  assert.equal(UPC.formatPace(NaN), '\u2014');
  assert.equal(UPC.formatPace(Infinity), '\u2014');
});

test('formatDuration handles >24h, negative, and invalid inputs', () => {
  assert.equal(UPC.formatDuration(0), '0:00:00');
  assert.equal(UPC.formatDuration(90480), '25:08:00');
  assert.equal(UPC.formatDuration(23450.4), '6:30:50');
  assert.equal(UPC.formatDuration(-150), '-0:02:30');
  assert.equal(UPC.formatDuration(-0.1), '0:00:00');
  assert.equal(UPC.formatDuration(NaN), '\u2014');
});

test('formatClock handles 24h clock and midnight rollover (+1d, +2d)', () => {
  assert.equal(UPC.formatClock(360, 0), '06:00');
  assert.equal(UPC.formatClock(360, 90480), '07:08 +1d');
  assert.equal(UPC.formatClock(1380, 7200), '01:00 +1d');
  assert.equal(UPC.formatClock(360, 48 * 3600), '06:00 +2d');
  assert.equal(UPC.formatClock(360, Infinity), '\u2014');
});

// 2. First-pass Distance Cases
test('default 100mi / 14:30 / 58m rests / 30:00 cutoff / fade 0', () => {
  const s = UPC.defaultState();
  s.distance.fadePct = 0;
  const res = UPC.computeDistance(s.distance, 0);
  assert.equal(res.ok, true);
  approx(res.finishElapsedSec, 90480, 1e-6);
  assert.equal(UPC.formatDuration(res.finishElapsedSec), '25:08:00');
  approx(res.bufferSec, 17520, 1e-6);
  assert.equal(UPC.formatDuration(res.bufferSec), '4:52:00');
  const req = UPC.requiredBasePace(s.distance);
  approx(req, 1045.2, 1e-3);
  assert.equal(UPC.formatPace(req, { floor: true }), '17:25');
});

test('50K-ish 31.07 at 12:00 with six 3-min stops => 6:30:50.4', () => {
  const stations = UPC.autoStations(31.07, 4.5, 3);
  assert.equal(stations.length, 6);
  const plan = makeFlatPlan({
    distance: 31.07,
    cutoffSec: 10 * 3600,
    basePaceSec: 720,
    stations
  });
  const res = UPC.computeDistance(plan, 0);
  assert.equal(res.ok, true);
  approx(res.finishElapsedSec, 23450.4, 1e-6);
  assert.equal(UPC.formatDuration(res.finishElapsedSec), '6:30:50');
});

test('exact cutoff yields buffer 0 and 100%, and pctOfCutoff is uncapped (166.666...%)', () => {
  const exactPlan = makeFlatPlan({ distance: 10, basePaceSec: 600, cutoffSec: 6000 });
  const r1 = UPC.computeDistance(exactPlan, 0);
  assert.equal(r1.bufferSec, 0);
  assert.equal(r1.pctOfCutoff, 100);

  // Original case: 100 units at 1200 s/unit = 120000s vs a 20h cutoff.
  const overPlan = makeFlatPlan({ distance: 100, basePaceSec: 1200, cutoffSec: 20 * 3600 });
  const r2 = UPC.computeDistance(overPlan, 0);
  approx(r2.pctOfCutoff, 500 / 3, 1e-9); // 166.666..., never capped at 100
  assert.ok(r2.bufferSec < 0);
});

test('requiredPace floored display safe (100mi, 29:00, 57m rest => 1009.8s -> 16:49)', () => {
  const plan = makeFlatPlan({
    distance: 100,
    cutoffSec: 29 * 3600,
    stations: [
      { id: 's1', name: 'Mid', at: 50, restMin: 57, cutoffSec: null, gain: 0, loss: 0, overridePaceSec: null, note: '' }
    ]
  });
  const req = UPC.requiredBasePace(plan);
  approx(req, 1009.8, 1e-3);
  assert.equal(UPC.formatPace(req, { floor: true }), '16:49');
});

// 3. autoStations
test('autoStations keeps 0 rest and returns [] on invalid interval', () => {
  const sts = UPC.autoStations(50, 10, 0);
  assert.equal(sts.length, 4);
  // Array.from: vm-realm arrays fail strict deepEqual on prototype alone.
  assert.deepEqual(Array.from(sts, (x) => x.at), [10, 20, 30, 40]);
  for (const st of sts) assert.equal(st.restMin, 0);

  assert.equal(UPC.autoStations(50, 0, 5).length, 0);
  assert.equal(UPC.autoStations(50, -5, 5).length, 0);
  assert.equal(UPC.autoStations(0, 5, 5).length, 0);
  assert.equal(UPC.autoStations(10, 10, 5).length, 0);
});

// 4. Distance modeling mechanics
test('intermediate cutoff buffer, fade midpoint exact, vert penalty, override, walk breaks, scenario pct, night', () => {
  // Fade exact midpoint check + intermediate cutoff
  const fadePlan = makeFlatPlan({
    distance: 20,
    cutoffSec: 20000,
    basePaceSec: 600,
    fadePct: 20,
    stations: [
      { id: 's1', name: 'Mid', at: 10, restMin: 0, cutoffSec: 7000, gain: 0, loss: 0, overridePaceSec: null, note: '' }
    ]
  });
  const fadeRes = UPC.computeDistance(fadePlan, 0);
  approx(fadeRes.segments[0].movingSec, 6300, 1e-6);
  approx(fadeRes.segments[1].movingSec, 6900, 1e-6);
  approx(fadeRes.finishElapsedSec, 13200, 1e-6);
  approx(fadeRes.segments[0].bufferSec, 700, 1e-6);

  const flatRes = UPC.computeDistance({ ...fadePlan, fadePct: 0 }, 0);
  assert.ok(fadeRes.finishElapsedSec > flatRes.finishElapsedSec);

  // Vert penalty exact
  const vertPlan = makeFlatPlan({
    distance: 10,
    basePaceSec: 600,
    gainCostMinPer1000: 20,
    lossCostMinPer1000: 5,
    finishSegment: { gain: 2000, loss: 1000, overridePaceSec: null }
  });
  const vertRes = UPC.computeDistance(vertPlan, 0);
  approx(vertRes.finishElapsedSec, 6000 + 40 * 60 + 5 * 60, 1e-6);

  // Override exact replaces fade, vert, and walk
  const ovPlan = makeFlatPlan({
    distance: 10,
    basePaceSec: 600,
    fadePct: 50,
    walk: { runMin: 4, walkMin: 1, walkPaceSec: 1200 },
    finishSegment: { gain: 5000, loss: 2000, overridePaceSec: 800 }
  });
  const ovRes = UPC.computeDistance(ovPlan, 20);
  approx(ovRes.finishElapsedSec, 8000, 1e-6);

  // Walk breaks exact effective pace
  const walkPlan = makeFlatPlan({
    distance: 9,
    basePaceSec: 600,
    walk: { runMin: 4, walkMin: 1, walkPaceSec: 1200 }
  });
  const walkRes = UPC.computeDistance(walkPlan, 0);
  approx(walkRes.segments[0].effectivePaceSec, 300 / 0.45, 1e-6);
  approx(walkRes.finishElapsedSec, 6000, 1e-6);

  // Scenario pct
  const scRes = UPC.computeDistance(makeFlatPlan({ distance: 10, basePaceSec: 600 }), 10);
  approx(scRes.finishElapsedSec, 6600, 1e-6);

  // Night flag
  const nightPlan = makeFlatPlan({
    distance: 10,
    startMinutes: 1140, // 19:00
    basePaceSec: 720,   // 2h -> arrives 21:00
    sunriseMinutes: 360,
    sunsetMinutes: 1200
  });
  const nightRes = UPC.computeDistance(nightPlan, 0);
  assert.equal(nightRes.segments[0].arrivalDark, true);
  assert.equal(nightRes.segments[0].touchesNight, true);

  const noNightRes = UPC.computeDistance({ ...nightPlan, sunriseMinutes: 360, sunsetMinutes: 360 }, 0);
  assert.equal(noNightRes.segments[0].touchesNight, false);
});

test('requiredBasePace respects walk breaks, fade, vert, overrides, and returns null when impossible', () => {
  const complexPlan = makeFlatPlan({
    distance: 30,
    cutoffSec: 25000,
    fadePct: 15,
    gainCostMinPer1000: 20,
    walk: { runMin: 5, walkMin: 1, walkPaceSec: 1200 },
    stations: [
      { id: 's1', name: 'A1', at: 10, restMin: 5, cutoffSec: null, gain: 1000, loss: 0, overridePaceSec: 700, note: '' },
      { id: 's2', name: 'A2', at: 20, restMin: 5, cutoffSec: null, gain: 1500, loss: 500, overridePaceSec: null, note: '' }
    ],
    finishSegment: { gain: 500, loss: 500, overridePaceSec: null }
  });
  const req = UPC.requiredBasePace(complexPlan);
  assert.ok(req !== null && req > 0);
  const check = UPC.computeDistance({ ...complexPlan, basePaceSec: req }, 0);
  approx(check.finishElapsedSec, complexPlan.cutoffSec, 1e-2);

  const impossiblePlan = makeFlatPlan({
    distance: 10,
    cutoffSec: 3600,
    finishSegment: { gain: 5000, loss: 0, overridePaceSec: null } // 100 min vert > 60 min cutoff
  });
  assert.equal(UPC.requiredBasePace(impossiblePlan), null);
});

// 5. Timed / Loop Mode
test('timed default 12h, 3.5 loops, 11:15, 5m/2, fade 0', () => {
  const s = UPC.defaultState();
  const res = UPC.computeTimed(s.timed);
  assert.equal(res.ok, true);
  assert.equal(res.fullLoops, 17);
  approx(res.totalDist, 59.5, 1e-9);
  approx(res.lastLoopArrivalSec, 42562.5, 1e-6);
  approx(res.watchPaceSec, 42562.5 / 59.5, 1e-6);
  assert.equal(UPC.formatPace(res.watchPaceSec), '11:55');
  assert.equal(res.totalRestSec, 2400);
});

test('timed goal 50 as 5-unit loops, 12:00, 5m/2 => 10:20 (rests after 2,4,6,8 only)', () => {
  const plan = {
    name: 'Goal Test',
    durationSec: 12 * 3600,
    loopDist: 5,
    loopsPerStop: 2,
    restMin: 5,
    basePaceSec: 720,
    fadePct: 0,
    goalDist: 50,
    partialCounts: false,
    startMinutes: 360
  };
  const res = UPC.computeTimed(plan);
  assert.equal(res.ok, true);
  assert.ok(res.goal !== null);
  approx(res.goal.timeSec, 37200, 1e-6);
  assert.equal(UPC.formatDuration(res.goal.timeSec), '10:20:00');
  assert.equal(res.goal.restsTaken, 4);
});

test('timed requiredTimedPace stretch target (12h, 3.5 loops, 5m/2, fade 0, goal 66.5 => 609.02s)', () => {
  const plan = UPC.defaultState().timed;
  const req = UPC.requiredTimedPace(plan, 66.5);
  approx(req, (43200 - 2700) / 66.5, 1e-2);
  assert.equal(UPC.formatPace(req), '10:09');

  const impossible = UPC.requiredTimedPace({ ...plan, durationSec: 600, loopsPerStop: 1, restMin: 10 }, 10);
  assert.equal(impossible, null);
});

test('timed partialCounts false vs true and rest consuming remaining time', () => {
  const base = {
    name: 'Partial Test',
    durationSec: 6 * 3600,
    loopDist: 7,
    loopsPerStop: 1,
    restMin: 0,
    basePaceSec: 720,
    fadePct: 0,
    goalDist: null,
    partialCounts: false,
    startMinutes: 360
  };
  const rNo = UPC.computeTimed(base);
  assert.equal(rNo.fullLoops, 4);
  approx(rNo.totalDist, 28, 1e-9);
  approx(rNo.lastLoopArrivalSec, 20160, 1e-6);

  const rYes = UPC.computeTimed({ ...base, partialCounts: true });
  assert.equal(rYes.fullLoops, 4);
  approx(rYes.partialDist, 2.0, 1e-6);
  approx(rYes.totalDist, 30.0, 1e-6);

  // Rest >= remaining time blocks partial; rest < remaining time subtracts rest before partial
  const restBlocks = UPC.computeTimed({
    ...base,
    durationSec: 3600,
    loopDist: 3,
    basePaceSec: 500,
    loopsPerStop: 2,
    restMin: 15,
    partialCounts: true
  });
  assert.equal(restBlocks.fullLoops, 2);
  approx(restBlocks.partialDist, 0, 1e-9);
  assert.equal(restBlocks.totalRestSec, 0);

  const restLeavesPartial = UPC.computeTimed({
    ...base,
    durationSec: 3600,
    loopDist: 3,
    basePaceSec: 500,
    loopsPerStop: 2,
    restMin: 5,
    partialCounts: true
  });
  assert.equal(restLeavesPartial.fullLoops, 2);
  approx(restLeavesPartial.partialDist, 0.6, 1e-6);
  assert.equal(restLeavesPartial.totalRestSec, 300);
});

// 6. Unit conversions & round-trip
test('convertUnits mi <-> km known values, round-trip accuracy (<1e-6 rel), and elapsed invariance', () => {
  const s = UPC.defaultState();
  s.distance.stations[0].gain = 1000;
  s.distance.stations[0].loss = 500;
  s.distance.stations[1].overridePaceSec = 900;
  s.distance.finishSegment = { gain: 1200, loss: 800, overridePaceSec: 950 };
  s.distance.walk = { runMin: 5, walkMin: 1, walkPaceSec: 1200 };
  s.timed.goalDist = 50;

  const km = UPC.convertUnits(s, 'km');
  assert.equal(km.unit, 'km');
  approx(km.distance.distance, 100 * 1.609344, 1e-6);
  approx(km.distance.basePaceSec, 870 / 1.609344, 1e-6);
  approx(km.distance.stations[0].gain, 1000 * 0.3048, 1e-6);
  approx(km.distance.gainCostMinPer1000, 20 / 0.3048, 1e-6);

  // Elapsed finish time invariant under unit conversion
  const resMi = UPC.computeDistance(s.distance, 0);
  const resKm = UPC.computeDistance(km.distance, 0);
  approx(resMi.finishElapsedSec, resKm.finishElapsedSec, 1e-4);

  // Round trip mi -> km -> mi
  const back = UPC.convertUnits(km, 'mi');
  assert.equal(back.unit, 'mi');
  const rel = (a, b) => Math.abs(a - b) / Math.max(1e-9, Math.abs(b));
  assert.ok(rel(back.distance.distance, s.distance.distance) < 1e-6);
  assert.ok(rel(back.distance.basePaceSec, s.distance.basePaceSec) < 1e-6);
  assert.ok(rel(back.distance.gainCostMinPer1000, s.distance.gainCostMinPer1000) < 1e-6);
  assert.ok(rel(back.distance.walk.walkPaceSec, s.distance.walk.walkPaceSec) < 1e-6);
  assert.ok(rel(back.distance.stations[0].at, s.distance.stations[0].at) < 1e-6);
  assert.ok(rel(back.distance.stations[0].gain, s.distance.stations[0].gain) < 1e-6);
  assert.ok(rel(back.distance.stations[1].overridePaceSec, s.distance.stations[1].overridePaceSec) < 1e-6);
  assert.ok(rel(back.distance.finishSegment.overridePaceSec, s.distance.finishSegment.overridePaceSec) < 1e-6);
  assert.ok(rel(back.timed.loopDist, s.timed.loopDist) < 1e-6);
  assert.ok(rel(back.timed.basePaceSec, s.timed.basePaceSec) < 1e-6);
  assert.ok(rel(back.timed.goalDist, s.timed.goalDist) < 1e-6);
});

// 7. JSON round-trip & CSV
test('serializePlan / parsePlan round-trip and invalid JSON rejection, plus planToCSV', () => {
  const s = UPC.defaultState();
  s.distance.stations[0].name = 'Canyon Creek';
  const json = UPC.serializePlan(s);
  const parsed = UPC.parsePlan(json);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.state.distance.stations[0].name, 'Canyon Creek');
  assert.equal(parsed.state.distance.distance, 100);

  assert.equal(UPC.parsePlan('{bad json').ok, false);
  assert.equal(UPC.parsePlan(JSON.stringify({ version: 1 })).ok, false);

  const csvDist = UPC.planToCSV(s, 0);
  assert.ok(csvDist.includes('Canyon Creek'));
  assert.ok(csvDist.includes('Finish'));

  const timedState = { ...s, mode: 'timed' };
  const csvTimed = UPC.planToCSV(timedState);
  assert.ok(csvTimed.includes('17'));
});

// 8. Validation guards
test('validation guards catch invalid inputs without hanging or Infinity/NaN', () => {
  assert.ok(UPC.validateDistance(makeFlatPlan({ distance: 0 })).length > 0);
  assert.ok(UPC.validateDistance(makeFlatPlan({ basePaceSec: 0 })).length > 0);
  assert.equal(UPC.validateDistance(makeFlatPlan({ distance: 2000 })).length, 0);
  assert.ok(UPC.validateDistance(makeFlatPlan({ distance: 2001 })).length > 0);
  assert.ok(UPC.validateDistance(makeFlatPlan({ cutoffSec: 1e9 })).length > 0);
  assert.ok(UPC.validateDistance(makeFlatPlan({
    distance: 20,
    stations: [{ id: 'a', name: 'Bad', at: 20, restMin: 0, cutoffSec: null, gain: 0, loss: 0, overridePaceSec: null, note: '' }]
  })).length > 0);
  assert.ok(UPC.validateDistance(makeFlatPlan({
    distance: 20,
    stations: [
      { id: 'a', name: 'A', at: 10, restMin: 0, cutoffSec: null, gain: 0, loss: 0, overridePaceSec: null, note: '' },
      { id: 'b', name: 'B', at: 10 + 1e-10, restMin: 0, cutoffSec: null, gain: 0, loss: 0, overridePaceSec: null, note: '' }
    ]
  })).length > 0);

  const badDistRes = UPC.computeDistance(makeFlatPlan({ distance: 0 }), 0);
  assert.equal(badDistRes.ok, false);
  assert.ok(badDistRes.errors.length > 0);

  const hugeTimed = {
    name: 'Huge',
    durationSec: 24 * 3600,
    loopDist: 0.01,
    loopsPerStop: 1,
    restMin: 0,
    basePaceSec: 100,
    fadePct: 0,
    goalDist: null,
    partialCounts: false,
    startMinutes: 360
  };
  const badTimedRes = UPC.computeTimed(hugeTimed);
  assert.equal(badTimedRes.ok, false);
  assert.ok(badTimedRes.errors.length > 0);
});

// 9. Regression tests (fix round)
test('scenario pcts are validated (-50..200, finite) and parsePlan rejects out-of-range', () => {
  assert.equal(UPC.validateDistance(makeFlatPlan({ scenarioPcts: { a: -50, b: 0, c: 200 } })).length, 0);
  assert.ok(UPC.validateDistance(makeFlatPlan({ scenarioPcts: { a: -51, b: 8, c: 16 } })).length > 0);
  assert.ok(UPC.validateDistance(makeFlatPlan({ scenarioPcts: { a: 0, b: 201, c: 16 } })).length > 0);
  assert.ok(UPC.validateDistance(makeFlatPlan({ scenarioPcts: { a: 0, b: 8, c: NaN } })).length > 0);
  assert.ok(UPC.validateDistance(makeFlatPlan({ scenarioPcts: null })).length > 0);
  assert.equal(UPC.computeDistance(makeFlatPlan({ scenarioPcts: { a: 0, b: 8, c: 999 } }), 999).ok, false);

  const s = UPC.defaultState();
  s.distance.scenarioPcts.c = 201;
  const parsed = UPC.parsePlan(UPC.serializePlan(s)); // must error, never throw
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.length > 0);
});

test('requiredBasePaceResult: all-override, exact override, walk asymptote, normal ok', () => {
  const allOverride = (cutoffSec) => makeFlatPlan({
    distance: 10,
    cutoffSec,
    finishSegment: { gain: 0, loss: 0, overridePaceSec: 600 } // fixed 6000s finish
  });
  // Under cutoff and exactly on cutoff are both not pace-limited, not a fake pace.
  assert.equal(UPC.requiredBasePaceResult(allOverride(10000)).status, 'not-pace-limited');
  assert.equal(UPC.requiredBasePaceResult(allOverride(10000)).pace, null);
  assert.equal(UPC.requiredBasePaceResult(allOverride(6000)).status, 'not-pace-limited');
  assert.equal(UPC.requiredBasePaceResult(allOverride(5000)).status, 'impossible');
  assert.equal(UPC.requiredBasePace(allOverride(10000)), null);
  assert.equal(UPC.requiredBasePace(allOverride(5000)), null);

  // Walk asymptote: 1m run / 9m walk @1200 caps effective pace at 1200*10/9,
  // so 10 units can never take longer than ~13333s, well under a 20000s cutoff.
  const asymptote = makeFlatPlan({
    distance: 10,
    cutoffSec: 20000,
    walk: { runMin: 1, walkMin: 9, walkPaceSec: 1200 }
  });
  assert.equal(UPC.requiredBasePaceResult(asymptote).status, 'not-pace-limited');
  assert.equal(UPC.requiredBasePace(asymptote), null);

  const normal = UPC.requiredBasePaceResult(makeFlatPlan({ distance: 10, cutoffSec: 10000 }));
  assert.equal(normal.status, 'ok');
  approx(normal.pace, 1000, 1e-3);
});

test('requiredTimedPace 14-day case is not rejected by a probe pace', () => {
  const plan = {
    name: 'Long Timed', durationSec: 14 * 86400, loopDist: 1, loopsPerStop: 1,
    restMin: 0, basePaceSec: 900, fadePct: 0, goalDist: 1000,
    partialCounts: false, startMinutes: 360
  };
  approx(UPC.requiredTimedPace(plan, 1000), 1209.6, 1e-3); // 14*86400/1000
});

test('timed loop-count estimate includes rests; goal over 2000 loops errors clearly', () => {
  const rested = {
    name: 'Rested', durationSec: 14 * 86400, loopDist: 1, loopsPerStop: 1,
    restMin: 5, basePaceSec: 600, fadePct: 0, goalDist: null,
    partialCounts: false, startMinutes: 360
  };
  // 600s loop + 300s rest between loops: 900n-300 <= 1209600 -> 1344 loops.
  assert.equal(UPC.validateTimed(rested).length, 0);
  const res = UPC.computeTimed(rested);
  assert.equal(res.ok, true);
  assert.equal(res.fullLoops, 1344);

  const tooFar = { ...rested, restMin: 0, goalDist: 2001 };
  const errs = UPC.validateTimed(tooFar);
  assert.ok(errs.some((e) => e.includes('2000')), 'expected a 2000-loop error, got: ' + errs.join('; '));
  assert.equal(UPC.computeTimed(tooFar).ok, false);
});

test('700 mi plan converts to a still-valid km plan and back', () => {
  const s = UPC.defaultState();
  s.distance.distance = 700;
  assert.equal(UPC.validateDistance(s.distance).length, 0);
  const km = UPC.convertUnits(s, 'km');
  approx(km.distance.distance, 700 * 1.609344, 1e-6);
  assert.equal(UPC.validateDistance(km.distance).length, 0);
  assert.equal(UPC.computeDistance(km.distance, 0).ok, true);
  assert.equal(UPC.validateDistance(UPC.convertUnits(km, 'mi').distance).length, 0);
});

test('CSV neutralizes spreadsheet formula injection in text cells', () => {
  const s = UPC.defaultState();
  s.distance.stations[0].name = '=SUM(A1:A2)';
  s.distance.stations[0].note = '@cmd';
  s.distance.stations[1].name = '+plus';
  s.distance.stations[1].note = '-minus';
  const csv = UPC.planToCSV(s, 0);
  for (const cell of ["'=SUM(A1:A2)", "'@cmd", "'+plus", "'-minus"]) {
    assert.ok(csv.includes(cell), 'missing neutralized cell ' + cell);
  }
  assert.ok(!/(^|,)=SUM/m.test(csv), 'raw formula cell leaked into CSV');
});

test('autoStations tiny interval returns [] instead of truncating or duplicating', () => {
  assert.equal(UPC.autoStations(100, 0.5, 0).length, 0); // would be 199 stations
  assert.equal(UPC.autoStations(10, 1e-7, 0).length, 0);
  const fine = UPC.autoStations(1, 0.1, 0);
  assert.equal(fine.length, 9);
  const ats = Array.from(fine, (x) => x.at);
  assert.ok(ats.every((at) => at > 0 && at < 1));
  assert.equal(new Set(ats).size, ats.length);
});

test('parsePlan accepts an invalid INACTIVE mode; partialCounts "false" string is not true', () => {
  const distActive = UPC.defaultState();
  distActive.timed.durationSec = 0;
  distActive.timed.loopDist = 0;
  assert.equal(UPC.parsePlan(UPC.serializePlan(distActive)).ok, true);

  const timedActive = UPC.defaultState();
  timedActive.mode = 'timed';
  timedActive.distance.distance = 0;
  assert.equal(UPC.parsePlan(UPC.serializePlan(timedActive)).ok, true);

  const raw = JSON.parse(UPC.serializePlan(UPC.defaultState()));
  raw.timed.partialCounts = 'false';
  const parsed = UPC.parsePlan(JSON.stringify(raw));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.state.timed.partialCounts, false);
  raw.timed.partialCounts = 'true';
  assert.equal(UPC.parsePlan(JSON.stringify(raw)).state.timed.partialCounts, false);
  raw.timed.partialCounts = true;
  assert.equal(UPC.parsePlan(JSON.stringify(raw)).state.timed.partialCounts, true);
});


test('cheat sheet PDF: long distance plan is complete, paginated, valid xref', () => {
  const s = UPC.defaultState();
  const d = s.distance;
  d.name = 'Café (North) \\ Ridge — Big Test';
  d.distance = 200; d.cutoffSec = 72 * 3600; d.basePaceSec = 900; d.fadePct = 15;
  d.stations = Array.from({ length: 36 }, (_, i) => ({
    id: 'a' + i,
    name: i === 0 ? 'FIRSTAID Café (Creek) \\ Very Long Aid Station Name'
      : i === 35 ? 'LASTAID Zebra Summit' : 'Aid ' + (i + 1),
    at: (i + 1) * 5.4, restMin: 5, cutoffSec: i % 3 === 0 ? (i + 1) * 7000 : null,
    gain: 800, loss: 600, overridePaceSec: null,
    note: i % 3 === 0 ? 'Crew: hot soup, dry socks, headlamp batteries, check feet.' : ''
  }));
  d.notes = 'STARTNOTES ' + 'Keep eating early. '.repeat(30) + 'ENDNOTES';
  const r = UPC.cheatSheetPDF(s, 'b');
  assert.equal(r.ok, true);
  assert.ok(r.pageCount > 1);
  const text = Buffer.from(r.bytes).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  for (const needle of ['FIRSTAID', 'LASTAID', 'Finish', 'ENDNOTES', 'Station',
    'A Arr', 'B Arr', 'C Arr', 'Cutoff', 'B Buffer', 'Note',
    'Page 1 of ' + r.pageCount, 'Page ' + r.pageCount + ' of ' + r.pageCount]) {
    assert.ok(text.includes(needle), 'PDF missing ' + needle);
  }
  // Header repeated on every table page; parens/backslash escaped.
  assert.ok((text.match(/\(Station\)/g) || []).length >= 2);
  assert.ok(text.includes('\\\\'));
  // Every xref offset points at its object.
  const xref = text.slice(text.indexOf('xref\n'));
  const offsets = [...xref.matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]));
  assert.ok(offsets.length > 4);
  offsets.forEach((off, i) => assert.ok(text.startsWith((i + 1) + ' 0 obj', off)));
});

test('cheat sheet PDF: timed plan includes loops past the 150 print cap', () => {
  const s = UPC.defaultState();
  s.mode = 'timed';
  Object.assign(s.timed, { durationSec: 48 * 3600, loopDist: 1, loopsPerStop: 4,
    restMin: 5, basePaceSec: 660, fadePct: 10, goalDist: 200, partialCounts: true });
  const res = UPC.computeTimed(s.timed);
  assert.ok(res.fullLoops > 150);
  const r = UPC.cheatSheetPDF(s, 'a');
  assert.equal(r.ok, true);
  assert.ok(r.pageCount > 1);
  const text = Buffer.from(r.bytes).toString('latin1');
  assert.ok(text.includes('(#' + res.fullLoops + ')'));
  assert.ok(text.includes('partial'));
  assert.equal((text.match(/\(Arrival Clock\)/g) || []).length, r.pageCount);
});

test('cheat sheet PDF: invalid plan errors plainly, no file', () => {
  const s = UPC.defaultState();
  s.distance.distance = 0;
  const r = UPC.cheatSheetPDF(s, 'a');
  assert.equal(r.ok, false);
  assert.equal(r.bytes, null);
  assert.ok(r.errors.length > 0);
});

console.log(`UltraPaceCalc v2 tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
