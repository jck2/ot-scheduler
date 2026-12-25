import type { Student } from '@/types';

/**
 * Name-matching for the "other providers" overlay: given a raw name/initial token
 * pulled out of another provider's schedule cell, find which of *this* provider's
 * students (if any) it refers to. Kept separate from the component so it can be
 * unit-tested.
 */
export interface NameIndex {
  students: Student[];
  firstNameIndex: Map<string, Student[]>;
  fullNameIndex: Map<string, Student>;
  initialsIndex: Map<string, Student[]>;
}

// Subject / service / placeholder tokens that show up in schedule cells but are
// NOT student names (ELL/ELA groups, "C.G" = Community Gathering, push-in/pull-out
// markers, etc.). These must never resolve to a student — otherwise placeholders
// like "ELL" match a student whose name merely contains those letters
// (e.g. "ell" inside "Ariella").
const NON_STUDENT_TOKENS = new Set([
  'ell', 'ela', 'esl', 'enl', 'math', 'reading', 'writing', 'science', 'ss',
  'cg', 'prep', 'lunch', 'recess', 'arrival', 'dismissal', 'duty', 'hold',
  'pi', 'po', 'rvp', 'push', 'pull', 'group',
]);

// Go-by names that don't share a prefix with the student's roster first name, so
// none of the fuzzy branches below (prefix, initials) can ever catch them. Maps an
// alias as it appears in another provider's schedule to the roster first name it
// refers to. One student, two names: Magritte Mittnacht goes by "Malu" on some
// providers' schedules (e.g. Sonja's), so "Malu" must resolve to Magritte.
const FIRST_NAME_ALIASES = new Map<string, string>([
  ['malu', 'magritte'],
]);

// Filler words that can trail a name in a schedule cell but are not part of a last
// name or last initial — positional markers ("push in", "pull out") and frequency
// annotations ("1x", "3x"). They are stripped from the disambiguating "rest" so a
// token like "Aqeela push in" still resolves on the first name, while a genuine
// last name / initial ("Saniyah B") is kept and must agree.
const REST_FILLER_TOKENS = new Set([
  'in', 'out', 'and', 'the', 'a', 'an', 'of', 'for', 'to', 'with',
  '1x', '2x', '3x', '4x', '5x',
]);

export function buildNameIndex(students: Student[]): NameIndex {
  const firstNameIndex = new Map<string, Student[]>();
  const fullNameIndex = new Map<string, Student>();
  const initialsIndex = new Map<string, Student[]>();

  for (const s of students) {
    const firstKey = s.firstName.toLowerCase().trim();
    if (firstKey) {
      if (!firstNameIndex.has(firstKey)) firstNameIndex.set(firstKey, []);
      firstNameIndex.get(firstKey)!.push(s);
    }
    fullNameIndex.set(`${s.firstName} ${s.lastName}`.toLowerCase().trim(), s);
    if (s.firstName.length > 0 && s.lastName.length > 0) {
      const initials = (s.firstName[0] + s.lastName[0]).toLowerCase();
      if (!initialsIndex.has(initials)) initialsIndex.set(initials, []);
      initialsIndex.get(initials)!.push(s);
    }
  }

  return { students, firstNameIndex, fullNameIndex, initialsIndex };
}

/** Does `rest` (a last name or last initial from a schedule cell) point at `lastName`? */
export function lastNameMatches(lastName: string, rest: string): boolean {
  const ln = lastName.toLowerCase().trim();
  if (!ln || !rest) return false;
  if (ln.startsWith(rest) || rest.startsWith(ln)) return true;
  // Any word of a multi-part last name appearing in the token ("… Van Penrose").
  if (ln.split(/\s+/).some((w) => w.length >= 2 && rest.includes(w))) return true;
  // Last-initial only ("Asa D" → Demby).
  return ln[0] === rest[0];
}

export function isNonStudentToken(rawName: string): boolean {
  const alpha = rawName
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z]/g, '');
  return NON_STUDENT_TOKENS.has(alpha);
}

export function matchExternalName(rawName: string, index: NameIndex): string[] {
  const { students, firstNameIndex, fullNameIndex, initialsIndex } = index;

  const lower = rawName.toLowerCase().trim();
  // Replace parentheticals with a space so surrounding words don't merge —
  // e.g. "Aqeela (Magnolia) push in" must stay "aqeela push in".
  const cleaned = lower.replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length < 2) return [];

  // Reject pure non-student labels ("ELL", "ELA", "C.G" → "cg", …) up front so
  // they can never fall through to the fuzzy branches below.
  const alphaOnly = cleaned.replace(/[^a-z]/g, '');
  if (NON_STUDENT_TOKENS.has(alphaOnly)) return [];

  const ids: string[] = [];

  const fullMatch = fullNameIndex.get(cleaned);
  if (fullMatch) return [fullMatch.osisNumber];

  // First name (exact word, or the first word of a longer token like "Asa D").
  const words = cleaned.split(/\s+/);
  const firstWord = words[0].replace(/\.$/, '');
  // The "rest" is a last name or last initial that disambiguates the first name
  // ("Asa D" → Demby). Drop subject / placeholder words (ELA, Math, push, …) so a
  // token like "Aiden ELA" still resolves on the first name alone — only a genuine
  // last name or last initial should constrain which student matches.
  const rest = words
    .slice(1)
    .map((w) => w.replace(/\./g, ''))
    .filter((w) => w.length > 0 && !NON_STUDENT_TOKENS.has(w) && !REST_FILLER_TOKENS.has(w))
    .join(' ')
    .trim();
  // Resolve a go-by alias ("malu" → "magritte") before the first-name lookup so an
  // aliased token matches the roster student the same as her real first name would.
  const aliasedFirst = FIRST_NAME_ALIASES.get(firstWord) ?? firstWord;
  const byFirst =
    firstNameIndex.get(FIRST_NAME_ALIASES.get(cleaned) ?? cleaned) ??
    (aliasedFirst.length >= 2 ? firstNameIndex.get(aliasedFirst) : undefined);
  if (byFirst && byFirst.length > 0) {
    // When the token carries a last name or last initial, it must agree with the
    // candidate's last name — and this holds even when only one roster student
    // shares the first name. Two tokens like "<First> M" and "<First> B" must NOT
    // both collapse onto a lone roster "<First> M<...>": only the one whose last
    // initial agrees resolves; the other falls through and stays unresolved rather
    // than matching the wrong student. With no disambiguating rest, every
    // same-first-name student matches (e.g. "Asa" → both Asas).
    if (rest) {
      const narrowed = byFirst.filter((s) => lastNameMatches(s.lastName, rest));
      if (narrowed.length >= 1) return narrowed.map((s) => s.osisNumber);
      // rest contradicts every candidate's last name → not a first-name match;
      // fall through to the initials / prefix branches instead of forcing a match.
    } else {
      return byFirst.map((s) => s.osisNumber);
    }
  }

  const stripped = cleaned.replace(/\./g, '');
  if (stripped.length >= 2 && stripped.length <= 3) {
    const initials = stripped.slice(0, 2);
    const initialMatch = initialsIndex.get(initials);
    if (initialMatch) return initialMatch.map((s) => s.osisNumber);
  }

  // Nickname / prefix fallback — the token must be the START of a first name
  // ("Alex" → "Alexander"), not merely contained in it ("ell" ⊂ "Ariella").
  if (cleaned.length >= 3) {
    for (const s of students) {
      const fn = s.firstName.toLowerCase();
      if (fn.length >= 3 && fn.startsWith(cleaned)) ids.push(s.osisNumber);
    }
  }

  return ids;
}
