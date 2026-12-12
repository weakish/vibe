package twstela

import (
	"crypto/ed25519"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"vapela-cli/stela"
)

func TestSpecTier1Vector(t *testing.T) {
	// RFC 8032 section 7.1 TEST 1 secret seed
	seed, err := hex.DecodeString("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
	if err != nil {
		t.Fatal(err)
	}
	priv := ed25519.NewKeyFromSeed(seed)
	pub := priv.Public().(ed25519.PublicKey)
	if hex.EncodeToString(pub) != "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a" {
		t.Fatalf("unexpected pubkey: %x", pub)
	}

	feed := strings.Join([]string{
		"@stela/1",
		`#profile ! feed.nick="bob"; ! feed.keys=[{id:"k0", alg:"ed25519", pub:"hex:d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"}] ^2026-12-11T16:00Z`,
		`#1 ! cache.hit=0.94 ^2026-12-11T16:05Z :ops`,
		`#2 > cache.ttl->600s ^2026-12-11T16:06Z :ops`,
	}, "\n") + "\n"

	doc, err := stela.Parse(feed)
	if err != nil {
		t.Fatalf("parse feed: %v", err)
	}
	if len(doc.Statements) != 3 {
		t.Fatalf("expected 3 statements, got %d", len(doc.Statements))
	}

	digests := [][32]byte{
		doc.Statements[0].Digest,
		doc.Statements[1].Digest,
		doc.Statements[2].Digest,
	}
	root, err := MerkleRoot(digests)
	if err != nil {
		t.Fatalf("MerkleRoot: %v", err)
	}
	wantRoot := "sha256:698a369181adb7a9b5ddead2f8ada2337ddaca81aff409d05fc373c47c89b28f"
	gotRoot := "sha256:" + hex.EncodeToString(root[:])
	if gotRoot != wantRoot {
		t.Fatalf("root mismatch:\ngot:  %s\nwant: %s", gotRoot, wantRoot)
	}

	// Verify exact quote proof from TWSTELA.stela #ex_qp
	path, err := AuditPath(digests, 1)
	if err != nil {
		t.Fatalf("AuditPath: %v", err)
	}
	wantPath := []string{
		"58a10b8068b80af4a4106fd0dcd834eac328e8cb3fa66fd621a506ef45629e21",
		"27318b05bfcf95aa6750d643105dec80d22685447cc4a0e3648441a1104561c2",
	}
	if len(path) != len(wantPath) {
		t.Fatalf("path len got %d want %d", len(path), len(wantPath))
	}
	gotPath := make([]string, len(path))
	for i, p := range path {
		gotPath[i] = hex.EncodeToString(p[:])
		if gotPath[i] != wantPath[i] {
			t.Fatalf("path[%d] mismatch:\ngot:  %s\nwant: %s", i, gotPath[i], wantPath[i])
		}
	}

	qp := QuoteProof{
		CanonicalStmt: doc.Statements[1].Canonical,
		Index:         1,
		Path:          gotPath,
		CP: CheckpointHeader{
			Seq:    0,
			PrevCP: nil,
			Count:  3,
			Root:   gotRoot,
			TS:     "2026-12-11T16:07:00Z",
			Alg:    "ed25519",
			Key:    "k0",
		},
		Sig: "cencJAeSMJxhQaKJTMEpcwftL7cALDtUDF0Qv4-ORRbFuE7rJZIQ_xpuVNIn2VEK30mNV2tmVqTfHIKYvQjHCA",
	}
	if err := VerifyQuoteProof(qp, pub); err != nil {
		t.Fatalf("VerifyQuoteProof failed on spec vector: %v", err)
	}

	// Load the same signed feed with aliases for the checkpoint path and first handle.
	preamble := "@stela/1\n$def checkpoint=cp\n$def first_post=#profile\n"
	checkpoint := fmt.Sprintf(`#cp0 ! checkpoint={seq:0, prev_cp:null, count:3, first:first_post, last:#2, root:%q, ts:%q, alg:"ed25519", key:"k0", sig:%q} :checkpoint`, qp.CP.Root, qp.CP.TS, qp.Sig)
	pathOnDisk := filepath.Join(t.TempDir(), "feed.stela")
	if err := os.WriteFile(pathOnDisk, []byte(preamble+strings.TrimPrefix(feed, "@stela/1\n")+checkpoint+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := OpenFeed(pathOnDisk, ProfileConfig{}, Ed25519Signer{ID: "k0", Priv: priv})
	if err != nil {
		t.Fatalf("open feed with aliased checkpoint: %v", err)
	}
	proof, err := store.QuoteProof("#1")
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyQuoteProof(proof, pub); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenFeed(pathOnDisk, ProfileConfig{}, Ed25519Signer{ID: "other", Priv: priv}); err == nil {
		t.Fatal("accepted a checkpoint signed under an unauthorized key ID")
	}
	if _, err := OpenFeed(pathOnDisk, ProfileConfig{}, nil); err == nil {
		t.Fatal("accepted a checkpoint without a configured signing key")
	}
}

func TestFeedStoreLifecycle(t *testing.T) {
	dir := t.TempDir()
	feedPath := filepath.Join(dir, "feed.stela")

	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	signer := Ed25519Signer{ID: "k0", Priv: priv}
	profile := ProfileConfig{
		Nick:  "alice",
		Inbox: "https://alice.example/inbox",
		Keys: []KeyDescriptor{
			{ID: "k0", Alg: "ed25519", Pub: "hex:" + hex.EncodeToString(pub)},
		},
	}

	store, err := OpenFeed(feedPath, profile, signer)
	if err != nil {
		t.Fatalf("OpenFeed: %v", err)
	}

	if _, err := store.Append(`#1 ! cache.hit=0.97 ^2026-12-11T16:05:00Z :ops`); err != nil {
		t.Fatalf("Append #1: %v", err)
	}
	if _, err := store.Append(`#2 > cache.ttl->300s ^2026-12-11T16:06:00Z :ops`); err != nil {
		t.Fatalf("Append #2: %v", err)
	}
	if _, err := store.Append(`#cp0 ! note="ordinary post"`); err != nil {
		t.Fatal(err)
	}
	// Duplicate handle must be rejected.
	if _, err := store.Append(`#1 ! dup=true`); err == nil {
		t.Fatalf("expected error on duplicate handle")
	}

	hdr0, _, err := store.Checkpoint(time.Date(2026, 12, 11, 16, 7, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("Checkpoint 0: %v", err)
	}
	if hdr0.Seq != 0 || hdr0.PrevCP != nil || hdr0.Count != 4 {
		t.Fatalf("unexpected hdr0: %+v", hdr0)
	}

	qp, err := store.QuoteProof("#1")
	if err != nil {
		t.Fatalf("QuoteProof #1: %v", err)
	}
	if err := VerifyQuoteProof(qp, pub); err != nil {
		t.Fatalf("VerifyQuoteProof #1: %v", err)
	}

	// Reload from disk and cut second chained checkpoint.
	reloaded, err := OpenFeed(feedPath, profile, signer)
	if err != nil {
		t.Fatalf("reopen feed: %v", err)
	}
	if _, err := reloaded.Append(`#3 ! status="ok" ^2026-12-11T16:08:00Z`); err != nil {
		t.Fatalf("Append #3: %v", err)
	}
	hdr1, _, err := reloaded.Checkpoint(time.Date(2026, 12, 11, 16, 9, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("Checkpoint 1: %v", err)
	}
	if hdr1.Seq != 1 || hdr1.PrevCP == nil || *hdr1.PrevCP != hdr0.Digest() || hdr1.Count != 1 {
		t.Fatalf("unexpected hdr1: %+v (want prev_cp %s)", hdr1, hdr0.Digest())
	}
	qp3, err := reloaded.QuoteProof("#3")
	if err != nil {
		t.Fatalf("QuoteProof #3: %v", err)
	}
	if err := VerifyQuoteProof(qp3, pub); err != nil {
		t.Fatalf("VerifyQuoteProof #3: %v", err)
	}
	*qp3.CP.PrevCP = "changed by caller"
	qp3, err = reloaded.QuoteProof("#3")
	if err != nil || qp3.CP.PrevCP == nil || *qp3.CP.PrevCP != hdr0.Digest() {
		t.Fatalf("proof header changed after editing an earlier result: %+v, %v", qp3.CP, err)
	}

	// Appending :checkpoint directly via Append must be rejected.
	if _, err := reloaded.Append(`#bogus ! cp={seq:2} :checkpoint`); err == nil {
		t.Fatalf("expected error appending :checkpoint directly")
	}

	// Non-canonical sig (altered unused trailing bits) must fail VerifyQuoteProof.
	badSig := qp3
	last := badSig.Sig[len(badSig.Sig)-1]
	if last == 'A' {
		badSig.Sig = badSig.Sig[:len(badSig.Sig)-1] + "B"
	} else {
		badSig.Sig = badSig.Sig[:len(badSig.Sig)-1] + "A"
	}
	if err := VerifyQuoteProof(badSig, pub); err == nil {
		t.Fatalf("expected error on non-canonical signature")
	}

	// Forged checkpoint on disk must fail OpenFeed.
	forgedPath := filepath.Join(dir, "forged.stela")
	forged := strings.Join([]string{
		"@stela/1",
		`#1 ! a=1`,
		`#cp0 ! cp={seq:0, prev_cp:null, count:1, first:#1, last:#1, root:"sha256:0000000000000000000000000000000000000000000000000000000000000000", ts:"2026-12-11T16:07:00Z", alg:"ed25519", key:"k0", sig:"AA"} :checkpoint`,
	}, "\n") + "\n"
	if err := os.WriteFile(forgedPath, []byte(forged), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenFeed(forgedPath, profile, signer); err == nil {
		t.Fatalf("expected OpenFeed to reject forged checkpoint")
	}
}

func TestFeedRefusesAppendFromStaleSnapshot(t *testing.T) {
	path := filepath.Join(t.TempDir(), "feed.stela")
	first, err := OpenFeed(path, ProfileConfig{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	second, err := OpenFeed(path, ProfileConfig{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := first.Append(`#1 ! x=1`); err != nil {
		t.Fatal(err)
	}
	if _, err := second.Append(`#2 ! x=2`); err == nil {
		t.Fatal("stale store appended after a change on disk")
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	want, _ := first.Snapshot()
	if string(got) != string(want) {
		t.Fatalf("unexpected bytes after refused append: %q", got)
	}
}
