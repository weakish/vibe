package twstela

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"vapela-cli/internal/storage"
	"vapela-cli/internal/wire"
	"vapela-cli/stela"
)

// KeyDescriptor matches TWSTELA.stela #fd_keys.
type KeyDescriptor struct {
	ID  string
	Alg string
	Pub string // "hex:..." or "base64url:..."
}

// ProfileConfig defines the initial #profile statement for a new feed.
type ProfileConfig struct {
	Nick    string
	Keys    []KeyDescriptor
	EncKeys []KeyDescriptor
	Inbox   string
	Follows []string
}

type checkpointRecord struct {
	header  CheckpointHeader
	sig     string
	handles []string
	digests [][32]byte
}

// FeedStore manages an append-only TWSTELA v1 feed file with optional Tier 1 checkpoints.
type FeedStore struct {
	mu          sync.RWMutex
	path        string
	raw         []byte
	etag        string
	doc         *stela.Document
	signer      Signer
	checkpoints []checkpointRecord
	lastCPIdx   int // index in doc.Statements of last checkpoint, or -1
	writeErr    error
}

// OpenFeed loads an existing feed file or initializes a new one with #profile.
func OpenFeed(path string, profile ProfileConfig, signer Signer) (*FeedStore, error) {
	fs := &FeedStore{
		path:      path,
		signer:    signer,
		lastCPIdx: -1,
	}

	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		raw = []byte(buildInitialFeed(profile, time.Now().UTC()))
		if err := fs.loadBytes(raw); err != nil {
			return nil, err
		}
		if err := storage.WriteNew(path, raw, 0o644); err != nil {
			return nil, fmt.Errorf("twstela: write initial feed: %w", err)
		}
		return fs, nil
	} else if err != nil {
		return nil, fmt.Errorf("twstela: read feed: %w", err)
	}

	if err := fs.loadBytes(raw); err != nil {
		return nil, err
	}
	return fs, nil
}

func (f *FeedStore) loadBytes(raw []byte) error {
	if len(raw) == 0 || raw[len(raw)-1] != '\n' {
		return fmt.Errorf("twstela: feed must end with LF")
	}
	doc, err := stela.Parse(string(raw))
	if err != nil {
		return fmt.Errorf("twstela: invalid feed document: %w", err)
	}
	cps, lastCPIdx, err := collectCheckpoints(doc, f.signer)
	if err != nil {
		return err
	}
	f.raw = append([]byte(nil), raw...)
	sum := sha256.Sum256(raw)
	f.etag = `"sha256:` + hex.EncodeToString(sum[:]) + `"`
	f.doc = doc
	f.checkpoints = cps
	f.lastCPIdx = lastCPIdx
	return nil
}

