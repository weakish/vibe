package stela

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"vapela-cli/internal/wire"
)

// Document is a parsed and validated STELA v1 document.
type Document struct {
	Version    int
	Imports    []DomainImport
	Aliases    map[string]AliasTarget
	Uses       map[string]string
	Tables     map[string][]string
	Statements []Statement
	stmtIndex  map[string]int
}

type DomainImport struct {
	Name    string
	Version int
}

type AliasTarget struct {
	Raw   string
	IsURI bool
}

type Statement struct {
	Handle     string
	Clauses    []Clause
	Canonical  string
	Digest     [32]byte
	IsFieldMap bool
}

type Clause struct {
	Sigil      string // "!", "?", ">", "+", "-", "~"
	Ref        string // for +, -, ~
	Exprs      []Expr // 1 for simple; 0+ for evidence; 1+ assignments for delta
	Qualifiers []Qualifier
}

type Qualifier struct {
	Kind  byte   // '@', '^', '*', ':'
	Raw   string // full spelling, e.g. "@url:https://...", "^2026-12-11T16:00Z", "*0.99", ":ops"
	Value string // without leading sigil
}

type ExprKind int

const (
	ExprValue ExprKind = iota
	ExprAssign
	ExprTransition
)

type Expr struct {
	Kind  ExprKind
	Path  string // for ExprAssign / ExprTransition
	Value Value
}

type ValueKind int

const (
	ValString ValueKind = iota
	ValNumber
	ValQuantity
	ValBool
	ValNull
	ValPath
	ValList
	ValMap
	ValTable
	ValCall
)

type Value struct {
	Kind      ValueKind
	Raw       string // JSON-encoded string for ValString, raw number for ValNumber/ValQuantity, raw path for ValPath, etc.
	Unit      string // for ValQuantity
	Bool      bool
	List      []Value
	Map       []MapEntry
	TableName string
	Rows      [][]Value
	CallPath  string
	CallArgs  []Expr
}

type MapEntry struct {
	Key   string
	Value Value
}

// Parse parses, validates, and canonicalizes a complete STELA v1 document.
func Parse(input string) (*Document, error) {
	if !utf8.ValidString(input) {
		return nil, fmt.Errorf("stela: invalid UTF-8")
	}
	if strings.HasPrefix(input, "\uFEFF") {
		return nil, fmt.Errorf("stela: UTF-8 BOM is forbidden")
	}
	if strings.ContainsRune(input, '\r') {
		return nil, fmt.Errorf("stela: CR line endings are forbidden")
	}

	rawLines := strings.Split(input, "\n")
	var lines []string
	for i, raw := range rawLines {
		norm, keep, err := normalizeLine(raw)
		if err != nil {
			return nil, fmt.Errorf("stela: line %d: %w", i+1, err)
		}
		if keep {
			if i == len(rawLines)-1 {
				return nil, fmt.Errorf("stela: line %d: missing terminating LF", i+1)
			}
			lines = append(lines, norm)
		}
	}
	if len(lines) == 0 {
		return nil, fmt.Errorf("stela: empty document")
	}

	doc := &Document{
		Aliases:   make(map[string]AliasTarget),
		Uses:      make(map[string]string),
		Tables:    make(map[string][]string),
		stmtIndex: make(map[string]int),
	}

	if err := parseHeader(doc, lines[0]); err != nil {
		return nil, err
	}

	seenBody := false
	var activeCtx []Qualifier
	knownHandles := make(map[string]bool)

	for idx := 1; idx < len(lines); idx++ {
		line := lines[idx]
		switch {
		case strings.HasPrefix(line, "$def "):
			if seenBody {
				return nil, fmt.Errorf("stela: $def directive after body")
			}
			if err := parseDef(doc, line); err != nil {
				return nil, err
			}
		case strings.HasPrefix(line, "$use "):
			if seenBody {
				return nil, fmt.Errorf("stela: $use directive after body")
			}
			h, err := parseUse(doc, line)
			if err != nil {
				return nil, err
			}
			if knownHandles[h] {
				return nil, fmt.Errorf("stela: duplicate handle %s", h)
			}
			knownHandles[h] = true
		case strings.HasPrefix(line, "$tbl "):
			if seenBody {
				return nil, fmt.Errorf("stela: $tbl directive after body")
			}
			if err := parseTbl(doc, line); err != nil {
				return nil, err
			}
		case line == "$ctx" || strings.HasPrefix(line, "$ctx "):
			if !seenBody {
				if err := validateDirectives(doc); err != nil {
					return nil, err
				}
				seenBody = true
			}
			qs, err := parseCtx(line)
			if err != nil {
				return nil, err
			}
			activeCtx = qs
		case strings.HasPrefix(line, "#"):
			if !seenBody {
				if err := validateDirectives(doc); err != nil {
					return nil, err
				}
				seenBody = true
			}
			stmt, err := parseStatement(doc, line, activeCtx, knownHandles)
			if err != nil {
				return nil, err
			}
			doc.stmtIndex[stmt.Handle] = len(doc.Statements)
			doc.Statements = append(doc.Statements, stmt)
		default:
			return nil, fmt.Errorf("stela: unexpected line %q", line)
		}
	}

	if !seenBody {
		if err := validateDirectives(doc); err != nil {
			return nil, err
		}
	}

	return doc, nil
}

// ParseCanonicalClauses validates a label-less canonical clause sequence (used for quote proofs).
func ParseCanonicalClauses(canonicalStmt string) (string, [32]byte, error) {
	if _, err := parseCanonicalClauses(canonicalStmt); err != nil {
		return "", [32]byte{}, err
	}
	return canonicalStmt, sha256.Sum256([]byte(canonicalStmt)), nil
}

// ExpandedClauses returns canonical clauses with aliases, tables and qualifiers expanded.
func (s Statement) ExpandedClauses() ([]Clause, error) {
	return parseCanonicalClauses(s.Canonical)
}

