import * as XLSX from 'xlsx';
import type { DayOfWeek, ExternalSession, ProviderSchedule } from '@/types';
import { SKIP_CELLS } from '@/utils/constants';
import { parseExcelTime, parseTimeRange } from '@/utils/timeUtils';

// Maps lowercase alpha-only header cell text → canonical DayOfWeek.
// Non-alpha characters are stripped before lookup, so "Fri.", "Fridays" etc. resolve correctly.
const DAY_HEADER_MAP: Record<string, DayOfWeek> = {
  monday: 'Monday', mondays: 'Monday', mon: 'Monday',
  tuesday: 'Tuesday', tuesdays: 'Tuesday', tue: 'Tuesday', tues: 'Tuesday',
  wednesday: 'Wednesday', wednesdays: 'Wednesday', wed: 'Wednesday', weds: 'Wednesday',
  thursday: 'Thursday', thursdays: 'Thursday', thu: 'Thursday', thur: 'Thursday', thurs: 'Thursday',
  friday: 'Friday', fridays: 'Friday', fri: 'Friday',
};

// Matches embedded time ranges like "8:15-9", "2:15-3pm", "(9:00-9:30)", "8:15–9:00"
const IN_CELL_TIME_RE = /\(?\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*[-–—]\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*\)?/gi;

function parseInCellTimeToken(token: string): number | null {
  const cleaned = token.trim().toLowerCase();
  const m = cleaned.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let hours = parseInt(m[1], 10);
  const minutes = m[2] ? parseInt(m[2], 10) : 0;
  const period = m[3];
  if (period === 'pm' && hours < 12) hours += 12;
  if (period === 'am' && hours === 12) hours = 0;
  return hours * 60 + minutes;
}

export function extractInCellTime(
  text: string
): { start: number; end: number; cleanedText: string } | null {
  // Reset the global regex
  IN_CELL_TIME_RE.lastIndex = 0;
  const match = IN_CELL_TIME_RE.exec(text);
  if (!match) return null;

  let start = parseInCellTimeToken(match[1]);
  let end = parseInCellTimeToken(match[2]);
  if (start === null || end === null) return null;

  // AM/PM inference for school hours: if no explicit AM/PM suffix
  // and parsed minutes fall in 60–419 (1:00–6:59 AM range), assume PM
  const hasExplicitPeriod1 = /am|pm/i.test(match[1]);
  const hasExplicitPeriod2 = /am|pm/i.test(match[2]);
  if (!hasExplicitPeriod1 && start >= 60 && start <= 419) {
    start += 720;
  }
  if (!hasExplicitPeriod2 && end >= 60 && end <= 419) {
    end += 720;
  }

  // If end ≤ start after adjustment, add 12 hours to end
  if (end <= start) {
    end += 720;
  }

  // Remove ALL time-range patterns from text so time digits don't interfere with name splitting
  IN_CELL_TIME_RE.lastIndex = 0;
  const cleanedText = text.replace(IN_CELL_TIME_RE, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n+/g, '\n').trim();

  return { start, end, cleanedText };
}

export function parseXlsx(buffer: ArrayBuffer): ProviderSchedule[] {
  const workbook = XLSX.read(buffer, { type: 'array' });
  const schedules: ProviderSchedule[] = [];

  for (const sheetName of workbook.SheetNames) {
    // Skip known non-schedule sheets
    if (sheetName.toLowerCase().includes('provider info')) continue;
    if (sheetName.toLowerCase().includes('info')) continue;

    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const parsed = parseScheduleSheet(sheet, sheetName);
    if (parsed) {
      console.log(`[parseXlsx] Sheet "${sheetName}": ${parsed.sessions.length} sessions`);
      for (const s of parsed.sessions.slice(0, 5)) {
        console.log(`  ${s.day} ${s.startTime}-${s.endTime} names:`, s.studentNames);
      }
      if (parsed.sessions.length > 5) console.log(`  ... and ${parsed.sessions.length - 5} more`);
      schedules.push(parsed);
    } else {
      console.log(`[parseXlsx] Sheet "${sheetName}": SKIPPED (no schedule found)`);
    }
  }

  return schedules;
}