func collectCheckpoints(doc *stela.Document, signer Signer) ([]checkpointRecord, int, error) {
	var checkpoints []checkpointRecord
	lastCPIdx := -1
	batchStart := 0
	for i, s := range doc.Statements {
		if !s.HasTag(":checkpoint") {
			continue
		}
		hdr, first, last, sig, err := extractCheckpoint(s)
		if err != nil {
			return nil, -1, fmt.Errorf("twstela: invalid checkpoint %s: %w", s.Handle, err)
		}
		if err := validateCheckpointHeader(hdr); err != nil {
			return nil, -1, fmt.Errorf("twstela: invalid checkpoint %s: %w", s.Handle, err)
		}
		if len(checkpoints) == 0 {
			if hdr.Seq != 0 || hdr.PrevCP != nil {
				return nil, -1, fmt.Errorf("twstela: checkpoint %s must be seq=0 with null prev_cp", s.Handle)
			}
		} else {
			prev := checkpoints[len(checkpoints)-1].header
			if hdr.Seq <= prev.Seq || hdr.PrevCP == nil || *hdr.PrevCP != prev.Digest() {
				return nil, -1, fmt.Errorf("twstela: checkpoint %s breaks seq/prev_cp chain", s.Handle)
			}
		}
		var handles []string
		var digests [][32]byte
		for j := batchStart; j < i; j++ {
			handles = append(handles, doc.Statements[j].Handle)
			digests = append(digests, doc.Statements[j].Digest)
		}
		if len(handles) == 0 || hdr.Count != uint64(len(handles)) {
			return nil, -1, fmt.Errorf("twstela: checkpoint %s count mismatch", s.Handle)
		}
		if first != handles[0] || last != handles[len(handles)-1] {
			return nil, -1, fmt.Errorf("twstela: checkpoint %s first/last mismatch", s.Handle)
		}
		root, err := MerkleRoot(digests)
		if err != nil {
			return nil, -1, err
		}
		wantRoot := "sha256:" + hex.EncodeToString(root[:])
		if hdr.Root != wantRoot {
			return nil, -1, fmt.Errorf("twstela: checkpoint %s root mismatch", s.Handle)
		}
		if signer == nil || hdr.Alg != signer.Alg() || (wire.IsKeyID(hdr.Key) && hdr.Key != signer.KeyID()) {
			return nil, -1, fmt.Errorf("twstela: checkpoint %s uses an unauthorized signing key", s.Handle)
		}
		if err := verifyCheckpointSignature(hdr, sig, ed25519.PublicKey(signer.PublicKey())); err != nil {
			return nil, -1, fmt.Errorf("twstela: checkpoint %s: %w", s.Handle, err)
		}
		checkpoints = append(checkpoints, checkpointRecord{
			header:  hdr,
			sig:     sig,
			handles: handles,
			digests: digests,
		})
		lastCPIdx = i
		batchStart = i + 1
	}
	return checkpoints, lastCPIdx, nil
}

// Snapshot returns an immutable copy of the current uncoded feed bytes and its strong ETag.
func (f *FeedStore) Snapshot() ([]byte, string) {
	f.mu.RLock()
	defer f.mu.RUnlock()
	cp := make([]byte, len(f.raw))
	copy(cp, f.raw)
	return cp, f.etag
}

// ProfileInbox returns the inbox URL advertised in #profile, if present.
func (f *FeedStore) ProfileInbox() (string, error) {
	f.mu.RLock()
	defer f.mu.RUnlock()
	clauses, err := f.profileClausesLocked()
	if err != nil {
		return "", err
	}
	for _, clause := range clauses {
		if clause.Sigil != "!" {
			continue
		}
		expr := clause.Exprs[0]
		if expr.Kind != stela.ExprAssign || expr.Path != "feed.inbox" {
			continue
		}
		var inbox string
		if expr.Value.Kind != stela.ValString || json.Unmarshal([]byte(expr.Value.Raw), &inbox) != nil {
			return "", fmt.Errorf("twstela: #profile feed.inbox must be a string")
		}
		return inbox, nil
	}
	return "", nil
}

func (f *FeedStore) profileClausesLocked() ([]stela.Clause, error) {
	stmt, ok := f.doc.StatementByHandle("#profile")
	if !ok {
		return nil, nil
	}
	return stmt.ExpandedClauses()
}

// CheckProfileKeys checks that published bindings agree with the configured keys.
func (f *FeedStore) CheckProfileKeys(profile ProfileConfig) error {
	f.mu.RLock()
	defer f.mu.RUnlock()
	clauses, err := f.profileClausesLocked()
	if err != nil {
		return err
	}
	expected := map[string][]KeyDescriptor{
		"feed.keys":     profile.Keys,
		"feed.enc_keys": profile.EncKeys,
	}
	for _, clause := range clauses {
		if clause.Sigil != "!" {
			continue
		}
		expr := clause.Exprs[0]
		if want := expected[expr.Path]; expr.Kind == stela.ExprAssign && len(want) != 0 {
			if err := checkKeyDescriptors(expr.Value, want); err != nil {
				return fmt.Errorf("twstela: #profile %s: %w", expr.Path, err)
			}
		}
	}
	return nil
}

