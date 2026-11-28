import type { EvidenceEventType, EvidenceRecord, QualificationExpression, QualificationRule } from './types.ts';

type Token =
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'and' }
  | { type: 'or' }
  | { type: 'not' }
  | { type: 'atom'; eventType: EvidenceEventType };

const ATOM_ALIASES: Record<string, EvidenceEventType> = {
  watched: 'watch_history',
  watch: 'watch_history',
  history: 'watch_history',
  watch_history: 'watch_history',
  liked: 'like',
  like: 'like',
  disliked: 'dislike',
  dislike: 'dislike',
  playlist: 'playlist_addition',
  playlist_addition: 'playlist_addition',
};

const CANONICAL_ATOM_NAMES: Record<EvidenceEventType, string> = {
  watch_history: 'watched',
  like: 'liked',
  dislike: 'disliked',
  playlist_addition: 'playlist',
};

const MAX_RULE_DEPTH = 256;

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      while (i < input.length && /[a-zA-Z0-9_]/.test(input[i]!)) i += 1;
      const word = input.slice(start, i).toLowerCase();
      if (word === 'and') tokens.push({ type: 'and' });
      else if (word === 'or') tokens.push({ type: 'or' });
      else if (word === 'not') tokens.push({ type: 'not' });
      else if (Object.hasOwn(ATOM_ALIASES, word)) {
        tokens.push({ type: 'atom', eventType: ATOM_ALIASES[word]! });
      } else {
        throw new Error(
          `Unknown condition "${input.slice(start, i)}". Use watched, liked, disliked, playlist, AND, OR, NOT, and parentheses.`,
        );
      }
      continue;
    }
    throw new Error(
      `Unexpected character "${ch}". Use watched, liked, disliked, playlist, AND, OR, NOT, and parentheses.`,
    );
  }
  return tokens;
}

export function parseQualificationExpression(input: string): QualificationExpression {
  const tokens = tokenize(input);
  if (tokens.length === 0) {
    throw new Error('Enter a rule using watched, liked, disliked, or playlist (for example, watched AND NOT disliked).');
  }

  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token => tokens[pos++]!;

  const parseOr = (depth: number): QualificationExpression => {
    const operands: QualificationExpression[] = [parseAnd(depth)];
    while (peek()?.type === 'or') {
      consume();
      operands.push(parseAnd(depth));
    }
    return operands.length === 1 ? operands[0]! : { kind: 'or', operands };
  };

  const parseAnd = (depth: number): QualificationExpression => {
    const operands: QualificationExpression[] = [parseNot(depth)];
    while (peek()?.type === 'and') {
      consume();
      operands.push(parseNot(depth));
    }
    return operands.length === 1 ? operands[0]! : { kind: 'and', operands };
  };

  const parseNot = (depth: number): QualificationExpression => {
    if (depth > MAX_RULE_DEPTH) {
      throw new Error(`Rule nesting exceeds ${MAX_RULE_DEPTH} levels. Reduce the number of nested parentheses or NOT operators.`);
    }
    if (peek()?.type === 'not') {
      consume();
      return { kind: 'not', operand: parseNot(depth + 1) };
    }
    return parsePrimary(depth);
  };

  const parsePrimary = (depth: number): QualificationExpression => {
    const tok = peek();
    if (!tok) {
      throw new Error('Unexpected end of rule — expected a condition (watched, liked, disliked, or playlist).');
    }
    if (tok.type === 'atom') {
      consume();
      return { kind: 'atom', eventType: tok.eventType };
    }
    if (tok.type === 'lparen') {
      consume();
      const inner = parseOr(depth + 1);
      if (peek()?.type !== 'rparen') {
        throw new Error('Unclosed "(" — add a matching ")".');
      }
      consume();
      return inner;
    }
    if (tok.type === 'rparen') {
      throw new Error('Unexpected ")" without a matching "(".');
    }
    throw new Error(`Unexpected "${tok.type.toUpperCase()}" — expected a condition or "(".`);
  };

  const ast = parseOr(0);
  if (pos < tokens.length) {
    const extra = tokens[pos]!;
    if (extra.type === 'rparen') {
      throw new Error('Unexpected ")" without a matching "(".');
    }
    const label = extra.type === 'atom'
      ? CANONICAL_ATOM_NAMES[extra.eventType]
      : extra.type === 'lparen'
        ? '('
        : extra.type.toUpperCase();
    throw new Error(`Unexpected "${label}" — combine conditions with AND or OR.`);
  }
  return ast;
}

export function formatQualificationExpression(node: QualificationExpression, parentKind?: 'not' | 'and' | 'or'): string {
  switch (node.kind) {
    case 'atom':
      return CANONICAL_ATOM_NAMES[node.eventType];
    case 'not': {
      const inner = formatQualificationExpression(node.operand, 'not');
      return `NOT ${inner}`;
    }
    case 'and': {
      const text = node.operands.map((op) => formatQualificationExpression(op, 'and')).join(' AND ');
      return parentKind === 'not' || parentKind === 'or' ? `(${text})` : text;
    }
    case 'or': {
      const text = node.operands.map((op) => formatQualificationExpression(op, 'or')).join(' OR ');
      return parentKind === 'not' || parentKind === 'and' ? `(${text})` : text;
    }
  }
}

function clausesToExpression(clauses: EvidenceEventType[][]): QualificationExpression | null {
  const validClauses = clauses.filter((clause) => clause.length > 0);
  if (validClauses.length === 0) return null;
  const branchNodes: QualificationExpression[] = validClauses.map((clause) => {
    const unique = [...new Set(clause)];
    const atoms: QualificationExpression[] = unique.map((eventType) => ({ kind: 'atom', eventType }));
    return atoms.length === 1 ? atoms[0]! : { kind: 'and', operands: atoms };
  });
  return branchNodes.length === 1 ? branchNodes[0]! : { kind: 'or', operands: branchNodes };
}