func parseCanonicalClauses(canonicalStmt string) ([]Clause, error) {
	if !utf8.ValidString(canonicalStmt) || strings.ContainsAny(canonicalStmt, "\r\n") {
		return nil, fmt.Errorf("stela: invalid canonical statement")
	}
	doc := &Document{
		Version: 1,
		Aliases: map[string]AliasTarget{},
		Uses:    map[string]string{},
		Tables:  map[string][]string{},
	}
	p := newParser(canonicalStmt)
	clauses, err := p.parseClauseList(doc, nil, false)
	if err != nil {
		return nil, err
	}
	if !p.eof() {
		return nil, fmt.Errorf("stela: trailing input %q", p.rest())
	}
	if _, err := validateStatementSemantics(doc, "", clauses); err != nil {
		return nil, err
	}
	canon, err := canonicalizeClauses(doc, clauses, nil, nil, false)
	if err != nil {
		return nil, err
	}
	if canon != canonicalStmt {
		return nil, fmt.Errorf("stela: statement is not in canonical form")
	}
	return clauses, nil
}

// StatementByHandle returns a pointer to the statement with the given handle (e.g. "#1").
func (d *Document) StatementByHandle(handle string) (*Statement, bool) {
	i, ok := d.stmtIndex[handle]
	if !ok {
		return nil, false
	}
	return &d.Statements[i], true
}

// HasTag reports whether any clause of the statement has the given tag (e.g. ":checkpoint").
func (s Statement) HasTag(tag string) bool {
	for _, c := range s.Clauses {
		for _, q := range c.Qualifiers {
			if q.Kind == ':' && q.Raw == tag {
				return true
			}
		}
	}
	return false
}