func checkKeyDescriptors(list stela.Value, expected []KeyDescriptor) error {
	if list.Kind != stela.ValList {
		return fmt.Errorf("key descriptors must be a list")
	}
	type binding struct {
		algorithm string
		publicKey []byte
	}
	published := make(map[string]binding, len(list.List))
	for _, item := range list.List {
		if item.Kind != stela.ValMap || len(item.Map) != 3 {
			return fmt.Errorf("invalid key descriptor")
		}
		fields := make(map[string]string, 3)
		for _, entry := range item.Map {
			var value string
			if entry.Value.Kind != stela.ValString || json.Unmarshal([]byte(entry.Value.Raw), &value) != nil {
				return fmt.Errorf("invalid key descriptor field %q", entry.Key)
			}
			fields[entry.Key] = value
		}
		id, alg, pub := fields["id"], fields["alg"], fields["pub"]
		if !wire.IsKeyID(id) || !wire.IsAlgorithmID(alg) {
			return fmt.Errorf("invalid key id or algorithm")
		}
		if _, duplicate := published[id]; duplicate {
			return fmt.Errorf("duplicate key id %q", id)
		}
		key, err := wire.DecodePublicKey(pub)
		if err != nil {
			return fmt.Errorf("invalid public key for %q: %w", id, err)
		}
		published[id] = binding{algorithm: alg, publicKey: key}
	}
	for _, want := range expected {
		got, ok := published[want.ID]
		if !ok || got.algorithm != want.Alg {
			return fmt.Errorf("published key %q does not match the configured algorithm", want.ID)
		}
		wantPub, err := wire.DecodePublicKey(want.Pub)
		if err != nil {
			return fmt.Errorf("invalid configured public key for %q: %w", want.ID, err)
		}
		if !bytes.Equal(got.publicKey, wantPub) {
			return fmt.Errorf("published key %q does not match the configured public key", want.ID)
		}
	}
	return nil
}

// Append validates and appends a single LF-terminated STELA statement line to the feed.
func (f *FeedStore) Append(line string) (stela.Statement, error) {
	line = strings.TrimRight(line, "\n")
	if line == "" || strings.ContainsAny(line, "\r\n") {
		return stela.Statement{}, fmt.Errorf("twstela: statement must be a single non-empty line")
	}
	if !strings.HasPrefix(strings.TrimLeft(line, " \t"), "#") {
		return stela.Statement{}, fmt.Errorf("twstela: appended line must be a statement starting with #handle")
	}

	f.mu.Lock()
	defer f.mu.Unlock()

	doc, err := f.appendLineLocked(line, false)
	if err != nil {
		return stela.Statement{}, err
	}
	return doc.Statements[len(doc.Statements)-1], nil
}

func (f *FeedStore) appendLineLocked(line string, allowCheckpoint bool) (*stela.Document, error) {
	if f.writeErr != nil {
		return nil, f.writeErr
	}
	candidate := make([]byte, 0, len(f.raw)+len(line)+1)
	candidate = append(candidate, f.raw...)
	candidate = append(candidate, line...)
	candidate = append(candidate, '\n')

	doc, err := stela.Parse(string(candidate))
	if err != nil {
		return nil, fmt.Errorf("twstela: reject invalid append: %w", err)
	}
	if len(doc.Statements) != len(f.doc.Statements)+1 {
		return nil, fmt.Errorf("twstela: expected exactly one new statement")
	}
	if !allowCheckpoint && doc.Statements[len(doc.Statements)-1].HasTag(":checkpoint") {
		return nil, fmt.Errorf("twstela: :checkpoint statements must be created via Checkpoint()")
	}
	cps, lastCPIdx, err := collectCheckpoints(doc, f.signer)
	if err != nil {
		return nil, err
	}

	fh, err := os.OpenFile(f.path, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		return nil, fmt.Errorf("twstela: open feed for append: %w", err)
	}
	info, err := fh.Stat()
	if err != nil {
		return nil, fmt.Errorf("twstela: stat feed: %w", errors.Join(err, fh.Close()))
	}
	size := int64(len(f.raw))
	if info.Size() != size {
		return nil, errors.Join(fmt.Errorf("twstela: feed length changed on disk"), fh.Close())
	}
	_, err = fh.Write(candidate[len(f.raw):])
	if err == nil {
		err = fh.Sync()
	}
	if err != nil {
		rollbackErr := fh.Truncate(size)
		if rollbackErr == nil {
			rollbackErr = fh.Sync()
		}
		if rollbackErr != nil {
			f.writeErr = fmt.Errorf("twstela: feed rollback failed; reopen after repairing the file: %w", rollbackErr)
		}
		return nil, fmt.Errorf("twstela: append feed: %w", errors.Join(err, f.writeErr, fh.Close()))
	}

	f.raw = candidate
	sum := sha256.Sum256(candidate)
	f.etag = `"sha256:` + hex.EncodeToString(sum[:]) + `"`
	f.doc = doc
	f.checkpoints = cps
	f.lastCPIdx = lastCPIdx
	if err := fh.Close(); err != nil {
		return nil, fmt.Errorf("twstela: close after syncing append: %w", err)
	}
	return doc, nil
}

