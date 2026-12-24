import { describe, expect, it } from 'vitest';
import { nextCronTime, parseCron } from '../../src/jobs/cron';

const next = (expr: string, after: string, tz = 'UTC') =>
	nextCronTime(parseCron(expr), new Date(after), tz)?.toISOString();

/** Every tick from `from` (exclusive) up to `to`, as ISO strings. */
function ticks(expr: string, from: string, to: string, tz: string): string[] {
	const spec = parseCron(expr);
	const out: string[] = [];
	let at = new Date(from).getTime();
	const end = new Date(to).getTime();
	for (;;) {
		const n = nextCronTime(spec, at, tz);
		if (!n || n.getTime() > end) return out;
		out.push(n.toISOString());
		at = n.getTime();
	}
}

describe('parseCron', () => {
	it('reads lists, ranges, steps and names', () => {
		const spec = parseCron('*/15 9-17 1,15 jan-mar mon-fri');
		expect([...spec.minutes]).toEqual([0, 15, 30, 45]);
		expect([...spec.hours]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
		expect([...spec.daysOfMonth]).toEqual([1, 15]);
		expect([...spec.months]).toEqual([1, 2, 3]);
		expect([...spec.daysOfWeek]).toEqual([1, 2, 3, 4, 5]);
	});

	it('treats 7 as Sunday and knows the @aliases', () => {
		expect([...parseCron('0 0 * * 7').daysOfWeek]).toEqual([0]);
		expect(parseCron('@daily').minutes.has(0)).toBe(true);
	});

	it.each([
		['* * * *', /5 fields/],
		['60 * * * *', /outside 0-59/],
		['* 24 * * *', /outside 0-23/],
		['* * 0 * *', /outside 1-31/],
		['*/0 * * * *', /step/],
		['5-1 * * * *', /outside/],
		['a * * * *', /not a number/],
		['1,,2 * * * *', /empty/],
	])('refuses %s', (expr, why) => {
		expect(() => parseCron(expr)).toThrow(why);
	});
});

describe('nextCronTime', () => {
	it('finds the next minute, hour and day in UTC', () => {
		expect(next('* * * * *', '2026-05-01T10:00:30Z')).toBe('2026-05-01T10:01:00.000Z');
		expect(next('0 3 * * *', '2026-05-01T03:00:00Z')).toBe('2026-05-02T03:00:00.000Z');
		expect(next('0 3 * * *', '2026-05-01T02:59:59Z')).toBe('2026-05-01T03:00:00.000Z');
		expect(next('0 0 1 * *', '2026-12-31T23:59:00Z')).toBe('2027-01-01T00:00:00.000Z');
	});

	it('matches day of month OR day of week when both are restricted', () => {
		// 2026-05-01 is a Friday; the 13th or a Monday, whichever comes first.
		expect(next('0 0 13 * mon', '2026-05-01T12:00:00Z')).toBe('2026-05-04T00:00:00.000Z');
		expect(next('0 0 13 * *', '2026-05-01T12:00:00Z')).toBe('2026-05-13T00:00:00.000Z');
	});

	it('is quick on sparse expressions', () => {
		const started = performance.now();
		expect(next('0 0 29 2 *', '2026-03-01T00:00:00Z', 'Europe/Tirane')).toBe('2028-02-28T23:00:00.000Z');
		expect(next('0 0 30 2 *', '2026-03-01T00:00:00Z', 'Europe/Tirane')).toBeUndefined();
		expect(performance.now() - started).toBeLessThan(500);
	});

	it('finds Feb 29 and gives up on dates that never exist', () => {
		expect(next('0 0 29 2 *', '2026-03-01T00:00:00Z')).toBe('2028-02-29T00:00:00.000Z');
		expect(next('0 0 30 2 *', '2026-03-01T00:00:00Z')).toBeUndefined();
	});

	it('uses wall-clock time in a zone without DST', () => {
		expect(next('0 9 * * *', '2026-05-01T00:00:00Z', 'Asia/Kolkata')).toBe('2026-05-01T03:30:00.000Z');
	});

	describe('daylight saving', () => {
		it('runs a skipped time once, right after the jump (Europe/Tirane, 29 Mar 2026)', () => {
			// 02:00 local jumps to 03:00 (01:00 UTC).
			expect(ticks('30 2 * * *', '2026-03-28T00:00:00Z', '2026-03-31T00:00:00Z', 'Europe/Tirane')).toEqual([
				'2026-03-28T01:30:00.000Z',
				'2026-03-29T01:00:00.000Z',
				'2026-03-30T00:30:00.000Z',
			]);
		});

		it('skips the missing hour for wildcard hours (Vixie cron)', () => {
			expect(ticks('*/15 * * * *', '2026-03-29T00:30:00Z', '2026-03-29T01:20:00Z', 'Europe/Tirane')).toEqual([
				'2026-03-29T00:45:00.000Z', // 01:45 CET
				'2026-03-29T01:00:00.000Z', // 02:00-02:45 don't exist; 03:00 CEST does
				'2026-03-29T01:15:00.000Z', // 03:15 CEST
			]);
		});

		it('runs a repeated time once, at its first occurrence (Europe/Tirane, 25 Oct 2026)', () => {
			// 03:00 CEST goes back to 02:00 CET; 02:30 happens at 00:30 UTC and again at 01:30 UTC.
			expect(ticks('30 2 * * *', '2026-10-24T00:00:00Z', '2026-10-27T00:00:00Z', 'Europe/Tirane')).toEqual([
				'2026-10-24T00:30:00.000Z',
				'2026-10-25T00:30:00.000Z',
				'2026-10-26T01:30:00.000Z',
			]);
		});

		it('runs both passes of a repeated hour for wildcard hours (Vixie cron)', () => {
			expect(ticks('*/30 * * * *', '2026-10-24T23:50:00Z', '2026-10-25T02:10:00Z', 'Europe/Tirane')).toEqual([
				'2026-10-25T00:00:00.000Z', // 02:00 CEST
				'2026-10-25T00:30:00.000Z', // 02:30 CEST
				'2026-10-25T01:00:00.000Z', // 02:00 CET (second pass)
				'2026-10-25T01:30:00.000Z', // 02:30 CET
				'2026-10-25T02:00:00.000Z', // 03:00 CET
			]);
		});

		it('does not run again when the next tick is asked for inside the repeated hour', () => {
			// Asked at 01:10 UTC (02:10 CET, the second pass): 02:30 has already happened once.
			expect(next('30 2 * * *', '2026-10-25T01:10:00Z', 'Europe/Tirane')).toBe('2026-10-26T01:30:00.000Z');
		});

		it('handles New York (8 Mar and 1 Nov 2026)', () => {
			expect(next('30 2 * * *', '2026-03-08T05:00:00Z', 'America/New_York')).toBe('2026-03-08T07:00:00.000Z');
			expect(ticks('30 1 * * *', '2026-10-31T12:00:00Z', '2026-11-02T12:00:00Z', 'America/New_York')).toEqual([
				'2026-11-01T05:30:00.000Z', // 01:30 EDT, first occurrence
				'2026-11-02T06:30:00.000Z', // 01:30 EST
			]);
		});

		it('handles a 30-minute shift (Australia/Lord_Howe, 4 Oct 2026: 02:00 -> 02:30)', () => {
			// 02:15 does not exist; it runs at 02:30 local (15:30 UTC the day before).
			expect(next('15 2 * * *', '2026-10-03T12:00:00Z', 'Australia/Lord_Howe')).toBe('2026-10-03T15:30:00.000Z');
		});
	});
});
