'use strict';

/*
 * Calendar days for the MCP tools (#1898). A session stores an instant; a day is
 * what a clock on somebody's wall makes of it, and the server does not know whose.
 * So every tool that says or filters by a day takes the user's time zone, and
 * counts in UTC without one.
 *
 * It matters for days entered by hand too: the app stores them as 20:00 on the
 * user's clock, which in America is already the next day in UTC.
 */

const { z } = require('zod');
const { isDateOnlySession } = require('../../public/js/played-on');
const { ToolError } = require('./open-round');

const timeZone = z.string().max(64).optional().describe('The user\'s time zone, e.g. Europe/Berlin: days are counted in it. UTC if left out');

const isRealDay = (day) => {
  const at = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day;
};
const checkDay = (day) => { if (day && !isRealDay(day)) throw new ToolError(`${day} is not a date.`); };

// instant -> 'YYYY-MM-DD' in `zone`; undefined for a session that has none.
function dayIn(zone = 'UTC') {
  let format;
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    throw new ToolError(`"${zone}" is not a time zone. Use a name such as Europe/Berlin, or leave it out.`);
  }
  return (instant) => {
    const at = Date.parse(instant);
    if (!Number.isFinite(at)) return undefined;
    const part = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
    return `${part.year}-${part.month}-${part.day}`;
  };
}

// When a session took place: the day alone if nobody recorded a time, so that the
// stand-in hour is never read as one.
const sessionDate = (s, dayOf) => (isDateOnlySession(s) ? dayOf(s.createdAt) : s.createdAt);

module.exports = { timeZone, isRealDay, checkDay, dayIn, sessionDate };
