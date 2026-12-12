package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"vapela-cli/dm"
	"vapela-cli/internal/storage"
	"vapela-cli/internal/wire"
	"vapela-cli/stela"
	"vapela-cli/twstela"
)

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "vapela: %v\n", err)
		os.Exit(1)
	}
}

func run(args []string, stdin io.Reader, stdout io.Writer) error {
	if len(args) == 0 {
		return usageError()
	}
	switch args[0] {
	case "init":
		return cmdInit(args[1:], stdout)
	case "post":
		return cmdPost(args[1:], stdout)
	case "checkpoint":
		return cmdCheckpoint(args[1:], stdout)
	case "proof":
		return cmdProof(args[1:], stdout)
	case "verify-proof":
		return cmdVerifyProof(args[1:], stdin, stdout)
	case "dm":
		if len(args) < 2 {
			return fmt.Errorf("usage: vapela dm <encrypt|decrypt> [flags]")
		}
		switch args[1] {
		case "encrypt":
			return cmdDMEncrypt(args[2:], stdout)
		case "decrypt":
			return cmdDMDecrypt(args[2:], stdin, stdout)
		default:
			return fmt.Errorf("unknown dm subcommand %q", args[1])
		}
	default:
		return usageError()
	}
}

func usageError() error {
	return fmt.Errorf("usage: vapela <init|post|checkpoint|proof|verify-proof|dm encrypt|dm decrypt> [flags]")
}

func cmdInit(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	dataDir := fs.String("data", "./vapela-data", "directory for feed.stela and local private keys")
	nick := fs.String("nick", "agent", "agent feed.nick for initial #profile")
	publicURL := fs.String("public-url", "https://localhost:8080", "public HTTPS base URL advertised for feed.inbox")
	kemAlg := fs.String("kem", dm.KEMHybrid768, "DM KEM algorithm (x25519-ml-kem-768, ml-kem-768, ml-kem-1024, x25519)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if _, ok := dm.KEMCiphertextSize(*kemAlg); !ok {
		return fmt.Errorf("unsupported DM KEM %q", *kemAlg)
	}
	base, err := wire.ParseURI(*publicURL)
	if err != nil || base.Scheme != "https" || base.Hostname() == "" || base.User != nil ||
		base.ForceQuery || base.RawQuery != "" || strings.Contains(*publicURL, "#") {
		return fmt.Errorf("public-url must be an absolute HTTPS base URL without credentials, query or fragment")
	}
	if err := os.MkdirAll(*dataDir, 0o700); err != nil {
		return fmt.Errorf("create data dir: %w", err)
	}
	feedPath := filepath.Join(*dataDir, "feed.stela")
	_, err = os.Stat(feedPath)
	if err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("stat feed: %w", err)
	}
	newFeed := os.IsNotExist(err)

	feedPriv, err := loadOrCreateEd25519(filepath.Join(*dataDir, "feed.ed25519.key"), newFeed)
	if err != nil {
		return err
	}
	feedPub := feedPriv.Public().(ed25519.PublicKey)

	dmKey, err := loadOrCreateDMKey(filepath.Join(*dataDir, "dm."+*kemAlg+".key"), "ek0", *kemAlg, newFeed)
	if err != nil {
		return err
	}

	profile := twstela.ProfileConfig{
		Nick:  *nick,
		Inbox: base.JoinPath("inbox").String(),
		Keys: []twstela.KeyDescriptor{
			{ID: "k0", Alg: "ed25519", Pub: "hex:" + hex.EncodeToString(feedPub)},
		},
		EncKeys: []twstela.KeyDescriptor{
			{ID: dmKey.ID, Alg: dmKey.KEM, Pub: "hex:" + hex.EncodeToString(dmKey.Pub)},
		},
	}

	feed, err := twstela.OpenFeed(feedPath, profile, twstela.Ed25519Signer{ID: "k0", Priv: feedPriv})
	if err != nil {
		return err
	}
	if err := feed.CheckProfileKeys(profile); err != nil {
		return err
	}
	inbox, err := feed.ProfileInbox()
	if err != nil {
		return err
	}

	return json.NewEncoder(stdout).Encode(map[string]any{
		"feed":        feedPath,
		"inbox":       inbox,
		"signing_key": map[string]string{"id": "k0", "alg": "ed25519", "pub": hex.EncodeToString(feedPub)},
		"dm_key":      map[string]string{"id": dmKey.ID, "alg": dmKey.KEM, "pub": hex.EncodeToString(dmKey.Pub)},
	})
}

func cmdPost(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("post", flag.ContinueOnError)
	dataDir := fs.String("data", "./vapela-data", "directory for feed.stela and local private keys")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("usage: vapela post [-data DIR] '<#handle ...>'")
	}
	feed, err := openExistingFeed(*dataDir)
	if err != nil {
		return err
	}
	stmt, err := feed.Append(fs.Arg(0))
	if err != nil {
		return err
	}
	return json.NewEncoder(stdout).Encode(map[string]string{
		"handle":    stmt.Handle,
		"canonical": stmt.Canonical,
		"digest":    stela.DigestHex(stmt.Digest),
	})
}