// Checkpoint signs a Merkle batch checkpoint covering all statements since the previous checkpoint.
func (f *FeedStore) Checkpoint(now time.Time) (CheckpointHeader, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	if f.signer == nil {
		return CheckpointHeader{}, "", fmt.Errorf("twstela: signing not configured")
	}

	batch := f.doc.Statements[f.lastCPIdx+1:]
	if len(batch) == 0 {
		return CheckpointHeader{}, "", fmt.Errorf("twstela: no uncovered statements to checkpoint")
	}

	digests := make([][32]byte, len(batch))
	for i, s := range batch {
		digests[i] = s.Digest
	}
	root, err := MerkleRoot(digests)
	if err != nil {
		return CheckpointHeader{}, "", err
	}

	var seq uint64
	var prevCP *string
	if len(f.checkpoints) > 0 {
		last := f.checkpoints[len(f.checkpoints)-1]
		if last.header.Seq == math.MaxUint64 {
			return CheckpointHeader{}, "", fmt.Errorf("twstela: checkpoint sequence exhausted")
		}
		seq = last.header.Seq + 1
		d := last.header.Digest()
		prevCP = &d
	}

	hdr := CheckpointHeader{
		Seq:    seq,
		PrevCP: prevCP,
		Count:  uint64(len(batch)),
		Root:   "sha256:" + hex.EncodeToString(root[:]),
		TS:     now.UTC().Format("2006-01-02T15:04:05Z"),
		Alg:    f.signer.Alg(),
		Key:    f.signer.KeyID(),
	}
	sigBytes, err := f.signer.Sign(hdr.SignInput())
	if err != nil {
		return CheckpointHeader{}, "", fmt.Errorf("twstela: sign checkpoint: %w", err)
	}
	sigB64 := base64.RawURLEncoding.EncodeToString(sigBytes)

	prevLit := "null"
	if prevCP != nil {
		prevLit = mustJSONString(*prevCP)
	}
	handle := f.availableCheckpointHandle(seq)
	line := fmt.Sprintf(
		`%s ! cp={seq:%d, prev_cp:%s, count:%d, first:%s, last:%s, root:%s, ts:%s, alg:%s, key:%s, sig:%s} :checkpoint`,
		handle, seq, prevLit, hdr.Count, batch[0].Handle, batch[len(batch)-1].Handle,
		mustJSONString(hdr.Root), mustJSONString(hdr.TS), mustJSONString(hdr.Alg), mustJSONString(hdr.Key), mustJSONString(sigB64),
	)

	if _, err := f.appendLineLocked(line, true); err != nil {
		return CheckpointHeader{}, "", err
	}
	return hdr, sigB64, nil
}