function parseScheduleSheet(
  sheet: XLSX.WorkSheet,
  sheetName: string
): ProviderSchedule | null {
  const data: (string | number | null)[][] = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: true,
    defval: null,
  });

  if (data.length === 0) return null;

  // Find header row containing day names
  let headerRow = -1;
  let dayColumns: { day: DayOfWeek; col: number }[] = [];

  for (let r = 0; r < Math.min(data.length, 15); r++) {
    const row = data[r];
    if (!row) continue;
    const found: { day: DayOfWeek; col: number }[] = [];
    for (let c = 0; c < row.length; c++) {
      // Normalize: lowercase, strip non-alpha characters so "Fri.", "Fridays",
      // "Wed." etc. all resolve correctly via the map.
      const raw = String(row[c] ?? '').trim().toLowerCase();
      const cell = raw.replace(/[^a-z]/g, '');
      const day = DAY_HEADER_MAP[cell];
      if (day) {
        found.push({ day, col: c });
      }
    }
    if (found.length >= 2) {
      headerRow = r;
      dayColumns = found;
      break;
    }
  }

  if (headerRow === -1) return null;

  // Find the time column (usually the first column or the one before Monday)
  const timeCol = dayColumns.length > 0 ? Math.max(0, dayColumns[0].col - 1) : 0;

  // Parse sidebar group definitions (columns to the right of the schedule)
  const groupLookup = parseSidebarGroups(data, dayColumns, headerRow);

  // Parse sessions
  const sessions: ExternalSession[] = [];

  for (let r = headerRow + 1; r < data.length; r++) {
    const row = data[r];
    if (!row) continue;

    // Parse time from the time column (nullable — in-cell time can override)
    const timeCell = row[timeCol];
    const rowTime = parseTimeCellValue(timeCell);

    // Parse each day column
    for (const { day, col } of dayColumns) {
      const cellValue = row[col];
      if (!cellValue) continue;

      const cellText = String(cellValue).trim();
      if (!cellText) continue;

      // Skip non-schedule cells
      if (isSkipCell(cellText)) continue;

      // Try to extract an embedded time range from the cell text
      const inCellTime = extractInCellTime(cellText);
      const effectiveTime = inCellTime
        ? { start: inCellTime.start, end: inCellTime.end }
        : rowTime;

      // Skip this cell if no time is available from either source
      if (!effectiveTime) continue;

      // Use cleaned text (time stripped) when in-cell time was found
      const textForNames = inCellTime ? inCellTime.cleanedText : cellText;

      // Split multi-student cells, then expand any group references
      const rawNames = splitStudentNames(textForNames);
      const studentNames = expandGroupReferences(rawNames, groupLookup);
      if (studentNames.length === 0) continue;

      sessions.push({
        day,
        startTime: effectiveTime.start,
        endTime: effectiveTime.end,
        studentNames,
        rawText: cellText,
      });
    }
  }

  return {
    providerName: sheetName,
    sheetName,
    sessions,
  };
}

function applySchoolHourPmInference(time: { start: number; end: number }): { start: number; end: number } {
  let { start, end } = time;
  // If start falls in 1:00–6:59 AM range (60–419 min), assume PM for school hours
  if (start >= 60 && start <= 419) start += 720;
  if (end >= 60 && end <= 419) end += 720;
  // If end ≤ start after adjustment, add 12 hours to end
  if (end <= start) end += 720;
  return { start, end };
}

function parseTimeCellValue(cell: string | number | null): { start: number; end: number } | null {
  if (cell === null || cell === undefined) return null;

  // If it's an Excel serial number (fractional)
  if (typeof cell === 'number') {
    if (cell < 1 && cell > 0) {
      const start = parseExcelTime(cell);
      return applySchoolHourPmInference({ start, end: start + 30 });
    }
    // A number ≥ 1 is hours past midnight (e.g. 8 or 9, or a decimal like 13.375
    // when a cell was typed as decimal hours). Round to whole minutes so a decimal
    // hour never produces a fractional start like 802.5 ("1:22.5PM").
    if (cell >= 1 && cell <= 24) {
      const start = Math.round(cell * 60);
      return applySchoolHourPmInference({ start, end: start + 30 });
    }
  }

  const text = String(cell).trim();
  if (!text) return null;

  // Try parsing as time range "8:30-9:00"
  const range = parseTimeRange(text);
  if (range) return applySchoolHourPmInference(range);

  return null;
}

function isSkipCell(text: string): boolean {
  const lower = text.toLowerCase().trim();
  return SKIP_CELLS.some((skip) => lower.includes(skip));
}

function splitStudentNames(text: string): string[] {
  // Split by comma, semicolon, colon, slash, "+", newline, or " & "/"and"
  return text
    .split(/[,;&/:]+|\+|\n|\band\b/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !isSkipCell(s));
}

// --- Sidebar group parsing ---

const GROUP_KEYWORDS = [
  'group', 'ela', 'math', 'reading', 'writing', 'spelling', 'vocab', 'decoding',
];
const GRADE_ORDINAL_RE = /\b\d+(?:st|nd|rd|th)\b/i;

function isGroupHeader(text: string): boolean {
  const lower = text.toLowerCase();
  if (GROUP_KEYWORDS.some((kw) => lower.includes(kw))) return true;
  if (GRADE_ORDINAL_RE.test(text)) return true;
  return false;
}

function cleanStudentName(text: string): string {
  // Strip frequency annotations like (3x), (4x), (Nx)
  return text.replace(/\s*\(\d+x?\)\s*/gi, '').trim();
}

