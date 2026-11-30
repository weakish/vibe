const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}_]';
const wordChar = new RegExp(WORD_CHAR, 'u');
const wordStart = new RegExp(`^${WORD_CHAR}+`, 'u');

function escapePattern(text) {
  return text.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
}

function namedPeople(participants) {
  return participants
    .filter((person) => person && typeof person.id === 'string' && typeof person.name === 'string' && person.name.trim())
    .map((person) => {
      const name = person.name.trim();
      return { person, name, normalized: name.normalize() };
    });
}

export function mentionSuggestions(text, cursor, people, senderId) {
  if (
    typeof text !== 'string' ||
    !Number.isInteger(cursor) ||
    cursor <= 0 ||
    cursor > text.length ||
    !Array.isArray(people) ||
    people.length === 0
  ) {
    return null;
  }
  const names = namedPeople(people);
  const counts = new Map();
  for (const { normalized } of names) {
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
  }
  const candidates = names.filter(({ person, normalized }) => person.id !== senderId && counts.get(normalized) === 1);
  if (candidates.length === 0) {
    return null;
  }
  // Decomposed name lengths also cover canonically equivalent text in the draft.
  const maxLength = names.reduce((max, { normalized }) => Math.max(max, normalized.normalize('NFD').length), 0);
  const lineStart = text.lastIndexOf('\n', cursor - 1) + 1;
  const start = Math.max(lineStart, cursor - maxLength - 1);
  for (let at = text.indexOf('@', start); at !== -1 && at < cursor; at = text.indexOf('@', at + 1)) {
    const previous = [...text.slice(Math.max(0, at - 2), at)].at(-1);
    if (previous && wordChar.test(previous)) {
      continue;
    }
    const query = text.slice(at + 1, cursor).normalize();
    const prefix = new RegExp('^' + escapePattern(query), 'iu');
    const matches = candidates.filter(({ normalized }) => prefix.test(normalized));
    if (matches.length > 0) {
      const end = completionEnd(text, at, cursor, maxLength, matches);
      return { at, cursor, end, matches: matches.map(({ person }) => person) };
    }
  }
  return null;
}

function completionEnd(text, at, cursor, maxLength, matches) {
  const wordEnd = cursor + (wordStart.exec(text.slice(cursor))?.[0].length ?? 0);
  const alternatives = matches.map(({ normalized }) => escapePattern(normalized)).join('|');
  const fullName = new RegExp(`^(?:${alternatives})$`, 'iu');
  for (let end = Math.min(text.length, at + maxLength + 1); end > wordEnd; end -= 1) {
    const next = text.codePointAt(end);
    if ((next === undefined || !wordChar.test(String.fromCodePoint(next))) && fullName.test(text.slice(at + 1, end).normalize())) {
      return end;
    }
  }
  return wordEnd;
}

export function findMentionedPeople(text, participants) {
  if (typeof text !== 'string' || !text.includes('@') || !Array.isArray(participants) || participants.length === 0) {
    return [];
  }
  const candidates = namedPeople(participants)
    .map(({ person, name, normalized }) => {
      const pattern = escapePattern(normalized);
      return { id: person.id, name, normalized, pattern, matches: new RegExp(`^${pattern}$`, 'iu') };
    })
    .sort((a, b) => b.normalized.length - a.normalized.length);

  if (candidates.length === 0) {
    return [];
  }

  const alternatives = candidates.map(({ pattern }) => pattern).join('|');
  const mention = new RegExp(`(?<!${WORD_CHAR})@(${alternatives})(?!${WORD_CHAR})`, 'giu');
  const matched = [];
  const seen = new Set();

  for (const [, spelling] of text.normalize().matchAll(mention)) {
    const exact = candidates.filter((candidate) => candidate.normalized === spelling);
    const matches = exact.length ? exact : candidates.filter((candidate) => candidate.matches.test(spelling));
    const person = matches.length === 1 ? matches[0] : null;
    if (person && !seen.has(person.id)) {
      seen.add(person.id);
      matched.push({ id: person.id, name: person.name });
    }
  }

  return matched;
}
