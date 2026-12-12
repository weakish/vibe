package dm

import (
	"crypto/ed25519"
	"encoding/json"
	"testing"
	"time"
)

func TestEncryptDecryptAllKEMs(t *testing.T) {
	kems := []string{KEMMLKEM768, KEMHybrid768, KEMMLKEM1024, KEMX25519}
	senderPub, senderPriv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 11, 18, 0, 0, 0, time.UTC)
	ttl := uint32(60000)

	for _, kem := range kems {
		t.Run(kem, func(t *testing.T) {
			rk, err := GenerateRecipientKey("ek0", kem)
			if err != nil {
				t.Fatalf("GenerateRecipientKey: %v", err)
			}
			seed, err := rk.MarshalPrivateSeed()
			if err != nil {
				t.Fatalf("MarshalPrivateSeed: %v", err)
			}
			reloaded, err := LoadRecipientKey("ek0", kem, seed)
			if err != nil {
				t.Fatalf("LoadRecipientKey: %v", err)
			}

			body, _ := json.Marshal("$a=cache; !a.hit=0.41; >a.ttl->300s?")
			msg := Plaintext{
				Kind:  "vapor",
				Body:  body,
				TTLMs: &ttl,
				From: &SealedFrom{
					Feed: "https://alice.example/feed.stela",
					Alg:  "ed25519",
					Key:  "k0",
				},
			}

			env, err := EncryptEnvelope("ek0", kem, rk.Pub, now.Add(5*time.Minute), msg, senderPriv)
			if err != nil {
				t.Fatalf("EncryptEnvelope: %v", err)
			}

			raw, err := json.Marshal(env)
			if err != nil {
				t.Fatal(err)
			}
			parsed, err := ParseEnvelopeStrict(raw)
			if err != nil {
				t.Fatalf("ParseEnvelopeStrict: %v", err)
			}

			decoded, err := decodeEnvelope(parsed)
			if err != nil {
				t.Fatal(err)
			}
			decryptedAt := now.Add(100 * time.Millisecond)
			got, aad, err := decryptEnvelope(parsed, decoded, reloaded, func() time.Time { return decryptedAt })
			if err != nil {
				t.Fatalf("decryptEnvelope: %v", err)
			}
			if got.Kind != "vapor" || string(got.Body) != string(body) {
				t.Fatalf("plaintext mismatch: %+v", got)
			}
			if err := VerifySealedFrom(aad, got, senderPub); err != nil {
				t.Fatalf("VerifySealedFrom: %v", err)
			}
			if want := decryptedAt.Add(time.Minute); !got.Deadline().Equal(want) {
				t.Fatalf("deadline = %s, want %s", got.Deadline(), want)
			}

			tampered := env
			tampered.ExpiresAt = now.Add(6 * time.Minute).Format("2006-01-02T15:04:05Z")
			if _, _, err := DecryptEnvelope(tampered, reloaded); err == nil {
				t.Fatalf("expected AEAD failure on tampered expires_at")
			}
		})
	}
}
