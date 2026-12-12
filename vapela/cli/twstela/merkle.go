package twstela

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math/bits"
	"strconv"
	"strings"

	"vapela-cli/internal/wire"
	"vapela-cli/stela"
)

// Signer abstracts TWSTELA Tier 1 checkpoint signing (algorithm-agile).
type Signer interface {
	Alg() string
	KeyID() string
	PublicKey() []byte
	Sign(msg []byte) ([]byte, error)
}

// Ed25519Signer implements Signer using RFC 8032 Ed25519.
type Ed25519Signer struct {
	ID   string
	Priv ed25519.PrivateKey
}

func (s Ed25519Signer) Alg() string   { return "ed25519" }
func (s Ed25519Signer) KeyID() string { return s.ID }
func (s Ed25519Signer) PublicKey() []byte {
	if len(s.Priv) != ed25519.PrivateKeySize {
		return nil
	}
	return s.Priv.Public().(ed25519.PublicKey)
}

func (s Ed25519Signer) Sign(msg []byte) ([]byte, error) {
	if len(s.Priv) != ed25519.PrivateKeySize {
		return nil, fmt.Errorf("twstela: invalid ed25519 private key length")
	}
	return ed25519.Sign(s.Priv, msg), nil
}

// CheckpointHeader contains the signed fields of a TWSTELA checkpoint.
type CheckpointHeader struct {
	Seq    uint64  `json:"seq"`
	PrevCP *string `json:"prev_cp"`
	Count  uint64  `json:"count"`
	Root   string  `json:"root"`
	TS     string  `json:"ts"`
	Alg    string  `json:"alg"`
	Key    string  `json:"key"`
}

// QuoteProof is an offline single-statement membership proof per TWSTELA.stela #qp_bundle.
type QuoteProof struct {
	CanonicalStmt string           `json:"canonical_stmt"`
	Index         uint64           `json:"index"`
	Path          []string         `json:"path"`
	CP            CheckpointHeader `json:"cp"`
	Sig           string           `json:"sig,omitempty"`
}

// LeafHash computes SHA-256(0x00 || d) per RFC 6962 §2.1.
func LeafHash(d [32]byte) [32]byte {
	var buf [33]byte
	buf[0] = 0x00
	copy(buf[1:], d[:])
	return sha256.Sum256(buf[:])
}

// NodeHash computes SHA-256(0x01 || left || right) per RFC 6962 §2.1.
func NodeHash(left, right [32]byte) [32]byte {
	var buf [65]byte
	buf[0] = 0x01
	copy(buf[1:33], left[:])
	copy(buf[33:65], right[:])
	return sha256.Sum256(buf[:])
}

// MerkleRoot computes the RFC 6962 Merkle Tree Hash over ordered 32-byte statement digests.
func MerkleRoot(digests [][32]byte) ([32]byte, error) {
	if len(digests) == 0 {
		return [32]byte{}, fmt.Errorf("twstela: empty batch")
	}
	return mth(digests), nil
}

func mth(digests [][32]byte) [32]byte {
	n := len(digests)
	if n == 1 {
		return LeafHash(digests[0])
	}
	k := largestPow2LessThan(n)
	return NodeHash(mth(digests[:k]), mth(digests[k:]))
}

// AuditPath returns the RFC 6962 §2.1.1 inclusion path (leaf-to-root sibling hashes) for index in digests.
func AuditPath(digests [][32]byte, index int) ([][32]byte, error) {
	if index < 0 || index >= len(digests) {
		return nil, fmt.Errorf("twstela: index %d out of range [0,%d)", index, len(digests))
	}
	return auditPath(digests, index), nil
}

func auditPath(digests [][32]byte, m int) [][32]byte {
	n := len(digests)
	if n == 1 {
		return nil
	}
	k := largestPow2LessThan(n)
	if m < k {
		p := auditPath(digests[:k], m)
		return append(p, mth(digests[k:]))
	}
	p := auditPath(digests[k:], m-k)
	return append(p, mth(digests[:k]))
}

// RootFromAuditPath recomputes the RFC 6962 root from a leaf hash, index, count, and sibling path.
func RootFromAuditPath(leaf [32]byte, index, count uint64, path [][32]byte) ([32]byte, error) {
	if count == 0 || index >= count {
		return [32]byte{}, fmt.Errorf("twstela: invalid index %d for count %d", index, count)
	}
	fn := index
	sn := count - 1
	r := leaf
	used := 0
	for sn > 0 {
		if used >= len(path) {
			return [32]byte{}, fmt.Errorf("twstela: audit path too short")
		}
		if fn&1 == 1 || fn == sn {
			r = NodeHash(path[used], r)
			used++
			for fn > 0 && fn&1 == 0 {
				fn >>= 1
				sn >>= 1
			}
		} else {
			r = NodeHash(r, path[used])
			used++
		}
		fn >>= 1
		sn >>= 1
	}
	if used != len(path) {
		return [32]byte{}, fmt.Errorf("twstela: audit path has %d unused hashes", len(path)-used)
	}
	return r, nil
}