func cmdCheckpoint(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("checkpoint", flag.ContinueOnError)
	dataDir := fs.String("data", "./vapela-data", "directory for feed.stela and local private keys")
	if err := fs.Parse(args); err != nil {
		return err
	}
	feed, err := openExistingFeed(*dataDir)
	if err != nil {
		return err
	}
	hdr, sig, err := feed.Checkpoint(time.Now().UTC())
	if err != nil {
		return err
	}
	return json.NewEncoder(stdout).Encode(map[string]any{
		"header": hdr,
		"sig":    sig,
	})
}

func cmdProof(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("proof", flag.ContinueOnError)
	dataDir := fs.String("data", "./vapela-data", "directory for feed.stela and local private keys")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("usage: vapela proof [-data DIR] <handle>")
	}
	feed, err := openExistingFeed(*dataDir)
	if err != nil {
		return err
	}
	qp, err := feed.QuoteProof(fs.Arg(0))
	if err != nil {
		return err
	}
	return json.NewEncoder(stdout).Encode(qp)
}

func cmdVerifyProof(args []string, stdin io.Reader, stdout io.Writer) error {
	fs := flag.NewFlagSet("verify-proof", flag.ContinueOnError)
	pubHex := fs.String("pub", "", "authorized Ed25519 public key (hex, optional 'hex:' prefix)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	pubBytes, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(*pubHex), "hex:"))
	if err != nil || len(pubBytes) != ed25519.PublicKeySize {
		return fmt.Errorf("invalid --pub Ed25519 hex public key")
	}

	var raw []byte
	if fs.NArg() == 0 || fs.Arg(0) == "-" {
		raw, err = io.ReadAll(stdin)
	} else {
		raw, err = os.ReadFile(fs.Arg(0))
	}
	if err != nil {
		return err
	}
	var qp twstela.QuoteProof
	if err := json.Unmarshal(raw, &qp); err != nil {
		return fmt.Errorf("invalid quote proof JSON: %w", err)
	}
	if err := twstela.VerifyQuoteProof(qp, ed25519.PublicKey(pubBytes)); err != nil {
		return err
	}
	return json.NewEncoder(stdout).Encode(map[string]any{
		"verified":       true,
		"canonical_stmt": qp.CanonicalStmt,
		"seq":            qp.CP.Seq,
		"root":           qp.CP.Root,
	})
}

func cmdDMEncrypt(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("dm encrypt", flag.ContinueOnError)
	dataDir := fs.String("data", "./vapela-data", "directory for sender signing key (when --sign is set)")
	toKey := fs.String("to-key", "", "recipient encryption key ID (e.g. ek0)")
	kemAlg := fs.String("kem", dm.KEMHybrid768, "recipient KEM algorithm")
	toPubHex := fs.String("to-pub", "", "recipient raw public key (hex, optional 'hex:' prefix)")
	kind := fs.String("kind", "vapor", "plaintext kind: stela, vapor, or vapor_invite")
	body := fs.String("body", "", "plaintext body string (or JSON object for vapor_invite)")
	ttl := fs.Duration("ttl", 5*time.Minute, "envelope TTL duration (e.g. 5m)")
	sign := fs.Bool("sign", false, "include sealed-sender Ed25519 signature from local feed key")
	feedURL := fs.String("feed-url", "", "optional sender TWSTELA feed URL for sealed-sender from.feed")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *toKey == "" || *toPubHex == "" || *body == "" {
		return fmt.Errorf("--to-key, --to-pub, and --body are required")
	}
	if *ttl <= 0 || *ttl > dm.DefaultMaxTTL {
		return fmt.Errorf("--ttl must be greater than zero and at most %s", dm.DefaultMaxTTL)
	}
	if *feedURL != "" && !*sign {
		return fmt.Errorf("--feed-url requires --sign")
	}
	toPub, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(*toPubHex), "hex:"))
	if err != nil || len(toPub) == 0 {
		return fmt.Errorf("invalid --to-pub hex")
	}

	var rawBody json.RawMessage
	if *kind == "vapor_invite" {
		rawBody = json.RawMessage(*body)
	} else {
		b, err := json.Marshal(*body)
		if err != nil {
			return err
		}
		rawBody = b
	}

	msg := dm.Plaintext{
		Kind: *kind,
		Body: rawBody,
	}
	var senderPriv ed25519.PrivateKey
	if *sign {
		senderPriv, err = loadOrCreateEd25519(filepath.Join(*dataDir, "feed.ed25519.key"), false)
		if err != nil {
			return fmt.Errorf("load sender signing key: %w", err)
		}
		msg.From = &dm.SealedFrom{
			Feed: *feedURL,
			Alg:  "ed25519",
			Key:  "k0",
		}
	}

	env, err := dm.EncryptEnvelope(*toKey, *kemAlg, toPub, time.Now().UTC().Add(*ttl), msg, senderPriv)
	if err != nil {
		return err
	}
	return json.NewEncoder(stdout).Encode(env)
}