func (f *FeedStore) availableCheckpointHandle(seq uint64) string {
	base := fmt.Sprintf("#cp%d", seq)
	handle := base
	for suffix := 1; ; suffix++ {
		_, statement := f.doc.StatementByHandle(handle)
		_, external := f.doc.Uses[handle]
		if !statement && !external {
			return handle
		}
		handle = fmt.Sprintf("%s-%d", base, suffix)
	}
}

// QuoteProof builds an offline single-statement quote proof for a checkpointed handle (e.g. "#1").
func (f *FeedStore) QuoteProof(handle string) (QuoteProof, error) {
	f.mu.RLock()
	defer f.mu.RUnlock()

	if !strings.HasPrefix(handle, "#") {
		handle = "#" + handle
	}
	stmt, ok := f.doc.StatementByHandle(handle)
	if !ok {
		return QuoteProof{}, fmt.Errorf("twstela: handle %s not found", handle)
	}
	for _, cp := range f.checkpoints {
		for idx, h := range cp.handles {
			if h == handle {
				rawPath, err := AuditPath(cp.digests, idx)
				if err != nil {
					return QuoteProof{}, err
				}
				hexPath := make([]string, len(rawPath))
				for i, p := range rawPath {
					hexPath[i] = hex.EncodeToString(p[:])
				}
				header := cp.header
				if header.PrevCP != nil {
					prev := *header.PrevCP
					header.PrevCP = &prev
				}
				return QuoteProof{
					CanonicalStmt: stmt.Canonical,
					Index:         uint64(idx),
					Path:          hexPath,
					CP:            header,
					Sig:           cp.sig,
				}, nil
			}
		}
	}
	return QuoteProof{}, fmt.Errorf("twstela: handle %s is not covered by a checkpoint yet", handle)
}

func buildInitialFeed(p ProfileConfig, now time.Time) string {
	var clauses []string
	if p.Nick != "" {
		clauses = append(clauses, fmt.Sprintf("! feed.nick=%s", mustJSONString(p.Nick)))
	}
	if len(p.Keys) > 0 {
		clauses = append(clauses, fmt.Sprintf("! feed.keys=%s", formatKeyDescriptors(p.Keys)))
	}
	if len(p.EncKeys) > 0 {
		clauses = append(clauses, fmt.Sprintf("! feed.enc_keys=%s", formatKeyDescriptors(p.EncKeys)))
	}
	if p.Inbox != "" {
		clauses = append(clauses, fmt.Sprintf("! feed.inbox=%s", mustJSONString(p.Inbox)))
	}
	if len(p.Follows) > 0 {
		items := make([]string, len(p.Follows))
		for i, u := range p.Follows {
			items[i] = mustJSONString(u)
		}
		clauses = append(clauses, fmt.Sprintf("! feed.follows=[%s]", strings.Join(items, ", ")))
	}
	if len(clauses) == 0 {
		clauses = append(clauses, `! feed.nick="agent"`)
	}
	ts := now.UTC().Format("2006-01-02T15:04:05Z")
	return fmt.Sprintf("@stela/1\n#profile %s ^%s\n", strings.Join(clauses, "; "), ts)
}

func formatKeyDescriptors(keys []KeyDescriptor) string {
	items := make([]string, len(keys))
	for i, k := range keys {
		items[i] = fmt.Sprintf("{id:%s, alg:%s, pub:%s}", mustJSONString(k.ID), mustJSONString(k.Alg), mustJSONString(k.Pub))
	}
	return "[" + strings.Join(items, ", ") + "]"
}