func normalizeLine(raw string) (string, bool, error) {
	trimmed := strings.Trim(raw, " \t")
	if trimmed == "" || strings.HasPrefix(trimmed, "%") {
		return "", false, nil
	}
	var b strings.Builder
	b.Grow(len(trimmed))
	inStr := false
	escaped := false
	prevSpace := false
	for i := 0; i < len(trimmed); i++ {
		ch := trimmed[i]
		if inStr {
			b.WriteByte(ch)
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inStr = false
			}
			continue
		}
		if ch == '"' {
			inStr = true
			prevSpace = false
			b.WriteByte(ch)
			continue
		}
		if ch == ' ' || ch == '\t' {
			if !prevSpace {
				b.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		prevSpace = false
		b.WriteByte(ch)
	}
	if inStr {
		return "", false, fmt.Errorf("unterminated string")
	}
	return b.String(), true, nil
}

func parseHeader(doc *Document, line string) error {
	parts := strings.Split(line, " ")
	if !strings.HasPrefix(parts[0], "@stela/") {
		return fmt.Errorf("stela: missing @stela/<ver> header")
	}
	verStr := strings.TrimPrefix(parts[0], "@stela/")
	ver, err := strconv.Atoi(verStr)
	if !allDigits(verStr) || err != nil || ver != 1 {
		return fmt.Errorf("stela: unsupported version %q", verStr)
	}
	doc.Version = ver
	for _, tok := range parts[1:] {
		if !strings.HasPrefix(tok, "$dom:") {
			return fmt.Errorf("stela: invalid header import %q", tok)
		}
		rest := strings.TrimPrefix(tok, "$dom:")
		name, vStr, ok := strings.Cut(rest, "@")
		if !ok || !isIdent(name) {
			return fmt.Errorf("stela: invalid domain import %q", tok)
		}
		dv, err := strconv.Atoi(vStr)
		if !allDigits(vStr) || err != nil || dv < 0 {
			return fmt.Errorf("stela: invalid domain version %q", tok)
		}
		doc.Imports = append(doc.Imports, DomainImport{Name: name, Version: dv})
	}
	return nil
}

func parseDef(doc *Document, line string) error {
	rest := strings.TrimPrefix(line, "$def ")
	name, target, ok := strings.Cut(rest, "=")
	if !ok || !isIdent(name) || isReservedLiteral(name) || target == "" || strings.Contains(target, " ") {
		return fmt.Errorf("stela: invalid $def %q", line)
	}
	if _, exists := doc.Aliases[name]; exists {
		return fmt.Errorf("stela: duplicate $def %q", name)
	}
	isURI := strings.Contains(target, ":")
	if isURI {
		if err := validateURI(target); err != nil {
			return fmt.Errorf("stela: invalid $def URI %q: %w", target, err)
		}
	} else if !isPath(target) {
		return fmt.Errorf("stela: invalid $def path %q", target)
	}
	doc.Aliases[name] = AliasTarget{Raw: target, IsURI: isURI}
	return nil
}

func parseUse(doc *Document, line string) (string, error) {
	rest := strings.TrimPrefix(line, "$use ")
	handle, uri, ok := strings.Cut(rest, "=")
	if !ok || !isHandle(handle) || uri == "" || strings.Contains(uri, " ") {
		return "", fmt.Errorf("stela: invalid $use %q", line)
	}
	if err := validateURI(uri); err != nil {
		return "", fmt.Errorf("stela: invalid $use URI %q: %w", uri, err)
	}
	if _, exists := doc.Uses[handle]; exists {
		return "", fmt.Errorf("stela: duplicate $use %s", handle)
	}
	doc.Uses[handle] = uri
	return handle, nil
}

func parseTbl(doc *Document, line string) error {
	rest := strings.TrimPrefix(line, "$tbl ")
	open := strings.IndexByte(rest, '(')
	if open <= 0 || !strings.HasSuffix(rest, ")") {
		return fmt.Errorf("stela: invalid $tbl %q", line)
	}
	name := rest[:open]
	if !isIdent(name) || isReservedLiteral(name) {
		return fmt.Errorf("stela: invalid $tbl name %q", name)
	}
	if _, exists := doc.Tables[name]; exists {
		return fmt.Errorf("stela: duplicate $tbl %q", name)
	}
	inner := rest[open+1 : len(rest)-1]
	if inner == "" {
		return fmt.Errorf("stela: $tbl %q requires at least one column", name)
	}
	rawCols := strings.Split(inner, ",")
	cols := make([]string, 0, len(rawCols))
	seen := make(map[string]bool)
	for i, rc := range rawCols {
		c := rc
		if i > 0 {
			c = strings.TrimPrefix(rc, " ")
		}
		if !isIdent(c) {
			return fmt.Errorf("stela: invalid $tbl column %q", c)
		}
		if seen[c] {
			return fmt.Errorf("stela: duplicate $tbl column %q", c)
		}
		seen[c] = true
		cols = append(cols, c)
	}
	doc.Tables[name] = cols
	return nil
}

func validateDirectives(doc *Document) error {
	for name := range doc.Tables {
		if _, collision := doc.Aliases[name]; collision {
			return fmt.Errorf("stela: $tbl %q collides with $def", name)
		}
	}
	// Detect $def alias cycles.
	for name := range doc.Aliases {
		if _, _, err := expandPathAlias(doc, name); err != nil {
			return err
		}
	}
	return nil
}

func parseCtx(line string) ([]Qualifier, error) {
	if line == "$ctx" {
		return nil, nil
	}
	p := newParser(strings.TrimPrefix(line, "$ctx "))
	qs, err := p.parseQualifiers()
	if err != nil {
		return nil, err
	}
	if !p.eof() {
		return nil, fmt.Errorf("stela: trailing input in $ctx: %q", p.rest())
	}
	return qs, nil
}

func parseStatement(doc *Document, line string, activeCtx []Qualifier, knownHandles map[string]bool) (Statement, error) {
	p := newParser(line)
	handle, err := p.readHandle()
	if err != nil {
		return Statement{}, err
	}
	if knownHandles[handle] {
		return Statement{}, fmt.Errorf("stela: duplicate handle %s", handle)
	}
	if !p.consume(' ') {
		return Statement{}, fmt.Errorf("stela: expected space after handle %s", handle)
	}
	// Statement label is in scope in own clauses and subsequent statements.
	knownHandles[handle] = true

	clauses, err := p.parseClauseList(doc, knownHandles, true)
	if err != nil {
		delete(knownHandles, handle)
		return Statement{}, err
	}
	if !p.eof() {
		delete(knownHandles, handle)
		return Statement{}, fmt.Errorf("stela: trailing input in %s: %q", handle, p.rest())
	}

	canon, err := canonicalizeClauses(doc, clauses, activeCtx, knownHandles, true)
	if err != nil {
		delete(knownHandles, handle)
		return Statement{}, err
	}

	isFieldMap, err := validateStatementSemantics(doc, handle, clauses)
	if err != nil {
		delete(knownHandles, handle)
		return Statement{}, err
	}

	// Merge activeCtx onto stored clauses as well so callers inspecting Clause.Qualifiers see effective qualifiers.
	for i := range clauses {
		clauses[i].Qualifiers = mergeQualifiers(clauses[i].Qualifiers, activeCtx)
	}

	return Statement{
		Handle:     handle,
		Clauses:    clauses,
		Canonical:  canon,
		Digest:     sha256.Sum256([]byte(canon)),
		IsFieldMap: isFieldMap,
	}, nil
}

func validateStatementSemantics(doc *Document, handle string, clauses []Clause) (bool, error) {
	hasTopAssign := false
	deltaCount := 0
	fieldKeys := make(map[string]bool)

	recordFieldKey := func(rawPath string) error {
		ep, isURI, err := expandPathAlias(doc, rawPath)
		if err != nil {
			return err
		}
		if isURI {
			return fmt.Errorf("stela: URI alias %q cannot be field-map key", rawPath)
		}
		if fieldKeys[ep] {
			return fmt.Errorf("stela: duplicate field-map key %q", ep)
		}
		fieldKeys[ep] = true
		return nil
	}

	for _, c := range clauses {
		switch c.Sigil {
		case "!":
			if len(c.Exprs) == 1 && c.Exprs[0].Kind == ExprAssign {
				hasTopAssign = true
				if err := recordFieldKey(c.Exprs[0].Path); err != nil {
					return false, err
				}
			}
		case "~":
			deltaCount++
			if deltaCount > 1 {
				return false, fmt.Errorf("stela: multiple delta clauses in one statement")
			}
			if strings.HasPrefix(c.Ref, "#") {
				if c.Ref == handle {
					return false, fmt.Errorf("stela: delta cannot target its own statement %s", handle)
				}
				if target, ok := doc.StatementByHandle(c.Ref); ok && !target.IsFieldMap {
					return false, fmt.Errorf("stela: delta target %s is not a field-map statement", c.Ref)
				}
			}
			for _, e := range c.Exprs {
				if err := recordFieldKey(e.Path); err != nil {
					return false, err
				}
			}
		}
	}
	if hasTopAssign && deltaCount > 0 {
		return false, fmt.Errorf("stela: cannot mix top-level assertion assignments and delta clause")
	}
	return hasTopAssign || deltaCount == 1, nil
}

// --- Parser ---

type parser struct {
	s     string
	i     int
	depth int
}

func newParser(s string) *parser { return &parser{s: s} }
func (p *parser) eof() bool      { return p.i >= len(p.s) }
func (p *parser) peek() byte     { return p.s[p.i] }
func (p *parser) rest() string   { return p.s[p.i:] }

func (p *parser) consume(b byte) bool {
	if !p.eof() && p.s[p.i] == b {
		p.i++
		return true
	}
	return false
}

func (p *parser) consumeStr(str string) bool {
	if strings.HasPrefix(p.s[p.i:], str) {
		p.i += len(str)
		return true
	}
	return false
}

func (p *parser) skipOptSpace() {
	p.consume(' ')
}

func (p *parser) parseClauseList(doc *Document, knownHandles map[string]bool, checkHandles bool) ([]Clause, error) {
	var clauses []Clause
	for {
		c, err := p.parseClause(doc, knownHandles, checkHandles)
		if err != nil {
			return nil, err
		}
		clauses = append(clauses, c)
		if p.consumeStr("; ") {
			continue
		}
		break
	}
	return clauses, nil
}

func (p *parser) parseClause(doc *Document, knownHandles map[string]bool, checkHandles bool) (Clause, error) {
	if p.eof() {
		return Clause{}, fmt.Errorf("stela: expected clause sigil")
	}
	sigil := p.s[p.i : p.i+1]
	switch sigil {
	case "!", "?", ">", "+", "-", "~":
		p.i++
	default:
		return Clause{}, fmt.Errorf("stela: invalid sigil %q", sigil)
	}
	if !p.consume(' ') {
		return Clause{}, fmt.Errorf("stela: expected space after sigil %s", sigil)
	}

	c := Clause{Sigil: sigil}
	switch sigil {
	case "!", "?", ">":
		expr, err := p.parseExpr(doc, knownHandles, checkHandles)
		if err != nil {
			return Clause{}, err
		}
		c.Exprs = []Expr{expr}
	case "+", "-":
		ref, err := p.readRef(knownHandles, checkHandles)
		if err != nil {
			return Clause{}, err
		}
		c.Ref = ref
		for p.peekNextIsExpr() {
			p.consume(' ')
			expr, err := p.parseExpr(doc, knownHandles, checkHandles)
			if err != nil {
				return Clause{}, err
			}
			c.Exprs = append(c.Exprs, expr)
		}
	case "~":
		ref, err := p.readRef(knownHandles, checkHandles)
		if err != nil {
			return Clause{}, err
		}
		c.Ref = ref
		for p.peekNextIsExpr() {
			p.consume(' ')
			expr, err := p.parseExpr(doc, knownHandles, checkHandles)
			if err != nil {
				return Clause{}, err
			}
			if expr.Kind != ExprAssign {
				return Clause{}, fmt.Errorf("stela: delta clause requires assignments")
			}
			c.Exprs = append(c.Exprs, expr)
		}
		if len(c.Exprs) == 0 {
			return Clause{}, fmt.Errorf("stela: delta clause requires at least one assignment")
		}
	}

	if !p.eof() && p.peek() == ' ' {
		p.i++
		if p.eof() || p.peek() == ';' {
			return Clause{}, fmt.Errorf("stela: expected qualifier")
		}
		qs, err := p.parseQualifiers()
		if err != nil {
			return Clause{}, err
		}
		c.Qualifiers = qs
	}

	return c, nil
}

func (p *parser) peekNextIsExpr() bool {
	if p.i+1 >= len(p.s) || p.s[p.i] != ' ' {
		return false
	}
	next := p.s[p.i+1]
	return next != '@' && next != '^' && next != '*' && next != ':' && next != ';'
}

func (p *parser) parseQualifiers() ([]Qualifier, error) {
	var qs []Qualifier
	seenConf := false
	seenVal := false
	for !p.eof() && p.peek() != ';' {
		q, err := p.readQualifier()
		if err != nil {
			return nil, err
		}
		switch q.Kind {
		case '*':
			if seenConf {
				return nil, fmt.Errorf("stela: multiple confidence qualifiers")
			}
			seenConf = true
		case '^':
			if seenVal {
				return nil, fmt.Errorf("stela: multiple validity qualifiers")
			}
			seenVal = true
		}
		qs = append(qs, q)
		if !p.eof() && p.peek() == ' ' {
			p.i++
			if p.eof() || p.peek() == ';' {
				return nil, fmt.Errorf("stela: expected qualifier")
			}
			continue
		}
		break
	}
	return qs, nil
}

func (p *parser) readQualifier() (Qualifier, error) {
	if p.eof() {
		return Qualifier{}, fmt.Errorf("stela: expected qualifier")
	}
	kind := p.peek()
	start := p.i
	switch kind {
	case '@':
		// Read until space or "; "
		for !p.eof() && p.peek() != ' ' && !strings.HasPrefix(p.s[p.i:], "; ") {
			p.i++
		}
		raw := p.s[start:p.i]
		scheme, id, ok := strings.Cut(raw[1:], ":")
		if !ok || !isIdent(scheme) || id == "" {
			return Qualifier{}, fmt.Errorf("stela: invalid provenance %q", raw)
		}
		if scheme == "url" {
			for j := 0; j < len(id); j++ {
				if id[j] < 0x21 || id[j] > 0x7E {
					return Qualifier{}, fmt.Errorf("stela: invalid @url provenance %q", raw)
				}
			}
			if err := validateURI(id); err != nil {
				return Qualifier{}, fmt.Errorf("stela: invalid @url provenance %q: %w", raw, err)
			}
		} else {
			for j := 0; j < len(id); j++ {
				if !isProvChar(id[j]) {
					return Qualifier{}, fmt.Errorf("stela: invalid provenance id %q", raw)
				}
			}
		}
		return Qualifier{Kind: '@', Raw: raw, Value: raw[1:]}, nil
	case '*':
		for !p.eof() && p.peek() != ' ' && p.peek() != ';' {
			p.i++
		}
		raw := p.s[start:p.i]
		numStr := raw[1:]
		if !isConfNum(numStr) {
			return Qualifier{}, fmt.Errorf("stela: invalid confidence %q", raw)
		}
		return Qualifier{Kind: '*', Raw: raw, Value: numStr}, nil
	case '^':
		for !p.eof() && p.peek() != ' ' && p.peek() != ';' {
			p.i++
		}
		raw := p.s[start:p.i]
		val := raw[1:]
		if !isValidity(val) {
			return Qualifier{}, fmt.Errorf("stela: invalid validity %q", raw)
		}
		return Qualifier{Kind: '^', Raw: raw, Value: val}, nil
	case ':':
		for !p.eof() && p.peek() != ' ' && p.peek() != ';' {
			p.i++
		}
		raw := p.s[start:p.i]
		if !isIdent(raw[1:]) {
			return Qualifier{}, fmt.Errorf("stela: invalid tag %q", raw)
		}
		return Qualifier{Kind: ':', Raw: raw, Value: raw[1:]}, nil
	default:
		return Qualifier{}, fmt.Errorf("stela: unexpected qualifier start %q", p.rest())
	}
}

func (p *parser) parseExpr(doc *Document, knownHandles map[string]bool, checkHandles bool) (Expr, error) {
	save := p.i
	if path, ok := p.tryReadPath(knownHandles, checkHandles); ok && !isReservedLiteral(path) {
		if p.consume('=') {
			val, err := p.parseValue(doc, knownHandles, checkHandles)
			if err != nil {
				return Expr{}, err
			}
			return Expr{Kind: ExprAssign, Path: path, Value: val}, nil
		}
		if p.consumeStr("->") {
			val, err := p.parseValue(doc, knownHandles, checkHandles)
			if err != nil {
				return Expr{}, err
			}
			return Expr{Kind: ExprTransition, Path: path, Value: val}, nil
		}
	}
	p.i = save
	val, err := p.parseValue(doc, knownHandles, checkHandles)
	if err != nil {
		return Expr{}, err
	}
	return Expr{Kind: ExprValue, Value: val}, nil
}

func (p *parser) parseValue(doc *Document, knownHandles map[string]bool, checkHandles bool) (Value, error) {
	if p.eof() {
		return Value{}, fmt.Errorf("stela: expected value")
	}
	const maxValueDepth = 128
	if p.depth >= maxValueDepth {
		return Value{}, fmt.Errorf("stela: value nesting exceeds %d levels", maxValueDepth)
	}
	p.depth++
	defer func() { p.depth-- }()
	switch p.peek() {
	case '"':
		raw, err := p.readJSONString()
		if err != nil {
			return Value{}, err
		}
		return Value{Kind: ValString, Raw: raw}, nil
	case '[':
		return p.readList(doc, knownHandles, checkHandles)
	case '{':
		return p.readMap(doc, knownHandles, checkHandles)
	case '-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9':
		return p.readNumberOrQuantity()
	default:
		save := p.i
		path, ok := p.tryReadPath(knownHandles, checkHandles)
		if !ok {
			p.i = save
			return Value{}, fmt.Errorf("stela: invalid value at %q", p.rest())
		}
		if !strings.ContainsAny(path, ".#~") {
			switch path {
			case "true":
				return Value{Kind: ValBool, Raw: "true", Bool: true}, nil
			case "false":
				return Value{Kind: ValBool, Raw: "false", Bool: false}, nil
			case "null":
				return Value{Kind: ValNull, Raw: "null"}, nil
			}
			if !p.eof() && p.peek() == '[' {
				return p.readTable(doc, path, knownHandles, checkHandles)
			}
		}
		if !p.eof() && p.peek() == '(' {
			return p.readCall(doc, path, knownHandles, checkHandles)
		}
		return Value{Kind: ValPath, Raw: path}, nil
	}
}

func (p *parser) readJSONString() (string, error) {
	start := p.i
	if !p.consume('"') {
		return "", fmt.Errorf("stela: expected '\"'")
	}
	escaped := false
	for !p.eof() {
		ch := p.s[p.i]
		p.i++
		if escaped {
			escaped = false
			continue
		}
		if ch == '\\' {
			escaped = true
			continue
		}
		if ch == '"' {
			raw := p.s[start:p.i]
			var decoded string
			if err := json.Unmarshal([]byte(raw), &decoded); err != nil {
				return "", fmt.Errorf("stela: invalid JSON string %s: %w", raw, err)
			}
			// Reject lone surrogates (json.Unmarshal replaces them with U+FFFD if raw had \uD800..\uDFFF).
			if containsLoneSurrogateEscape(raw) {
				return "", fmt.Errorf("stela: lone surrogate in JSON string")
			}
			return raw, nil
		}
	}
	return "", fmt.Errorf("stela: unterminated string")
}

func containsLoneSurrogateEscape(raw string) bool {
	for i := 1; i+5 < len(raw)-1; i++ {
		if raw[i] == '\\' {
			if raw[i+1] == 'u' {
				v, err := strconv.ParseUint(raw[i+2:i+6], 16, 16)
				if err == nil {
					if v >= 0xD800 && v <= 0xDBFF {
						// Must be followed by \uDC00..\uDFFF
						if i+11 < len(raw)-1 && raw[i+6] == '\\' && raw[i+7] == 'u' {
							v2, err2 := strconv.ParseUint(raw[i+8:i+12], 16, 16)
							if err2 == nil && v2 >= 0xDC00 && v2 <= 0xDFFF {
								i += 11
								continue
							}
						}
						return true
					}
					if v >= 0xDC00 && v <= 0xDFFF {
						return true
					}
				}
			}
			i++
		}
	}
	return false
}

func (p *parser) readNumberOrQuantity() (Value, error) {
	start := p.i
	p.consume('-')
	if p.eof() {
		return Value{}, fmt.Errorf("stela: invalid number")
	}
	if p.peek() == '0' {
		p.i++
	} else if isDigit(p.peek()) {
		for !p.eof() && isDigit(p.peek()) {
			p.i++
		}
	} else {
		return Value{}, fmt.Errorf("stela: invalid number at %q", p.rest())
	}
	if !p.eof() && p.peek() == '.' {
		p.i++
		if p.eof() || !isDigit(p.peek()) {
			return Value{}, fmt.Errorf("stela: invalid fractional number")
		}
		for !p.eof() && isDigit(p.peek()) {
			p.i++
		}
	}
	if !p.eof() && (p.peek() == 'e' || p.peek() == 'E') {
		save := p.i
		p.i++
		if !p.eof() && (p.peek() == '+' || p.peek() == '-') {
			p.i++
		}
		if !p.eof() && isDigit(p.peek()) {
			for !p.eof() && isDigit(p.peek()) {
				p.i++
			}
		} else {
			p.i = save
		}
	}
	numRaw := p.s[start:p.i]
	unitStart := p.i
	for !p.eof() && isUnitChar(p.peek()) {
		p.i++
	}
	if p.i > unitStart {
		unit := p.s[unitStart:p.i]
		return Value{Kind: ValQuantity, Raw: numRaw + unit, Unit: unit}, nil
	}
	return Value{Kind: ValNumber, Raw: numRaw}, nil
}

func (p *parser) readList(doc *Document, knownHandles map[string]bool, checkHandles bool) (Value, error) {
	p.i++ // '['
	var items []Value
	if !p.consume(']') {
		for {
			v, err := p.parseValue(doc, knownHandles, checkHandles)
			if err != nil {
				return Value{}, err
			}
			items = append(items, v)
			if p.consume(',') {
				p.skipOptSpace()
				continue
			}
			if !p.consume(']') {
				return Value{}, fmt.Errorf("stela: expected ',' or ']' in list at %q", p.rest())
			}
			break
		}
	}
	return Value{Kind: ValList, List: items}, nil
}

func (p *parser) readMap(doc *Document, knownHandles map[string]bool, checkHandles bool) (Value, error) {
	p.i++ // '{'
	var entries []MapEntry
	seen := make(map[string]bool)
	if !p.consume('}') {
		for {
			key, ok := p.readIdent()
			if !ok {
				return Value{}, fmt.Errorf("stela: expected map key at %q", p.rest())
			}
			if seen[key] {
				return Value{}, fmt.Errorf("stela: duplicate map key %q", key)
			}
			seen[key] = true
			if !p.consume(':') {
				return Value{}, fmt.Errorf("stela: expected ':' after map key %q", key)
			}
			val, err := p.parseValue(doc, knownHandles, checkHandles)
			if err != nil {
				return Value{}, err
			}
			entries = append(entries, MapEntry{Key: key, Value: val})
			if p.consume(',') {
				p.skipOptSpace()
				continue
			}
			if !p.consume('}') {
				return Value{}, fmt.Errorf("stela: expected ',' or '}' in map at %q", p.rest())
			}
			break
		}
	}
	return Value{Kind: ValMap, Map: entries}, nil
}

func (p *parser) readTable(doc *Document, name string, knownHandles map[string]bool, checkHandles bool) (Value, error) {
	cols, ok := doc.Tables[name]
	if !ok {
		return Value{}, fmt.Errorf("stela: undeclared table %q", name)
	}
	p.i++ // '['
	var rows [][]Value
	if !p.consume(']') {
		for {
			var row []Value
			for {
				v, err := p.parseValue(doc, knownHandles, checkHandles)
				if err != nil {
					return Value{}, err
				}
				row = append(row, v)
				if p.consume(',') {
					p.skipOptSpace()
					continue
				}
				break
			}
			if len(row) != len(cols) {
				return Value{}, fmt.Errorf("stela: table %q row has %d cols, expected %d", name, len(row), len(cols))
			}
			rows = append(rows, row)
			beforeSeparator := p.i
			p.skipOptSpace()
			if p.consume('|') {
				p.skipOptSpace()
				continue
			}
			p.i = beforeSeparator
			if !p.consume(']') {
				return Value{}, fmt.Errorf("stela: expected '|' or ']' in table %q at %q", name, p.rest())
			}
			break
		}
	}
	return Value{Kind: ValTable, TableName: name, Rows: rows}, nil
}

func (p *parser) readCall(doc *Document, path string, knownHandles map[string]bool, checkHandles bool) (Value, error) {
	p.i++ // '('
	var args []Expr
	if !p.consume(')') {
		for {
			arg, err := p.parseExpr(doc, knownHandles, checkHandles)
			if err != nil {
				return Value{}, err
			}
			args = append(args, arg)
			if p.consume(',') {
				p.skipOptSpace()
				continue
			}
			if !p.consume(')') {
				return Value{}, fmt.Errorf("stela: expected ',' or ')' in call %s at %q", path, p.rest())
			}
			break
		}
	}
	return Value{Kind: ValCall, CallPath: path, CallArgs: args}, nil
}

func (p *parser) readHandle() (string, error) {
	if p.eof() || p.peek() != '#' {
		return "", fmt.Errorf("stela: expected '#' handle at %q", p.rest())
	}
	start := p.i
	p.i++
	for !p.eof() && isHandleTailChar(p.peek()) {
		if strings.HasPrefix(p.rest(), "->") {
			break
		}
		p.i++
	}
	h := p.s[start:p.i]
	if !isHandle(h) {
		return "", fmt.Errorf("stela: invalid handle %q", h)
	}
	return h, nil
}

func (p *parser) readRef(knownHandles map[string]bool, checkHandles bool) (string, error) {
	if p.eof() {
		return "", fmt.Errorf("stela: expected ref")
	}
	if p.peek() == '#' {
		h, err := p.readHandle()
		if err != nil {
			return "", err
		}
		if checkHandles && !knownHandles[h] {
			return "", fmt.Errorf("stela: forward or unknown handle reference %s", h)
		}
		return h, nil
	}
	if p.peek() == '~' {
		start := p.i
		p.i++
		for !p.eof() && isLHex(p.peek()) {
			p.i++
		}
		ref := p.s[start:p.i]
		if !isShortHash(ref[1:]) {
			return "", fmt.Errorf("stela: invalid short hash %q", ref)
		}
		return ref, nil
	}
	return "", fmt.Errorf("stela: expected ref at %q", p.rest())
}

func (p *parser) tryReadPath(knownHandles map[string]bool, checkHandles bool) (string, bool) {
	if p.eof() {
		return "", false
	}
	save := p.i
	var head string
	switch p.peek() {
	case '#', '~':
		r, err := p.readRef(knownHandles, checkHandles)
		if err != nil {
			p.i = save
			return "", false
		}
		head = r
	default:
		id, ok := p.readIdent()
		if !ok {
			p.i = save
			return "", false
		}
		head = id
	}
	var b strings.Builder
	b.WriteString(head)
	for p.consume('.') {
		seg, ok := p.readIdent()
		if !ok {
			p.i = save
			return "", false
		}
		b.WriteByte('.')
		b.WriteString(seg)
	}
	return b.String(), true
}

func (p *parser) readIdent() (string, bool) {
	if p.eof() || !isIdentStart(p.peek()) {
		return "", false
	}
	start := p.i
	p.i++
	for !p.eof() && isIdentCont(p.peek()) {
		if p.peek() == '-' && p.i+1 < len(p.s) && p.s[p.i+1] == '>' {
			break
		}
		p.i++
	}
	return p.s[start:p.i], true
}

// --- Canonicalization ---

func canonicalizeClauses(doc *Document, clauses []Clause, activeCtx []Qualifier, knownHandles map[string]bool, checkHandles bool) (string, error) {
	parts := make([]string, len(clauses))
	for i, c := range clauses {
		s, err := canonicalizeClause(doc, c, activeCtx, knownHandles, checkHandles)
		if err != nil {
			return "", err
		}
		parts[i] = s
	}
	return strings.Join(parts, "; "), nil
}

func canonicalizeClause(doc *Document, c Clause, activeCtx []Qualifier, knownHandles map[string]bool, checkHandles bool) (string, error) {
	var b strings.Builder
	b.WriteString(c.Sigil)
	b.WriteByte(' ')
	switch c.Sigil {
	case "!", "?", ">":
		es, err := canonicalizeExpr(doc, c.Exprs[0], knownHandles, checkHandles)
		if err != nil {
			return "", err
		}
		b.WriteString(es)
	case "+", "-", "~":
		b.WriteString(c.Ref)
		for _, e := range c.Exprs {
			es, err := canonicalizeExpr(doc, e, knownHandles, checkHandles)
			if err != nil {
				return "", err
			}
			b.WriteByte(' ')
			b.WriteString(es)
		}
	}
	qs := mergeQualifiers(c.Qualifiers, activeCtx)
	for _, q := range qs {
		b.WriteByte(' ')
		b.WriteString(q.Raw)
	}
	return b.String(), nil
}

func validateExpandedPath(ep string, knownHandles map[string]bool, checkHandles bool) error {
	if isReservedLiteral(ep) {
		return fmt.Errorf("stela: alias expansion produced reserved literal %q", ep)
	}
	if checkHandles && strings.HasPrefix(ep, "#") {
		head, _, _ := strings.Cut(ep, ".")
		if !knownHandles[head] {
			return fmt.Errorf("stela: forward or unknown handle reference %s", head)
		}
	}
	return nil
}

func canonicalizeExpr(doc *Document, e Expr, knownHandles map[string]bool, checkHandles bool) (string, error) {
	switch e.Kind {
	case ExprAssign:
		ep, isURI, err := expandPathAlias(doc, e.Path)
		if err != nil {
			return "", err
		}
		if isURI {
			return "", fmt.Errorf("stela: URI alias %q cannot be assignment target", e.Path)
		}
		if err := validateExpandedPath(ep, knownHandles, checkHandles); err != nil {
			return "", err
		}
		vs, err := canonicalizeValue(doc, e.Value, knownHandles, checkHandles)
		if err != nil {
			return "", err
		}
		return ep + "=" + vs, nil
	case ExprTransition:
		ep, isURI, err := expandPathAlias(doc, e.Path)
		if err != nil {
			return "", err
		}
		if isURI {
			return "", fmt.Errorf("stela: URI alias %q cannot be transition target", e.Path)
		}
		if err := validateExpandedPath(ep, knownHandles, checkHandles); err != nil {
			return "", err
		}
		vs, err := canonicalizeValue(doc, e.Value, knownHandles, checkHandles)
		if err != nil {
			return "", err
		}
		return ep + "->" + vs, nil
	default:
		return canonicalizeValue(doc, e.Value, knownHandles, checkHandles)
	}
}

func canonicalizeValue(doc *Document, v Value, knownHandles map[string]bool, checkHandles bool) (string, error) {
	switch v.Kind {
	case ValString, ValNumber, ValQuantity, ValBool, ValNull:
		return v.Raw, nil
	case ValPath:
		ep, isURI, err := expandPathAlias(doc, v.Raw)
		if err != nil {
			return "", err
		}
		if isURI {
			return `"` + ep + `"`, nil
		}
		if err := validateExpandedPath(ep, knownHandles, checkHandles); err != nil {
			return "", err
		}
		return ep, nil
	case ValList:
		parts := make([]string, len(v.List))
		for i, item := range v.List {
			s, err := canonicalizeValue(doc, item, knownHandles, checkHandles)
			if err != nil {
				return "", err
			}
			parts[i] = s
		}
		return "[" + strings.Join(parts, ",") + "]", nil
	case ValMap:
		parts := make([]string, len(v.Map))
		for i, entry := range v.Map {
			s, err := canonicalizeValue(doc, entry.Value, knownHandles, checkHandles)
			if err != nil {
				return "", err
			}
			parts[i] = entry.Key + ":" + s
		}
		return "{" + strings.Join(parts, ",") + "}", nil
	case ValTable:
		cols := doc.Tables[v.TableName]
		if len(v.Rows) == 0 {
			return "[]", nil
		}
		rows := make([]string, len(v.Rows))
		for r, row := range v.Rows {
			entries := make([]string, len(cols))
			for c, col := range cols {
				s, err := canonicalizeValue(doc, row[c], knownHandles, checkHandles)
				if err != nil {
					return "", err
				}
				entries[c] = col + ":" + s
			}
			rows[r] = "{" + strings.Join(entries, ",") + "}"
		}
		return "[" + strings.Join(rows, ",") + "]", nil
	case ValCall:
		ep, isURI, err := expandPathAlias(doc, v.CallPath)
		if err != nil {
			return "", err
		}
		if isURI {
			return "", fmt.Errorf("stela: URI alias %q cannot be called", v.CallPath)
		}
		if err := validateExpandedPath(ep, knownHandles, checkHandles); err != nil {
			return "", err
		}
		args := make([]string, len(v.CallArgs))
		for i, a := range v.CallArgs {
			s, err := canonicalizeExpr(doc, a, knownHandles, checkHandles)
			if err != nil {
				return "", err
			}
			args[i] = s
		}
		return ep + "(" + strings.Join(args, ",") + ")", nil
	default:
		return "", fmt.Errorf("stela: unknown value kind")
	}
}

func expandPathAlias(doc *Document, path string) (string, bool, error) {
	if len(doc.Aliases) == 0 {
		return path, false, nil
	}
	cur := path
	visited := make(map[string]bool)
	for {
		head, rest, hasDot := strings.Cut(cur, ".")
		target, ok := doc.Aliases[head]
		if !ok {
			return cur, false, nil
		}
		if visited[head] {
			return "", false, fmt.Errorf("stela: cyclic $def alias %q", head)
		}
		visited[head] = true
		if target.IsURI {
			if hasDot {
				return "", false, fmt.Errorf("stela: URI alias %q cannot have dotted suffix", head)
			}
			return target.Raw, true, nil
		}
		if hasDot {
			cur = target.Raw + "." + rest
		} else {
			cur = target.Raw
		}
	}
}

func mergeQualifiers(explicit []Qualifier, defaults []Qualifier) []Qualifier {
	var provs, vals, confs, tags []Qualifier
	seenProv := make(map[string]bool)
	seenTag := make(map[string]bool)

	for _, q := range explicit {
		switch q.Kind {
		case '@':
			provs = append(provs, q)
			seenProv[q.Raw] = true
		case '^':
			vals = append(vals, q)
		case '*':
			confs = append(confs, q)
		case ':':
			tags = append(tags, q)
			seenTag[q.Raw] = true
		}
	}
	for _, q := range defaults {
		switch q.Kind {
		case '@':
			if !seenProv[q.Raw] {
				provs = append(provs, q)
				seenProv[q.Raw] = true
			}
		case '^':
			if len(vals) == 0 {
				vals = append(vals, q)
			}
		case '*':
			if len(confs) == 0 {
				confs = append(confs, q)
			}
		case ':':
			if !seenTag[q.Raw] {
				tags = append(tags, q)
				seenTag[q.Raw] = true
			}
		}
	}

	sort.Slice(provs, func(i, j int) bool { return provs[i].Raw < provs[j].Raw })
	sort.Slice(tags, func(i, j int) bool { return tags[i].Raw < tags[j].Raw })

	out := make([]Qualifier, 0, len(provs)+len(vals)+len(confs)+len(tags))
	out = append(out, provs...)
	out = append(out, vals...)
	out = append(out, confs...)
	out = append(out, tags...)
	return out
}

// --- Lexical helpers ---

func isAlpha(b byte) bool      { return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') }
func isDigit(b byte) bool      { return b >= '0' && b <= '9' }
func isLHex(b byte) bool       { return isDigit(b) || (b >= 'a' && b <= 'f') }
func isIdentStart(b byte) bool { return isAlpha(b) || b == '_' }
func isIdentCont(b byte) bool  { return isAlpha(b) || isDigit(b) || b == '_' || b == '-' }
func isHandleTailChar(b byte) bool {
	return isIdentCont(b)
}
func isUnitChar(b byte) bool { return isAlpha(b) || b == '%' || b == '/' }
func isProvChar(b byte) bool {
	return isAlpha(b) || isDigit(b) || b == '_' || b == '.' || b == '/' || b == ':' || b == '-'
}

func isReservedLiteral(s string) bool { return s == "true" || s == "false" || s == "null" }

func isIdent(s string) bool {
	if len(s) == 0 || !isIdentStart(s[0]) {
		return false
	}
	for i := 1; i < len(s); i++ {
		if !isIdentCont(s[i]) {
			return false
		}
	}
	return true
}

func isShortHash(s string) bool {
	if len(s) < 4 || len(s) > 16 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if !isLHex(s[i]) {
			return false
		}
	}
	return true
}

func isHandle(s string) bool {
	if len(s) < 2 || s[0] != '#' {
		return false
	}
	body := s[1:]
	allDigits := true
	for i := 0; i < len(body); i++ {
		if !isDigit(body[i]) {
			allDigits = false
			break
		}
	}
	return allDigits || isShortHash(body) || isIdent(body)
}

func isPath(s string) bool {
	segs := strings.Split(s, ".")
	if len(segs) == 0 {
		return false
	}
	first := segs[0]
	if !(isHandle(first) || (strings.HasPrefix(first, "~") && isShortHash(first[1:])) || isIdent(first)) {
		return false
	}
	for _, seg := range segs[1:] {
		if !isIdent(seg) {
			return false
		}
	}
	return true
}

func isConfNum(s string) bool {
	if s == "0" || s == "1" {
		return true
	}
	if strings.HasPrefix(s, "0.") && len(s) > 2 {
		for i := 2; i < len(s); i++ {
			if !isDigit(s[i]) {
				return false
			}
		}
		return true
	}
	if strings.HasPrefix(s, "1.") && len(s) > 2 {
		for i := 2; i < len(s); i++ {
			if s[i] != '0' {
				return false
			}
		}
		return true
	}
	return false
}

func isValidity(s string) bool {
	if before, after, hasRange := strings.Cut(s, ".."); hasRange {
		if !isISOTime(before) {
			return false
		}
		return after == "" || isISOTime(after)
	}
	return isISOTime(s)
}

func isISOTime(s string) bool {
	// YYYY-MM-DD[THH:MM[:SS](Z|±HH:MM)]
	if len(s) < 10 || s[4] != '-' || s[7] != '-' {
		return false
	}
	if _, err := time.Parse(time.DateOnly, s[:10]); err != nil {
		return false
	}
	if len(s) == 10 {
		return true
	}
	if s[10] != 'T' || len(s) < 17 || s[13] != ':' || !allDigits(s[11:13]) || !allDigits(s[14:16]) {
		return false
	}
	if s[11:13] > "23" || s[14:16] > "59" {
		return false
	}
	rest := s[16:]
	if strings.HasPrefix(rest, ":") {
		if len(rest) < 4 || !allDigits(rest[1:3]) || rest[1:3] > "60" {
			return false
		}
		rest = rest[3:]
	}
	if rest == "Z" {
		return true
	}
	if len(rest) == 6 && (rest[0] == '+' || rest[0] == '-') && rest[3] == ':' && allDigits(rest[1:3]) && allDigits(rest[4:6]) {
		return rest[1:3] <= "23" && rest[4:6] <= "59"
	}
	return false
}

func allDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		if !isDigit(s[i]) {
			return false
		}
	}
	return len(s) > 0
}

func validateURI(raw string) error {
	_, err := wire.ParseURI(raw)
	return err
}

// DigestHex returns the lowercase hex representation of a 32-byte digest.
func DigestHex(d [32]byte) string {
	return hex.EncodeToString(d[:])
}
