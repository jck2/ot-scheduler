import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { extractInCellTime, findGroupMatch, parseXlsx } from '@/parsing/xlsxParser';

describe('parseXlsx — numeric time cells', () => {
  // Build a one-sheet workbook whose time column holds raw numbers (not strings
  // or sub-1 Excel time serials). A value like 13.375 means 1:22:30 PM in decimal
  // hours; it must still produce an integer minute count, never 802.5.
  function bufferFromRows(rows: (string | number)[][]): ArrayBuffer {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Speech-Test');
    // xlsx returns an ArrayBuffer for type:'array'
    return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  }

  it('a non-whole-hour numeric time cell yields integer minutes', () => {
    const buf = bufferFromRows([
      ['Time', 'Monday', 'Tuesday'],
      [13.375, 'Alex', ''],
    ]);
    const scheds = parseXlsx(buf);
    const sess = scheds[0]?.sessions ?? [];
    expect(sess.length).toBeGreaterThan(0);
    for (const s of sess) {
      expect(Number.isInteger(s.startTime)).toBe(true);
      expect(Number.isInteger(s.endTime)).toBe(true);
    }
  });
});

describe('extractInCellTime', () => {
  it('extracts "5th Group 2 8:15-9" → start=495, end=540, cleaned="5th Group 2"', () => {
    const result = extractInCellTime('5th Group 2 8:15-9');
    expect(result).not.toBeNull();
    expect(result!.start).toBe(495);
    expect(result!.end).toBe(540);
    expect(result!.cleanedText).toBe('5th Group 2');
  });

  it('PM inference: "Reading 2:15-3" → start=855, end=900', () => {
    const result = extractInCellTime('Reading 2:15-3');
    expect(result).not.toBeNull();
    expect(result!.start).toBe(855);
    expect(result!.end).toBe(900);
    expect(result!.cleanedText).toBe('Reading');
  });

  it('parenthesized: "Tom (9:00-9:30)" → start=540, end=570', () => {
    const result = extractInCellTime('Tom (9:00-9:30)');
    expect(result).not.toBeNull();
    expect(result!.start).toBe(540);
    expect(result!.end).toBe(570);
    expect(result!.cleanedText).toBe('Tom');
  });

  it('no time: "Tom Smith" → null', () => {
    expect(extractInCellTime('Tom Smith')).toBeNull();
  });

  it('noon crossing: "Group 11:30-12" → start=690, end=720', () => {
    const result = extractInCellTime('Group 11:30-12');
    expect(result).not.toBeNull();
    expect(result!.start).toBe(690);
    expect(result!.end).toBe(720);
  });

  it('handles en-dash: "8:15–9:00"', () => {
    const result = extractInCellTime('8:15–9:00');
    expect(result).not.toBeNull();
    expect(result!.start).toBe(495);
    expect(result!.end).toBe(540);
  });

  it('handles explicit am/pm: "8:15am-9am"', () => {
    const result = extractInCellTime('Session 8:15am-9am');
    expect(result).not.toBeNull();
    expect(result!.start).toBe(495);
    expect(result!.end).toBe(540);
  });

  it('strips all time patterns from cleaned text', () => {
    const result = extractInCellTime('Math 8:15-9 Group');
    expect(result).not.toBeNull();
    // Time ranges are replaced with a newline so multi-name cells split on it —
    // "Math" and "Group" end up on separate lines, not space-joined.
    expect(result!.cleanedText).toBe('Math\nGroup');
  });
});

describe('findGroupMatch — exact-ish group reference resolution', () => {
  // Group definitions as parsed from the sidebar. "#1"/"#2" are distinct groups;
  // "4th math - hl" vs "- pine" differ only by the distinguishing word. Member
  // names below are invented placeholders — the matching is name-agnostic.
  const groups = new Map<string, string[]>([
    ['4th group #1', ['Member A1', 'Member A2']],
    ['4th group #2', ['Member B1', 'Member B2', 'Member B3']],
    ['1st ela', ['Member C1', 'Member C2']],
    ['2nd ela', ['Member D1', 'Member D2', 'Member D3']],
    ['4th math - hl', ['Member A2', 'Member A1']],
    ['4th math - pine', ['Member B3', 'Member B1']],
  ]);

  it('"4th Group 1" resolves to group #1', () => {
    expect(findGroupMatch('4th Group 1', groups)).toEqual(['Member A1', 'Member A2']);
  });
  it('"4th Group #2" resolves to group #2, NOT the prefix-shared group #1', () => {
    expect(findGroupMatch('4th Group #2', groups)).toEqual(['Member B1', 'Member B2', 'Member B3']);
  });
  it('a numbered reference without "#" still matches a "#"-styled definition', () => {
    expect(findGroupMatch('4th Group 2', groups)).toEqual(['Member B1', 'Member B2', 'Member B3']);
  });
  it('"2nd ELA" matches the 2nd-grade group, not "1st ELA"', () => {
    expect(findGroupMatch('2nd ELA', groups)).toEqual(['Member D1', 'Member D2', 'Member D3']);
  });
  it('"Math HL Push in" matches the HL math group by its distinguishing word', () => {
    expect(findGroupMatch('Math HL Push in', groups)).toEqual(['Member A2', 'Member A1']);
  });
  it('"Math Pine Push in" matches the Pine math group, not HL', () => {
    expect(findGroupMatch('Math Pine Push in', groups)).toEqual(['Member B3', 'Member B1']);
  });
  it('an unknown numbered group returns null (left as a literal cell label)', () => {
    expect(findGroupMatch('4th Group 9', groups)).toBeNull();
  });
  it('a plain name that names no group returns null', () => {
    expect(findGroupMatch('Prince ELA', groups)).toBeNull();
  });
});