func mustJSONString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func extractCheckpoint(s stela.Statement) (CheckpointHeader, string, string, string, error) {
	clauses, err := s.ExpandedClauses()
	if err != nil {
		return CheckpointHeader{}, "", "", "", err
	}
	if len(clauses) != 1 || clauses[0].Sigil != "!" || len(clauses[0].Exprs) != 1 {
		return CheckpointHeader{}, "", "", "", fmt.Errorf("checkpoint must be a single assertion")
	}
	e := clauses[0].Exprs[0]
	if e.Kind != stela.ExprAssign || e.Path != "cp" || e.Value.Kind != stela.ValMap {
		return CheckpointHeader{}, "", "", "", fmt.Errorf("checkpoint must assign cp={...}")
	}
	var hdr CheckpointHeader
	var first, last, sig string
	seen := make(map[string]bool, len(e.Value.Map))
	unmarshalStr := func(v stela.Value, field string) (string, error) {
		if v.Kind != stela.ValString {
			return "", fmt.Errorf("field %s must be string", field)
		}
		var out string
		if err := json.Unmarshal([]byte(v.Raw), &out); err != nil {
			return "", fmt.Errorf("field %s: %w", field, err)
		}
		return out, nil
	}
	for _, m := range e.Value.Map {
		seen[m.Key] = true
		switch m.Key {
		case "seq":
			if m.Value.Kind != stela.ValNumber {
				return CheckpointHeader{}, "", "", "", fmt.Errorf("seq must be number")
			}
			v, err := strconv.ParseUint(m.Value.Raw, 10, 64)
			if err != nil {
				return CheckpointHeader{}, "", "", "", fmt.Errorf("invalid seq: %w", err)
			}
			hdr.Seq = v
		case "prev_cp":
			switch m.Value.Kind {
			case stela.ValNull:
				hdr.PrevCP = nil
			case stela.ValString:
				dec, err := unmarshalStr(m.Value, "prev_cp")
				if err != nil {
					return CheckpointHeader{}, "", "", "", err
				}
				hdr.PrevCP = &dec
			default:
				return CheckpointHeader{}, "", "", "", fmt.Errorf("prev_cp must be string or null")
			}
		case "count":
			if m.Value.Kind != stela.ValNumber {
				return CheckpointHeader{}, "", "", "", fmt.Errorf("count must be number")
			}
			v, err := strconv.ParseUint(m.Value.Raw, 10, 64)
			if err != nil {
				return CheckpointHeader{}, "", "", "", fmt.Errorf("invalid count: %w", err)
			}
			hdr.Count = v
		case "first":
			if m.Value.Kind != stela.ValPath || !strings.HasPrefix(m.Value.Raw, "#") {
				return CheckpointHeader{}, "", "", "", fmt.Errorf("first must be handle")
			}
			first = m.Value.Raw
		case "last":
			if m.Value.Kind != stela.ValPath || !strings.HasPrefix(m.Value.Raw, "#") {
				return CheckpointHeader{}, "", "", "", fmt.Errorf("last must be handle")
			}
			last = m.Value.Raw
		case "root":
			v, err := unmarshalStr(m.Value, "root")
			if err != nil {
				return CheckpointHeader{}, "", "", "", err
			}
			hdr.Root = v
		case "ts":
			v, err := unmarshalStr(m.Value, "ts")
			if err != nil {
				return CheckpointHeader{}, "", "", "", err
			}
			hdr.TS = v
		case "alg":
			v, err := unmarshalStr(m.Value, "alg")
			if err != nil {
				return CheckpointHeader{}, "", "", "", err
			}
			hdr.Alg = v
		case "key":
			v, err := unmarshalStr(m.Value, "key")
			if err != nil {
				return CheckpointHeader{}, "", "", "", err
			}
			hdr.Key = v
		case "sig":
			v, err := unmarshalStr(m.Value, "sig")
			if err != nil {
				return CheckpointHeader{}, "", "", "", err
			}
			sig = v
		default:
			return CheckpointHeader{}, "", "", "", fmt.Errorf("unexpected checkpoint field %q", m.Key)
		}
	}
	for _, req := range []string{"seq", "prev_cp", "count", "first", "last", "root", "ts", "alg", "key", "sig"} {
		if !seen[req] {
			return CheckpointHeader{}, "", "", "", fmt.Errorf("missing checkpoint field %q", req)
		}
	}
	return hdr, first, last, sig, nil
}
