const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}_]';

function escapePattern(text) {
  return text.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
}

export function findMentionedPeople(text, participants) {
  if (typeof text !== 'string' || !text.includes('@') || !Array.isArray(participants) || participants.length === 0) {
    return [];
  }
  const candidates = participants
    .filter((person) => person && typeof person.id === 'string' && typeof person.name === 'string' && person.name.trim())
    .map(({ id, name }) => {
      const displayName = name.trim();
      const normalized = displayName.normalize();
      const pattern = escapePattern(normalized);
      return { id, name: displayName, normalized, pattern, matches: new RegExp(`^${pattern}$`, 'iu') };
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
