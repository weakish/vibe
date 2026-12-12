package main

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"vapela-cli/dm"
)

func TestCLIEndToEnd(t *testing.T) {
	aliceDir := t.TempDir()
	bobDir := t.TempDir()

	// 1. Init Alice and Bob
	var out bytes.Buffer
	if err := run([]string{"init", "-data", aliceDir, "-nick", "alice", "-public-url", "https://alice.example"}, nil, &out); err != nil {
		t.Fatalf("alice init: %v", err)
	}
	var aliceInit struct {
		Inbox      string
		SigningKey struct{ Pub string }      `json:"signing_key"`
		DMKey      struct{ Alg, Pub string } `json:"dm_key"`
	}
	if err := json.Unmarshal(out.Bytes(), &aliceInit); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := run([]string{"init", "-data", aliceDir}, nil, &out); err != nil {
		t.Fatalf("alice re-init: %v", err)
	}
	var reopened struct{ Inbox string }
	if err := json.Unmarshal(out.Bytes(), &reopened); err != nil {
		t.Fatal(err)
	}
	if reopened.Inbox != aliceInit.Inbox || reopened.Inbox != "https://alice.example/inbox" {
		t.Fatalf("re-init advertised a different inbox URL: %q", reopened.Inbox)
	}

	out.Reset()
	if err := run([]string{"init", "-data", bobDir, "-nick", "bob", "-public-url", "https://bob.example"}, nil, &out); err != nil {
		t.Fatalf("bob init: %v", err)
	}
	var bobInit struct {
		SigningKey struct{ Pub string }      `json:"signing_key"`
		DMKey      struct{ Alg, Pub string } `json:"dm_key"`
	}
	if err := json.Unmarshal(out.Bytes(), &bobInit); err != nil {
		t.Fatal(err)
	}

	// 2. Alice posts, checkpoints, exports quote proof, and Bob verifies it offline
	out.Reset()
	if err := run([]string{"post", "-data", aliceDir, `#1 ! cache.hit=0.96 ^2026-12-11T19:00:00Z :ops`}, nil, &out); err != nil {
		t.Fatalf("alice post: %v", err)
	}
	out.Reset()
	if err := run([]string{"checkpoint", "-data", aliceDir}, nil, &out); err != nil {
		t.Fatalf("alice checkpoint: %v", err)
	}
	var proofBuf bytes.Buffer
	if err := run([]string{"proof", "-data", aliceDir, "#1"}, nil, &proofBuf); err != nil {
		t.Fatalf("alice proof: %v", err)
	}
	out.Reset()
	if err := run([]string{"verify-proof", "--pub", aliceInit.SigningKey.Pub}, &proofBuf, &out); err != nil {
		t.Fatalf("verify-proof: %v", err)
	}

	// 3. Alice encrypts a signed DM to Bob, Bob decrypts & verifies
	var envBuf bytes.Buffer
	encryptArgs := []string{
		"dm", "encrypt",
		"-data", aliceDir,
		"--to-key", "ek0",
		"--kem", bobInit.DMKey.Alg,
		"--to-pub", bobInit.DMKey.Pub,
		"--kind", "vapor",
		"--body", "$a=cache; !a.hit=0.96",
		"--sign",
		"--feed-url", "https://alice.example/feed.stela",
	}
	if err := run(append(encryptArgs, "--ttl", "25h"), nil, &envBuf); err == nil {
		t.Fatal("encrypted a DM with TTL longer than the paired inbox accepts")
	}
	if err := run(encryptArgs, nil, &envBuf); err != nil {
		t.Fatalf("dm encrypt: %v", err)
	}

	// Without --sender-pub, signed DM must be rejected.
	out.Reset()
	if err := run([]string{"dm", "decrypt", "-data", bobDir}, strings.NewReader(envBuf.String()), &out); err == nil {
		t.Fatalf("expected error decrypting signed DM without --sender-pub")
	}

	// With --sender-pub, decrypts and verifies cleanly.
	out.Reset()
	if err := run([]string{"dm", "decrypt", "-data", bobDir, "--sender-pub", aliceInit.SigningKey.Pub}, strings.NewReader(envBuf.String()), &out); err != nil {
		t.Fatalf("dm decrypt: %v", err)
	}
	if !strings.Contains(out.String(), "$a=cache; !a.hit=0.96") {
		t.Fatalf("unexpected decrypted output: %s", out.String())
	}

	// Envelopes exceeding 24h max_ttl must be rejected on decrypt.
	bobPub, err := hex.DecodeString(bobInit.DMKey.Pub)
	if err != nil {
		t.Fatal(err)
	}
	bodyJSON, err := json.Marshal("$a=cache; !a.hit=0.99")
	if err != nil {
		t.Fatal(err)
	}
	tooLongEnv, err := dm.EncryptEnvelope("ek0", bobInit.DMKey.Alg, bobPub, time.Now().UTC().Add(25*time.Hour), dm.Plaintext{
		Kind: "vapor",
		Body: bodyJSON,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	tooLongRaw, err := json.Marshal(tooLongEnv)
	if err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := run([]string{"dm", "decrypt", "-data", bobDir}, bytes.NewReader(tooLongRaw), &out); err == nil {
		t.Fatalf("expected error decrypting envelope exceeding 24h max_ttl")
	}

	// Sub-second ttl_ms deadline must preserve sub-second precision.
	ttlMs := uint32(500)
	beforeDecrypt := time.Now().UTC()
	shortEnv, err := dm.EncryptEnvelope("ek0", bobInit.DMKey.Alg, bobPub, beforeDecrypt.Add(time.Minute), dm.Plaintext{
		Kind:  "vapor",
		Body:  bodyJSON,
		TTLMs: &ttlMs,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	shortRaw, err := json.Marshal(shortEnv)
	if err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := run([]string{"dm", "decrypt", "-data", bobDir}, bytes.NewReader(shortRaw), &out); err != nil {
		t.Fatalf("dm decrypt sub-second ttl_ms: %v", err)
	}
	var decResp struct {
		Deadline string `json:"deadline"`
	}
	if err := json.Unmarshal(out.Bytes(), &decResp); err != nil {
		t.Fatal(err)
	}
	parsedDeadline, err := time.Parse(time.RFC3339Nano, decResp.Deadline)
	if err != nil {
		t.Fatalf("parse deadline %q: %v", decResp.Deadline, err)
	}
	if !parsedDeadline.After(beforeDecrypt.Add(400 * time.Millisecond)) {
		t.Fatalf("sub-second deadline was truncated: %s (beforeDecrypt=%s)", parsedDeadline, beforeDecrypt)
	}
}