func largestPow2LessThan(n int) int {
	return 1 << (bits.Len(uint(n-1)) - 1)
}

// SignInput builds the exact UTF-8 checkpoint signing input per TWSTELA.stela #cp_msg.
func (h CheckpointHeader) SignInput() []byte {
	prev := "null"
	if h.PrevCP != nil {
		prev = *h.PrevCP
	}
	s := strings.Join([]string{
		"twstela/1/cp",
		strconv.FormatUint(h.Seq, 10),
		prev,
		strconv.FormatUint(h.Count, 10),
		h.Root,
		h.TS,
		h.Alg,
		h.Key,
	}, "\n")
	return []byte(s)
}

// Digest returns "sha256:<64 lhex>" of SignInput().
func (h CheckpointHeader) Digest() string {
	sum := sha256.Sum256(h.SignInput())
	return "sha256:" + hex.EncodeToString(sum[:])
}

// VerifyQuoteProof verifies an offline QuoteProof against an authorized Ed25519 public key.
func VerifyQuoteProof(qp QuoteProof, pub ed25519.PublicKey) error {
	if err := validateCheckpointHeader(qp.CP); err != nil {
		return err
	}
	if qp.Index >= qp.CP.Count {
		return fmt.Errorf("twstela: invalid index/count")
	}
	if len(qp.Path) > bits.Len64(qp.CP.Count-1) {
		return fmt.Errorf("twstela: audit path exceeds maximum depth for count")
	}
	_, stmtDigest, err := stela.ParseCanonicalClauses(qp.CanonicalStmt)
	if err != nil {
		return fmt.Errorf("twstela: invalid canonical_stmt: %w", err)
	}
	siblings := make([][32]byte, len(qp.Path))
	for i, h := range qp.Path {
		if len(h) != 64 || h != strings.ToLower(h) {
			return fmt.Errorf("twstela: invalid sibling hash at %d", i)
		}
		if _, err := hex.Decode(siblings[i][:], []byte(h)); err != nil {
			return fmt.Errorf("twstela: invalid sibling hash at %d: %w", i, err)
		}
	}
	gotRoot, err := RootFromAuditPath(LeafHash(stmtDigest), qp.Index, qp.CP.Count, siblings)
	if err != nil {
		return err
	}
	wantRoot := "sha256:" + hex.EncodeToString(gotRoot[:])
	if wantRoot != qp.CP.Root {
		return fmt.Errorf("twstela: root mismatch: got %s want %s", wantRoot, qp.CP.Root)
	}
	return verifyCheckpointSignature(qp.CP, qp.Sig, pub)
}

func verifyCheckpointSignature(header CheckpointHeader, signature string, pub ed25519.PublicKey) error {
	if header.Alg != "ed25519" {
		return fmt.Errorf("twstela: unsupported alg %q", header.Alg)
	}
	if !wire.MatchesEd25519Key(header.Key, pub) {
		return fmt.Errorf("twstela: checkpoint key does not match the trusted ed25519 key")
	}
	sig, err := wire.DecodeBase64URL(signature)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return fmt.Errorf("twstela: invalid ed25519 signature")
	}
	if !ed25519.Verify(pub, header.SignInput(), sig) {
		return fmt.Errorf("twstela: checkpoint signature verification failed")
	}
	return nil
}

func validateCheckpointHeader(h CheckpointHeader) error {
	if h.Count == 0 {
		return fmt.Errorf("twstela: checkpoint count must be > 0")
	}
	if h.Seq == 0 {
		if h.PrevCP != nil {
			return fmt.Errorf("twstela: genesis checkpoint must have null prev_cp")
		}
	} else if h.PrevCP == nil || !isSHA256Prefixed(*h.PrevCP) {
		return fmt.Errorf("twstela: invalid prev_cp")
	}
	if !isSHA256Prefixed(h.Root) {
		return fmt.Errorf("twstela: invalid checkpoint root")
	}
	if _, err := wire.ParseUTC(h.TS); err != nil {
		return fmt.Errorf("twstela: invalid checkpoint ts: %w", err)
	}
	if !wire.IsAlgorithmID(h.Alg) || !wire.IsKeyReference(h.Key, h.Alg) {
		return fmt.Errorf("twstela: invalid checkpoint alg or key reference")
	}
	return nil
}

func isSHA256Prefixed(s string) bool {
	if !strings.HasPrefix(s, "sha256:") {
		return false
	}
	rest := strings.TrimPrefix(s, "sha256:")
	if len(rest) != 64 {
		return false
	}
	for i := 0; i < len(rest); i++ {
		c := rest[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}