function parseSidebarGroups(
  data: (string | number | null)[][],
  dayColumns: { day: DayOfWeek; col: number }[],
  headerRow: number
): Map<string, string[]> {
  const lookup = new Map<string, string[]>();
  if (dayColumns.length === 0) return lookup;

  const rightmostDayCol = Math.max(...dayColumns.map((d) => d.col));

  // Scan each column to the right of the schedule
  for (let c = rightmostDayCol + 1; c < (data[0]?.length ?? 0); c++) {
    let currentHeader: string | null = null;
    let currentMembers: string[] = [];

    for (let r = headerRow; r < data.length; r++) {
      const raw = data[r]?.[c];
      if (raw === null || raw === undefined) continue;
      const text = String(raw).trim();
      if (!text) continue;

      if (isGroupHeader(text)) {
        // Flush previous group
        if (currentHeader && currentMembers.length > 0) {
          lookup.set(currentHeader, currentMembers);
        }
        currentHeader = text.toLowerCase();
        currentMembers = [];
      } else {
        // Treat as student name if it starts with a letter
        const cleaned = cleanStudentName(text);
        if (cleaned && /^[a-z]/i.test(cleaned)) {
          currentMembers.push(cleaned);
        }
      }
    }

    // Flush final group in this column
    if (currentHeader && currentMembers.length > 0) {
      lookup.set(currentHeader, currentMembers);
    }
  }

  return lookup;
}

// --- Group reference expansion ---

const STOP_WORDS = new Set([
  'push', 'pull', 'in', 'out', 'add', 'the', 'a', 'an', 'of', 'for', 'to', 'with',
]);

// Matches a group number, tolerating a "#" and any spacing: "Group 2", "Group #2",
// "Group#2". The "#" is what broke the old matcher — "4th Group #2" never matched
// its own definition and fell back onto "4th Group 1".
const GROUP_NUM_RE = /group\s*#?\s*(\d+)/i;
// Grade ordinal with its number captured: "4th" → "4", "2nd" → "2".
const GRADE_NUM_RE = /\b(\d+)(?:st|nd|rd|th)\b/i;
// Generic words shared by every "Nth group" — not enough on their own to identify
// which group a reference points at.
const GENERIC_GROUP_WORDS = new Set(['group']);

function normalizeToWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w));
  return new Set(words);
}

function groupNumberOf(text: string): string | null {
  const m = GROUP_NUM_RE.exec(text);
  return m ? m[1] : null;
}

function gradeNumberOf(text: string): string | null {
  const m = GRADE_NUM_RE.exec(text);
  return m ? m[1] : null;
}

function expandGroupReferences(
  names: string[],
  groupLookup: Map<string, string[]>
): string[] {
  if (groupLookup.size === 0) return names;

  const result: string[] = [];

  for (const name of names) {
    const match = findGroupMatch(name, groupLookup);
    if (match) {
      result.push(...match);
    } else {
      result.push(name);
    }
  }

  return result;
}

// Resolve a cell token like "4th Group 1", "Math HL Push in" or "2nd ELA" to the
// members of the sidebar group it names — exact-ish, not loose keyword overlap.
// A reference matches a group only when every one of its significant words is
// present in the group's name AND any explicit group number / grade ordinal agrees.
// This stops "4th Group #2" from falling back onto "4th Group 1" (they share only
// the generic words "4th"/"group") and "2nd ELA" from matching "1st ELA".
export function findGroupMatch(
  token: string,
  groupLookup: Map<string, string[]>
): string[] | null {
  const tokenWords = normalizeToWords(token);
  // Significant words: drop the generic "group" filler so e.g. "4th group 1" is
  // identified by {4th, 1}, not by the word "group" every group shares.
  const tokenSig = [...tokenWords].filter((w) => !GENERIC_GROUP_WORDS.has(w));
  if (tokenSig.length === 0) return null;

  const tokenGroupNum = groupNumberOf(token);
  const tokenGrade = gradeNumberOf(token);

  for (const [key, members] of groupLookup) {
    const keyGroupNum = groupNumberOf(key);
    const keyGrade = gradeNumberOf(key);

    // Explicit group numbers, when both present, must be equal — "4th Group #2"
    // must never resolve to "4th Group 1".
    if (tokenGroupNum && keyGroupNum && tokenGroupNum !== keyGroupNum) continue;
    // Grade ordinals, when both present, must be equal — "4th …" ≠ "5th …".
    if (tokenGrade && keyGrade && tokenGrade !== keyGrade) continue;

    // Every significant token word must appear in the group name (containment),
    // so a reference resolves only to a group it actually names.
    const keyWords = normalizeToWords(key);
    if (tokenSig.every((w) => keyWords.has(w))) {
      return members;
    }
  }

  return null;
}

export function findProviderSheet(
  schedules: ProviderSchedule[],
  providerName: string
): ProviderSchedule | undefined {
  const lower = providerName.toLowerCase();
  return schedules.find(
    (s) =>
      s.sheetName.toLowerCase().includes(lower) ||
      s.providerName.toLowerCase().includes(lower)
  );
}
