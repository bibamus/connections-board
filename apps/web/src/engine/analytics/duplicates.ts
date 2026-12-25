import type { DuplicateCandidate, Person } from '@connections/shared';

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(normalized: string): string[] {
  return normalized.split(' ').filter((t) => t.length > 0);
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);

  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[b.length]!;
}

export function computeNameSimilarity(
  nameA: string,
  nameB: string,
): { similarity: number; reason: string } {
  const normA = normalizeName(nameA);
  const normB = normalizeName(nameB);
  if (!normA || !normB) return { similarity: 0, reason: '' };

  if (normA === normB) {
    return { similarity: 1, reason: 'Exact name match' };
  }

  const maxLen = Math.max(normA.length, normB.length);
  const levSim = 1 - levenshteinDistance(normA, normB) / maxLen;

  const tokensA = tokenize(normA);
  const tokensB = tokenize(normB);
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);

  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;

  // Check if sorted tokens match (e.g. "Lin, Maya" vs "Maya Lin")
  const sortedA = [...tokensA].sort().join(' ');
  const sortedB = [...tokensB].sort().join(' ');
  const sortedLevSim =
    1 - levenshteinDistance(sortedA, sortedB) / Math.max(sortedA.length, sortedB.length);

  // Check prefix/initial abbreviation match (e.g. "M. Lin" vs "Maya Lin")
  let initialBonus = 0;
  if (tokensA.length >= 2 && tokensB.length >= 2) {
    const lastMatch = tokensA[tokensA.length - 1] === tokensB[tokensB.length - 1];
    const firstInitialMatch = tokensA[0]![0] === tokensB[0]![0];
    const oneIsInitial = tokensA[0]!.length === 1 || tokensB[0]!.length === 1;
    if (lastMatch && firstInitialMatch && oneIsInitial) {
      initialBonus = 0.82;
    }
  }

  const best = Math.max(levSim, jaccard, sortedLevSim * 0.96, initialBonus);

  let reason = 'Similar spelling';
  if (sortedA === sortedB) {
    reason = 'Same name tokens (reordered)';
  } else if (initialBonus >= best && initialBonus > 0) {
    reason = 'Matching initial & surname';
  } else if (jaccard >= levSim && jaccard >= 0.65) {
    reason = 'High token overlap';
  } else if (levSim >= 0.85) {
    reason = 'Very similar spelling';
  }

  return { similarity: Number(best.toFixed(3)), reason };
}

/**
 * Detects potential duplicate people using normalized Levenshtein distance,
 * token Jaccard overlap, reordered token matching, and shared email properties.
 */
export function findDuplicatePeople(
  people: Person[],
  threshold = 0.72,
): DuplicateCandidate[] {
  const candidates: DuplicateCandidate[] = [];

  for (let i = 0; i < people.length; i++) {
    const a = people[i]!;
    const emailA =
      typeof a.properties?.email === 'string' ? a.properties.email.trim().toLowerCase() : '';

    for (let j = i + 1; j < people.length; j++) {
      const b = people[j]!;
      const emailB =
        typeof b.properties?.email === 'string' ? b.properties.email.trim().toLowerCase() : '';

      if (emailA && emailB && emailA === emailB) {
        candidates.push({
          personAId: a.id,
          personBId: b.id,
          similarity: 1,
          reason: 'Shared email address',
        });
        continue;
      }

      const { similarity, reason } = computeNameSimilarity(a.name, b.name);
      if (similarity >= threshold) {
        candidates.push({
          personAId: a.id,
          personBId: b.id,
          similarity,
          reason,
        });
      }
    }
  }

  candidates.sort((a, b) => {
    if (b.similarity !== a.similarity) return b.similarity - a.similarity;
    return a.personAId.localeCompare(b.personAId);
  });

  return candidates;
}