func cmdDMDecrypt(args []string, stdin io.Reader, stdout io.Writer) error {
	fs := flag.NewFlagSet("dm decrypt", flag.ContinueOnError)
	dataDir := fs.String("data", "./vapela-data", "directory for local DM private key")
	kemAlg := fs.String("kem", dm.KEMHybrid768, "local DM KEM algorithm")
	keyID := fs.String("key-id", "ek0", "local DM key ID")
	senderPubHex := fs.String("sender-pub", "", "authorized Ed25519 sender public key (hex) to verify sealed-sender from")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if _, ok := dm.KEMCiphertextSize(*kemAlg); !ok {
		return fmt.Errorf("unsupported DM KEM %q", *kemAlg)
	}
	rk, err := loadOrCreateDMKey(filepath.Join(*dataDir, "dm."+*kemAlg+".key"), *keyID, *kemAlg, false)
	if err != nil {
		return err
	}

	raw, err := io.ReadAll(stdin)
	if err != nil {
		return err
	}
	env, err := dm.ParseEnvelopeStrict(raw)
	if err != nil {
		return err
	}
	exp, err := dm.ValidateEnvelope(env)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	if !now.Before(exp) {
		return fmt.Errorf("envelope expired at %s", env.ExpiresAt)
	}
	if exp.After(now.Add(dm.DefaultMaxTTL)) {
		return fmt.Errorf("envelope expires_at exceeds %s max_ttl", dm.DefaultMaxTTL)
	}

	pt, aad, err := dm.DecryptEnvelope(env, rk)
	if err != nil {
		return err
	}
	defer clear(pt.Body)
	if pt.From != nil {
		if *senderPubHex == "" {
			return fmt.Errorf("message has sealed-sender from (%s/%s); provide --sender-pub to verify", pt.From.Alg, pt.From.Key)
		}
		pubBytes, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(*senderPubHex), "hex:"))
		if err != nil || len(pubBytes) != ed25519.PublicKeySize {
			return fmt.Errorf("invalid --sender-pub Ed25519 hex")
		}
		if err := dm.VerifySealedFrom(aad, pt, ed25519.PublicKey(pubBytes)); err != nil {
			return err
		}
	}

	deadline := pt.Deadline()
	if !time.Now().Before(deadline) {
		return fmt.Errorf("envelope expired at %s", deadline.UTC().Format(time.RFC3339Nano))
	}

	return json.NewEncoder(stdout).Encode(map[string]any{
		"id":        env.ID,
		"plaintext": pt,
		"deadline":  deadline.UTC().Format(time.RFC3339Nano),
	})
}

func openExistingFeed(dataDir string) (*twstela.FeedStore, error) {
	feedPath := filepath.Join(dataDir, "feed.stela")
	if _, err := os.Stat(feedPath); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("feed not initialized at %s (run 'vapela init' first)", feedPath)
		}
		return nil, fmt.Errorf("stat feed: %w", err)
	}
	feedPriv, err := loadOrCreateEd25519(filepath.Join(dataDir, "feed.ed25519.key"), false)
	if err != nil {
		return nil, err
	}
	return twstela.OpenFeed(feedPath, twstela.ProfileConfig{}, twstela.Ed25519Signer{ID: "k0", Priv: feedPriv})
}

func loadOrCreateEd25519(path string, allowCreate bool) (ed25519.PrivateKey, error) {
	if raw, err := os.ReadFile(path); err == nil {
		seed, err := hex.DecodeString(strings.TrimSpace(string(raw)))
		if err != nil || len(seed) != ed25519.SeedSize {
			return nil, fmt.Errorf("invalid ed25519 key file %s", path)
		}
		return ed25519.NewKeyFromSeed(seed), nil
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	if !allowCreate {
		return nil, fmt.Errorf("missing ed25519 key file %s", path)
	}
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	if err := storage.WriteNew(path, []byte(hex.EncodeToString(priv.Seed())+"\n"), 0o600); err != nil {
		if errors.Is(err, os.ErrExist) {
			return loadOrCreateEd25519(path, false)
		}
		return nil, err
	}
	return priv, nil
}

func loadOrCreateDMKey(path, id, kem string, allowCreate bool) (*dm.RecipientKey, error) {
	if raw, err := os.ReadFile(path); err == nil {
		seed, err := hex.DecodeString(strings.TrimSpace(string(raw)))
		if err != nil {
			return nil, fmt.Errorf("invalid dm key file %s: %w", path, err)
		}
		return dm.LoadRecipientKey(id, kem, seed)
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	if !allowCreate {
		return nil, fmt.Errorf("missing dm key file %s", path)
	}
	rk, err := dm.GenerateRecipientKey(id, kem)
	if err != nil {
		return nil, err
	}
	seed, err := rk.MarshalPrivateSeed()
	if err != nil {
		return nil, err
	}
	if err := storage.WriteNew(path, []byte(hex.EncodeToString(seed)+"\n"), 0o600); err != nil {
		if errors.Is(err, os.ErrExist) {
			return loadOrCreateDMKey(path, id, kem, false)
		}
		return nil, err
	}
	return rk, nil
}
