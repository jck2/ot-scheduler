import { describe, it, expect } from 'vitest';
import { buildNameIndex, matchExternalName, isNonStudentToken } from '@/parsing/overlayMatcher';
import type { Student } from '@/types';

function s(firstName: string, lastName: string, osisNumber: string): Student {
  return {
    firstName,
    lastName,
    grade: 5,
    className: '',
    osisNumber,
    mandateRaw: '',
    mandateSessions: [],
    provider: 'Amanda Huang',
  };
}

const roster = [
  s('Ariella', 'Colon Hunter', 'a1'),
  s('Roger', 'Rush', 'a2'),
  s('Aqeela', "O'Neil", 'a3'),
  s('Crispin', 'Garland', 'a4'),
  s('Aiden', 'Lacey', 'a5'),
  s('Alexander', 'Smith', 'a6'),
  s('Asa', 'Demby', 'a7'),
  s('Asa', 'Penrose', 'a8'),
  s('Magritte', 'Mittnacht', 'a9'),
];
const index = buildNameIndex(roster);
const match = (name: string) => matchExternalName(name, index);

describe('overlayMatcher — placeholders never match (Bug 2)', () => {
  it('"ELL" does not match a student whose name contains "ell" (Ariella)', () => {
    expect(match('ELL')).toEqual([]);
  });

  it('"ELA" is treated as a non-student label', () => {
    expect(match('ELA')).toEqual([]);
  });

  it('"C.G" (Community Gathering) does not match Crispin Garland by initials', () => {
    expect(match('C.G')).toEqual([]);
  });

  it('isNonStudentToken flags subject/service labels', () => {
    expect(isNonStudentToken('ELL')).toBe(true);
    expect(isNonStudentToken('C.G')).toBe(true);
    expect(isNonStudentToken('Roger')).toBe(false);
  });
});

describe('overlayMatcher — real students still match', () => {
  it('matches a full name', () => {
    expect(match("Aqeela O'Neil")).toEqual(['a3']);
  });

  it('matches a bare first name', () => {
    expect(match('Roger')).toEqual(['a2']);
  });

  it('matches a real student even with a trailing subject label', () => {
    // "Aiden" is a real student; the "ELA" suffix must not suppress the match.
    expect(match('Aiden ELA')).toEqual(['a5']);
  });

  it('matches a real student with a push-in/pull-out suffix', () => {
    expect(match('Aqeela O-PI')).toEqual(['a3']);
  });

  it('strips a parenthetical class annotation', () => {
    expect(match('Aqeela (Magnolia) push in')).toEqual(['a3']);
  });
});

describe('overlayMatcher — same first name, disambiguated by last name (Bug 1)', () => {
  it('"Asa D" resolves to Asa Demby only', () => {
    expect(match('Asa D')).toEqual(['a7']);
  });
  it('"Asa P" resolves to Asa Penrose only', () => {
    expect(match('Asa P')).toEqual(['a8']);
  });
  it('"Asa Demby" resolves to Asa Demby only', () => {
    expect(match('Asa Demby')).toEqual(['a7']);
  });
  it('a full name with middle names narrows by the last name word', () => {
    expect(match('Asa Rhys Van Penrose')).toEqual(['a8']);
  });
  it('a bare ambiguous "Asa" returns both (cannot disambiguate)', () => {
    expect(match('Asa').sort()).toEqual(['a7', 'a8']);
  });
});

describe('overlayMatcher — prefix fallback, not substring', () => {
  it('matches a nickname that is a prefix of the first name', () => {
    expect(match('Alex')).toEqual(['a6']); // Alex → Alexander
  });

  it('does NOT match a token merely contained mid-name', () => {
    expect(match('lex')).toEqual([]); // "lex" is inside "Alexander" but not a prefix
  });
});

describe('overlayMatcher — a lone first name must still agree on the last initial', () => {
  // Only ONE roster student shares the first name "Jordan". The old matcher
  // returned that student for ANY "Jordan …" token, so "Jordan M" and "Jordan B"
  // both collapsed onto "Jordan Mills" — showing the same student twice for a group
  // that actually held two different people. A contradicting last name / initial
  // must now block the match instead of forcing it. (Names here are invented.)
  const loneIndex = buildNameIndex([s('Jordan', 'Mills', 'jm1')]);
  const m = (name: string) => matchExternalName(name, loneIndex);

  it('"Jordan M" resolves to the lone Jordan Mills', () => {
    expect(m('Jordan M')).toEqual(['jm1']);
  });
  it('"Jordan M (3x)" (with a frequency annotation) still resolves to Jordan Mills', () => {
    expect(m('Jordan M (3x)')).toEqual(['jm1']);
  });
  it('"Jordan B" does NOT collapse onto the lone Jordan Mills', () => {
    expect(m('Jordan B')).toEqual([]);
  });
  it('"Jordan Brooks" (a contradicting full last name) does NOT match Jordan Mills', () => {
    expect(m('Jordan Brooks')).toEqual([]);
  });
  it('a bare "Jordan" still matches the only Jordan on the roster', () => {
    expect(m('Jordan')).toEqual(['jm1']);
  });
  it('"Jordan Mills" (full name) matches', () => {
    expect(m('Jordan Mills')).toEqual(['jm1']);
  });
});

describe('overlayMatcher — go-by name aliases', () => {
  it('"Malu" resolves to Magritte Mittnacht (same student, different name)', () => {
    expect(match('Malu')).toEqual(['a9']);
  });
  it('"Malu M." (with last initial) also resolves to Magritte', () => {
    expect(match('Malu M.')).toEqual(['a9']);
  });
  it('the real first name "Magritte" still matches', () => {
    expect(match('Magritte')).toEqual(['a9']);
  });
});
