import { describe, it, before, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  app,
  isCelebrationLive,
  EVENT_MONTH,
  EVENT_DAY,
  EVENT_HOUR,
  EVENT_MINUTE,
} from '../server.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const YEAR = 2027;

// Every fixture is relative to the event constants, so moving the event date
// doesn't silently break (or silently weaken) these tests.
const at = (year, { monthOffset = 0, dayOffset = 0, h = EVENT_HOUR, m = EVENT_MINUTE, s = 0 } = {}) =>
  new Date(Date.UTC(year, EVENT_MONTH + monthOffset, EVENT_DAY + dayOffset, h, m, s));

const eventTime = (year) => at(year);
const justBefore = at(YEAR, { s: -1 });
const opening = at(YEAR);
const lastSecond = at(YEAR, { h: 23, m: 59, s: 59 });
const nextMidnight = at(YEAR, { dayOffset: 1, h: 0, m: 0, s: 0 });
const dayBefore = at(YEAR, { dayOffset: -1 });
const monthLater = at(YEAR, { monthOffset: 1 });
const midYear = new Date(Date.UTC(YEAR, EVENT_MONTH + 5, 1, 12, 0, 0));
const weekBefore = at(YEAR, { dayOffset: -12, h: 0, m: 0 });

describe('isCelebrationLive', () => {
  it('is closed one second before the event time', () => {
    assert.equal(isCelebrationLive(justBefore), false);
  });
  it('opens exactly at the event time', () => {
    assert.equal(isCelebrationLive(opening), true);
  });
  it('stays open until the last second of the UTC day', () => {
    assert.equal(isCelebrationLive(lastSecond), true);
  });
  it('closes at UTC midnight the next day', () => {
    assert.equal(isCelebrationLive(nextMidnight), false);
  });
  it('is closed at the event time on the day before', () => {
    assert.equal(isCelebrationLive(dayBefore), false);
  });
  it('is closed at the event time on the same day a month later', () => {
    assert.equal(isCelebrationLive(monthLater), false);
  });
});

// A regression to local getters (getMonth/getDate) shifts the window by the
// server's UTC offset. Each direction of drift needs a zone with the matching
// offset sign, so both are checked. TZ must be set before Node starts, hence
// the child process.
describe('isCelebrationLive is independent of the server timezone', () => {
  const runInZone = (zone, isoList) => {
    const script = `
      import { isCelebrationLive } from './server.js';
      const isos = ${JSON.stringify(isoList)};
      console.log(JSON.stringify({
        offset: new Date(${JSON.stringify(isoList[0])}).getTimezoneOffset(),
        results: isos.map((iso) => isCelebrationLive(new Date(iso))),
      }));
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: repoRoot,
      env: { ...process.env, TZ: zone },
      encoding: 'utf8',
    });
    return JSON.parse(out.trim().split('\n').pop());
  };

  it('UTC-11 (Pacific/Pago_Pago): closed at UTC midnight after the event day', () => {
    // Local time there is still the event day, 13:00.
    const { offset, results } = runInZone('Pacific/Pago_Pago', [nextMidnight.toISOString()]);
    assert.equal(offset, 660, 'tzdata for Pacific/Pago_Pago is missing');
    assert.deepEqual(results, [false]);
  });

  it('UTC+14 (Pacific/Kiritimati): open during the UTC event window', () => {
    // Local time there is already the day after the event.
    const { offset, results } = runInZone('Pacific/Kiritimati', [opening.toISOString(), lastSecond.toISOString()]);
    assert.equal(offset, -840, 'tzdata for Pacific/Kiritimati is missing');
    assert.deepEqual(results, [true, true]);
  });
});

describe('celebration HTTP routes', () => {
  let srv;
  let base;

  before(async () => {
    srv = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => srv.once('listening', resolve));
    base = `http://127.0.0.1:${srv.address().port}`;
  });

  after(() => new Promise((resolve) => srv.close(resolve)));

  afterEach(() => {
    mock.timers.reset();
  });

  // Only Date is mocked, so sockets and timers used by fetch keep working.
  const freeze = (date) => mock.timers.enable({ apis: ['Date'], now: date.getTime() });
  const get = (p) => fetch(base + p);
  const getJson = async (p) => {
    const res = await get(p);
    assert.equal(res.status, 200);
    return res.json();
  };

  const assets = [
    { route: '/celebration.html', file: 'celebration.html', type: /html/ },
    { route: '/celebration.css', file: 'celebration.css', type: /css/ },
    { route: '/celebration.js', file: 'celebration.js', type: /javascript/ },
  ];

  for (const [label, date] of [['one second before the event', justBefore], ['mid-year', midYear], ['the next day', nextMidnight]]) {
    for (const { route } of assets) {
      it(`${route} is an empty 404 ${label} (not the room page)`, async () => {
        freeze(date);
        const res = await get(route);
        const body = await res.text();
        assert.equal(res.status, 404);
        assert.equal(body, '');
        // Guards against falling through to /:room, which would render public/room.html.
        assert.ok(!body.includes('Add Presence'));
        assert.ok(!body.includes('data-room'));
      });
    }
  }

  for (const [label, date] of [['at the event time', opening], ['at the last second of the day', lastSecond]]) {
    for (const { route, file, type } of assets) {
      it(`${route} serves secret/${file} ${label}`, async () => {
        freeze(date);
        const res = await get(route);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type') || '', type);
        const expected = fs.readFileSync(path.join(repoRoot, 'secret', file), 'utf8');
        assert.equal(await res.text(), expected);
      });
    }
  }

  it('/celebration-date counts down to this year\'s event before it', async () => {
    freeze(weekBefore);
    const body = await getJson('/celebration-date');
    assert.equal(body.redirectNow, undefined);
    assert.equal(body.targetTimestamp, eventTime(YEAR).getTime());
    assert.equal(body.startTimestamp, eventTime(YEAR - 1).getTime());
    assert.equal(body.targetDate, eventTime(YEAR).toISOString());
  });

  it('/celebration-date counts down to this year\'s event one second before it', async () => {
    freeze(justBefore);
    const body = await getJson('/celebration-date');
    assert.equal(body.targetTimestamp, eventTime(YEAR).getTime());
    assert.equal(body.startTimestamp, eventTime(YEAR - 1).getTime());
  });

  for (const [label, date] of [['the day after', nextMidnight], ['mid-year', midYear]]) {
    it(`/celebration-date rolls over to next year's event ${label}`, async () => {
      freeze(date);
      const body = await getJson('/celebration-date');
      assert.equal(body.redirectNow, undefined);
      assert.equal(body.targetTimestamp, eventTime(YEAR + 1).getTime());
      assert.equal(body.startTimestamp, eventTime(YEAR).getTime());
      assert.equal(body.targetDate, eventTime(YEAR + 1).toISOString());
    });
  }

  for (const [label, date] of [['at the event time', opening], ['at the last second of the day', lastSecond]]) {
    it(`/celebration-date redirects ${label}`, async () => {
      freeze(date);
      const body = await getJson('/celebration-date');
      assert.equal(body.redirectNow, true);
      assert.equal(body.redirectTo, '/celebration.html');
      assert.equal(body.targetTimestamp, undefined);
    });
  }

  for (const [label, date, expected] of [
    ['at the event time', opening, true],
    ['one second before the event', justBefore, false],
    ['at UTC midnight the next day', nextMidnight, false],
  ]) {
    it(`/celebration reports iscelebrationToday=${expected} ${label}`, async () => {
      freeze(date);
      const body = await getJson('/celebration');
      assert.equal(body.iscelebrationToday, expected);
    });
  }
});