function toNegationNormalForm(node: QualificationExpression, negated = false): QualificationExpression {
  switch (node.kind) {
    case 'atom':
      return negated ? { kind: 'not', operand: node } : node;
    case 'not':
      return toNegationNormalForm(node.operand, !negated);
    case 'and': {
      const operands = node.operands.map((op) => toNegationNormalForm(op, negated));
      return { kind: negated ? 'or' : 'and', operands };
    }
    case 'or': {
      const operands = node.operands.map((op) => toNegationNormalForm(op, negated));
      return { kind: negated ? 'and' : 'or', operands };
    }
  }
}

function collectPositiveTypesInNnf(node: QualificationExpression, out: Set<EvidenceEventType>): void {
  if (node.kind === 'atom') {
    out.add(node.eventType);
  } else if (node.kind === 'and' || node.kind === 'or') {
    for (const op of node.operands) collectPositiveTypesInNnf(op, out);
  }
}

function evaluateNnf(
  node: QualificationExpression,
  eventTypes: ReadonlySet<EvidenceEventType>,
): Set<EvidenceEventType> | null {
  switch (node.kind) {
    case 'atom':
      return eventTypes.has(node.eventType) ? new Set([node.eventType]) : null;
    case 'not': {
      if (node.operand.kind !== 'atom') {
        throw new Error('Expected NNF negation to wrap an atom');
      }
      return eventTypes.has(node.operand.eventType) ? null : new Set();
    }
    case 'and': {
      const matched = new Set<EvidenceEventType>();
      for (const op of node.operands) {
        const sub = evaluateNnf(op, eventTypes);
        if (!sub) return null;
        for (const t of sub) matched.add(t);
      }
      return matched;
    }
    case 'or': {
      let satisfied = false;
      const matched = new Set<EvidenceEventType>();
      for (const op of node.operands) {
        const sub = evaluateNnf(op, eventTypes);
        if (sub) {
          satisfied = true;
          for (const t of sub) matched.add(t);
        }
      }
      return satisfied ? matched : null;
    }
  }
}

function ruleToNnf(rule: QualificationRule): QualificationExpression | null {
  if (typeof rule.expression === 'string') {
    if (!rule.expression.trim()) return null;
    return toNegationNormalForm(parseQualificationExpression(rule.expression));
  }
  const fromClauses = clausesToExpression(rule.clauses);
  return fromClauses ? toNegationNormalForm(fromClauses) : null;
}

export interface QualificationMatch {
  qualifies: boolean;
  matchedPositiveEventTypes: Set<EvidenceEventType>;
}

export function evaluateQualificationRule(
  evidence: EvidenceRecord[],
  rule: QualificationRule,
): QualificationMatch {
  return createQualificationEvaluator(rule)(evidence);
}

export function createQualificationEvaluator(
  rule: QualificationRule,
): (evidence: EvidenceRecord[]) => QualificationMatch {
  const nnf = ruleToNnf(rule);
  return (evidence) => {
    const matched = nnf ? evaluateNnf(nnf, new Set(evidence.map((e) => e.eventType))) : null;
    return { qualifies: matched !== null, matchedPositiveEventTypes: matched ?? new Set() };
  };
}

export function positiveEventTypesInRule(rule: QualificationRule): Set<EvidenceEventType> {
  const nnf = ruleToNnf(rule);
  const out = new Set<EvidenceEventType>();
  if (nnf) collectPositiveTypesInNnf(nnf, out);
  return out;
}

function positiveClausesFromNnf(nnf: QualificationExpression): EvidenceEventType[][] {
  if (nnf.kind === 'atom') return [[nnf.eventType]];
  if (nnf.kind === 'not') return [];
  if (nnf.kind === 'or') {
    const result = new Map<string, EvidenceEventType[]>();
    for (const op of nnf.operands) {
      const sub = positiveClausesFromNnf(op);
      if (sub.length === 0) return [];
      for (const clause of sub) addDistinctClause(result, clause);
    }
    return [...result.values()];
  }
  let acc: EvidenceEventType[][] = [[]];
  for (const op of nnf.operands) {
    const sub = positiveClausesFromNnf(op);
    if (sub.length === 0) return [];
    const next = new Map<string, EvidenceEventType[]>();
    for (const left of acc) {
      for (const right of sub) {
        addDistinctClause(next, [...new Set([...left, ...right])]);
      }
    }
    acc = [...next.values()];
  }
  return acc;
}

function addDistinctClause(clauses: Map<string, EvidenceEventType[]>, clause: EvidenceEventType[]): void {
  // A superset can make another evidence date eligible, so only discard exact duplicates.
  const key = [...clause].sort().join(',');
  if (!clauses.has(key)) clauses.set(key, clause);
}

export function parseQualificationRule(input: string): QualificationRule {
  if (!input.trim()) return { clauses: [] };
  const ast = parseQualificationExpression(input);
  const expression = formatQualificationExpression(ast);
  // Formatting can add parentheses to show operator precedence.
  if (expression !== input) parseQualificationExpression(expression);
  return {
    clauses: positiveClausesFromNnf(toNegationNormalForm(ast)),
    expression,
  };
}

export function formatQualificationRule(rule: QualificationRule): string {
  if (typeof rule.expression === 'string') return rule.expression.trim();
  const ast = clausesToExpression(rule.clauses);
  return ast ? formatQualificationExpression(ast) : '';
}
