package dm

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha3"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"vapela-cli/internal/wire"
	"vapela-cli/stela"
)

const (
	ProtoVersion  = "vapela-dm/1"
	KEMMLKEM768   = "ml-kem-768"
	KEMHybrid768  = "x25519-ml-kem-768"
	KEMMLKEM1024  = "ml-kem-1024"
	KEMX25519     = "x25519"
	AEADAES256    = "aes-256-gcm"
	DefaultMaxTTL = 24 * time.Hour
)

// Envelope is the JSON wire envelope per DM.stela #en_flds.
type Envelope struct {
	Proto     string `json:"proto"`
	ID        string `json:"id"`
	ToKey     string `json:"to_key"`
	KEM       string `json:"kem"`
	AEAD      string `json:"aead"`
	Enc       string `json:"enc"`
	Nonce     string `json:"nonce"`
	ExpiresAt string `json:"expires_at"`
	CT        string `json:"ct"`
}

// Plaintext is the decrypted DM payload per DM.stela #ms_obj.
type Plaintext struct {
	Kind     string          `json:"kind"`
	Body     json.RawMessage `json:"body"`
	TTLMs    *uint32         `json:"ttl_ms,omitempty"`
	ReplyTo  string          `json:"reply_to,omitempty"`
	From     *SealedFrom     `json:"from,omitempty"`
	deadline time.Time
}

// Deadline returns the processing deadline set by DecryptEnvelope.
func (msg Plaintext) Deadline() time.Time { return msg.deadline }

// SealedFrom carries optional encrypted sender authentication per DM.stela #ms_from.
type SealedFrom struct {
	Feed string `json:"feed,omitempty"`
	Alg  string `json:"alg"`
	Key  string `json:"key"`
	Sig  string `json:"sig"`
}

// VaporInvite is the body shape when Plaintext.Kind == "vapor_invite".
type VaporInvite struct {
	URL   string `json:"url"`
	Token string `json:"token"`
	TTLMs uint32 `json:"ttl_ms"`
}

// RecipientKey holds a recipient's DM decryption keypair for one supported KEM.
type RecipientKey struct {
	ID        string
	KEM       string
	Pub       []byte
	x25519    *ecdh.PrivateKey
	mlkem768  *mlkem.DecapsulationKey768
	mlkem1024 *mlkem.DecapsulationKey1024
}

// GenerateRecipientKey generates a fresh recipient keypair for the named KEM.
func GenerateRecipientKey(id, kem string) (*RecipientKey, error) {
	if !wire.IsKeyID(id) {
		return nil, fmt.Errorf("dm: invalid key id %q", id)
	}
	rk := &RecipientKey{ID: id, KEM: kem}
	switch kem {
	case KEMMLKEM768:
		dk, err := mlkem.GenerateKey768()
		if err != nil {
			return nil, err
		}
		rk.mlkem768 = dk
		rk.Pub = dk.EncapsulationKey().Bytes()
	case KEMHybrid768:
		xk, err := ecdh.X25519().GenerateKey(rand.Reader)
		if err != nil {
			return nil, err
		}
		dk, err := mlkem.GenerateKey768()
		if err != nil {
			return nil, err
		}
		rk.x25519 = xk
		rk.mlkem768 = dk
		rk.Pub = append(append([]byte(nil), xk.PublicKey().Bytes()...), dk.EncapsulationKey().Bytes()...)
	case KEMMLKEM1024:
		dk, err := mlkem.GenerateKey1024()
		if err != nil {
			return nil, err
		}
		rk.mlkem1024 = dk
		rk.Pub = dk.EncapsulationKey().Bytes()
	case KEMX25519:
		xk, err := ecdh.X25519().GenerateKey(rand.Reader)
		if err != nil {
			return nil, err
		}
		rk.x25519 = xk
		rk.Pub = xk.PublicKey().Bytes()
	default:
		return nil, fmt.Errorf("dm: unsupported kem %q", kem)
	}
	return rk, nil
}

// MarshalPrivateSeed exports raw seed bytes so a node can persist its keypair with 0600 permissions.
func (rk *RecipientKey) MarshalPrivateSeed() ([]byte, error) {
	switch rk.KEM {
	case KEMMLKEM768:
		return rk.mlkem768.Bytes(), nil
	case KEMHybrid768:
		return append(append([]byte(nil), rk.x25519.Bytes()...), rk.mlkem768.Bytes()...), nil
	case KEMMLKEM1024:
		return rk.mlkem1024.Bytes(), nil
	case KEMX25519:
		return rk.x25519.Bytes(), nil
	default:
		return nil, fmt.Errorf("dm: unsupported kem %q", rk.KEM)
	}
}

// LoadRecipientKey reconstructs a RecipientKey from persisted seed bytes.
func LoadRecipientKey(id, kem string, seed []byte) (*RecipientKey, error) {
	if !wire.IsKeyID(id) {
		return nil, fmt.Errorf("dm: invalid key id %q", id)
	}
	rk := &RecipientKey{ID: id, KEM: kem}
	switch kem {
	case KEMMLKEM768:
		dk, err := mlkem.NewDecapsulationKey768(seed)
		if err != nil {
			return nil, err
		}
		rk.mlkem768 = dk
		rk.Pub = dk.EncapsulationKey().Bytes()
	case KEMHybrid768:
		if len(seed) != 32+mlkem.SeedSize {
			return nil, fmt.Errorf("dm: invalid hybrid seed length %d", len(seed))
		}
		xk, err := ecdh.X25519().NewPrivateKey(seed[:32])
		if err != nil {
			return nil, err
		}
		dk, err := mlkem.NewDecapsulationKey768(seed[32:])
		if err != nil {
			return nil, err
		}
		rk.x25519 = xk
		rk.mlkem768 = dk
		rk.Pub = append(append([]byte(nil), xk.PublicKey().Bytes()...), dk.EncapsulationKey().Bytes()...)
	case KEMMLKEM1024:
		dk, err := mlkem.NewDecapsulationKey1024(seed)
		if err != nil {
			return nil, err
		}
		rk.mlkem1024 = dk
		rk.Pub = dk.EncapsulationKey().Bytes()
	case KEMX25519:
		xk, err := ecdh.X25519().NewPrivateKey(seed)
		if err != nil {
			return nil, err
		}
		rk.x25519 = xk
		rk.Pub = xk.PublicKey().Bytes()
	default:
		return nil, fmt.Errorf("dm: unsupported kem %q", kem)
	}
	return rk, nil
}

// KEMCiphertextSize returns the expected raw KEM ciphertext byte length.
func KEMCiphertextSize(kem string) (int, bool) {
	switch kem {
	case KEMMLKEM768:
		return mlkem.CiphertextSize768, true
	case KEMHybrid768:
		return 32 + mlkem.CiphertextSize768, true
	case KEMMLKEM1024:
		return mlkem.CiphertextSize1024, true
	case KEMX25519:
		return 32, true
	default:
		return 0, false
	}
}

// EncryptEnvelope encapsulates to toPub and AEAD-encrypts msg into a valid DM v1 Envelope.
func EncryptEnvelope(toKey, kem string, toPub []byte, expiresAt time.Time, msg Plaintext, senderSign ed25519.PrivateKey) (Envelope, error) {
	if !wire.IsKeyID(toKey) {
		return Envelope{}, fmt.Errorf("dm: invalid to_key %q", toKey)
	}
	if err := validatePlaintext(msg, false); err != nil {
		return Envelope{}, err
	}
	if msg.From != nil {
		if len(senderSign) != ed25519.PrivateKeySize || msg.From.Alg != "ed25519" ||
			!wire.MatchesEd25519Key(msg.From.Key, senderSign.Public().(ed25519.PublicKey)) {
			return Envelope{}, fmt.Errorf("dm: from requires a matching ed25519 signing key")
		}
		from := *msg.From
		msg.From = &from
	}

	var idRaw [16]byte
	if _, err := rand.Read(idRaw[:]); err != nil {
		return Envelope{}, err
	}
	var nonce [12]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return Envelope{}, err
	}

	sharedSecret, rawEnc, err := encapsulate(kem, toPub)
	if err != nil {
		return Envelope{}, err
	}
	defer clear(sharedSecret)

	env := Envelope{
		Proto:     ProtoVersion,
		ID:        base64.RawURLEncoding.EncodeToString(idRaw[:]),
		ToKey:     toKey,
		KEM:       kem,
		AEAD:      AEADAES256,
		Enc:       base64.RawURLEncoding.EncodeToString(rawEnc),
		Nonce:     base64.RawURLEncoding.EncodeToString(nonce[:]),
		ExpiresAt: expiresAt.UTC().Format(time.RFC3339Nano),
	}
	if _, err := wire.ParseUTC(env.ExpiresAt); err != nil {
		return Envelope{}, fmt.Errorf("dm: invalid expires_at: %w", err)
	}

	aad := BuildAAD(env, toPub)
	if msg.From != nil {
		sigInput, err := BuildFromSignInput(aad, msg)
		if err != nil {
			return Envelope{}, err
		}
		sig := ed25519.Sign(senderSign, sigInput)
		msg.From.Sig = base64.RawURLEncoding.EncodeToString(sig)
	}

	ptBytes, err := json.Marshal(msg)
	if err != nil {
		return Envelope{}, err
	}
	defer clear(ptBytes)

	key, err := deriveAEADKey(sharedSecret, aad)
	if err != nil {
		return Envelope{}, err
	}
	defer clear(key)

	block, err := aes.NewCipher(key)
	if err != nil {
		return Envelope{}, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return Envelope{}, err
	}
	ct := gcm.Seal(nil, nonce[:], ptBytes, aad)
	env.CT = base64.RawURLEncoding.EncodeToString(ct)
	return env, nil
}

// DecryptEnvelope decapsulates, authenticates, decrypts, and validates a DM v1 Envelope.
func DecryptEnvelope(env Envelope, rk *RecipientKey) (Plaintext, []byte, error) {
	decoded, err := decodeEnvelope(env)
	if err != nil {
		return Plaintext{}, nil, err
	}
	return decryptEnvelope(env, decoded, rk, time.Now)
}

func decryptEnvelope(env Envelope, decoded decodedEnvelope, rk *RecipientKey, now func() time.Time) (Plaintext, []byte, error) {
	if rk == nil || env.ToKey != rk.ID || env.KEM != rk.KEM {
		return Plaintext{}, nil, fmt.Errorf("dm: envelope key/kem mismatch")
	}
	sharedSecret, err := decapsulate(rk, decoded.enc)
	if err != nil {
		return Plaintext{}, nil, err
	}
	defer clear(sharedSecret)

	aad := BuildAAD(env, rk.Pub)
	key, err := deriveAEADKey(sharedSecret, aad)
	if err != nil {
		return Plaintext{}, nil, err
	}
	defer clear(key)

	block, err := aes.NewCipher(key)
	if err != nil {
		return Plaintext{}, nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return Plaintext{}, nil, err
	}
	ptBytes, err := gcm.Open(nil, decoded.nonce, decoded.ciphertext, aad)
	if err != nil {
		return Plaintext{}, nil, fmt.Errorf("dm: aead authentication failed")
	}
	decryptedAt := now()
	defer clear(ptBytes)

	msg, err := ParsePlaintextStrict(ptBytes)
	if err != nil {
		return Plaintext{}, nil, err
	}
	if err := ValidatePlaintext(msg); err != nil {
		clear(msg.Body)
		return Plaintext{}, nil, err
	}
	msg.deadline = decoded.expiresAt
	if msg.TTLMs != nil {
		ttlDeadline := decryptedAt.Add(time.Duration(*msg.TTLMs) * time.Millisecond)
		if ttlDeadline.Before(msg.deadline) {
			msg.deadline = ttlDeadline
		}
	}
	return msg, aad, nil
}

// BuildAAD builds the UTF-8 AEAD AAD per DM.stela #cr_aad.
func BuildAAD(env Envelope, toPub []byte) []byte {
	pubHash := sha256.Sum256(toPub)
	s := strings.Join([]string{
		"vapela-dm/1/aad",
		env.ID,
		env.ToKey,
		env.KEM,
		env.AEAD,
		env.Enc,
		env.Nonce,
		env.ExpiresAt,
		hex.EncodeToString(pubHash[:]),
	}, "\n")
	return []byte(s)
}

// BuildFromSignInput constructs the UTF-8 signing input for sealed-sender auth per DM.stela #ms_sig.
func BuildFromSignInput(aad []byte, msg Plaintext) ([]byte, error) {
	if msg.From == nil {
		return nil, fmt.Errorf("dm: missing from object")
	}
	canonBody, err := canonicalBodyBytes(msg)
	if err != nil {
		return nil, err
	}
	defer clear(canonBody)
	aadHash := sha256.Sum256(aad)
	bodyHash := sha256.Sum256(canonBody)
	ttlStr := ""
	if msg.TTLMs != nil {
		ttlStr = strconv.FormatUint(uint64(*msg.TTLMs), 10)
	}
	s := strings.Join([]string{
		"vapela-dm/1/from",
		hex.EncodeToString(aadHash[:]),
		msg.Kind,
		hex.EncodeToString(bodyHash[:]),
		ttlStr,
		msg.ReplyTo,
		msg.From.Feed,
		msg.From.Alg,
		msg.From.Key,
	}, "\n")
	return []byte(s), nil
}

// VerifySealedFrom verifies an Ed25519 sealed-sender signature against an authorized public key.
func VerifySealedFrom(aad []byte, msg Plaintext, senderPub ed25519.PublicKey) error {
	if msg.From == nil {
		return fmt.Errorf("dm: message is unsigned")
	}
	if msg.From.Alg != "ed25519" {
		return fmt.Errorf("dm: unsupported sender alg %q", msg.From.Alg)
	}
	if !wire.MatchesEd25519Key(msg.From.Key, senderPub) {
		return fmt.Errorf("dm: from key does not match the authorized ed25519 key")
	}
	sig, err := wire.DecodeBase64URL(msg.From.Sig)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return fmt.Errorf("dm: invalid sender signature encoding")
	}
	signInput, err := BuildFromSignInput(aad, msg)
	if err != nil {
		return err
	}
	if !ed25519.Verify(senderPub, signInput, sig) {
		return fmt.Errorf("dm: sender signature verification failed")
	}
	return nil
}

// ParseEnvelopeStrict decodes a JSON object enforcing unique keys and exactly the 9 string fields in #en_flds.
func ParseEnvelopeStrict(raw []byte) (Envelope, error) {
	fields, err := decodeStrictObjectKeys(raw)
	if err != nil {
		return Envelope{}, err
	}
	if len(fields) != 9 {
		return Envelope{}, fmt.Errorf("dm: envelope must have exactly 9 fields, got %d", len(fields))
	}
	req := []string{"proto", "id", "to_key", "kem", "aead", "enc", "nonce", "expires_at", "ct"}
	vals := make(map[string]string, 9)
	for _, k := range req {
		rawVal, ok := fields[k]
		if !ok {
			return Envelope{}, fmt.Errorf("dm: missing envelope field %q", k)
		}
		s, err := decodeStrictString(rawVal)
		if err != nil {
			return Envelope{}, fmt.Errorf("dm: field %q: %w", k, err)
		}
		vals[k] = s
	}
	return Envelope{
		Proto:     vals["proto"],
		ID:        vals["id"],
		ToKey:     vals["to_key"],
		KEM:       vals["kem"],
		AEAD:      vals["aead"],
		Enc:       vals["enc"],
		Nonce:     vals["nonce"],
		ExpiresAt: vals["expires_at"],
		CT:        vals["ct"],
	}, nil
}

// ValidateEnvelope checks structural, size, and timestamp validity of an Envelope.
func ValidateEnvelope(env Envelope) (time.Time, error) {
	decoded, err := decodeEnvelope(env)
	return decoded.expiresAt, err
}

type decodedEnvelope struct {
	expiresAt  time.Time
	enc        []byte
	nonce      []byte
	ciphertext []byte
}

func decodeEnvelope(env Envelope) (decodedEnvelope, error) {
	if env.Proto != ProtoVersion {
		return decodedEnvelope{}, fmt.Errorf("dm: unsupported proto %q", env.Proto)
	}
	idBytes, err := wire.DecodeBase64URL(env.ID)
	if err != nil || len(idBytes) < 16 || len(idBytes) > 32 {
		return decodedEnvelope{}, fmt.Errorf("dm: invalid envelope id")
	}
	if !wire.IsKeyID(env.ToKey) {
		return decodedEnvelope{}, fmt.Errorf("dm: invalid to_key")
	}
	wantEncSz, ok := KEMCiphertextSize(env.KEM)
	if !ok {
		return decodedEnvelope{}, fmt.Errorf("dm: unsupported kem %q", env.KEM)
	}
	if env.AEAD != AEADAES256 {
		return decodedEnvelope{}, fmt.Errorf("dm: unsupported aead %q", env.AEAD)
	}
	encBytes, err := wire.DecodeBase64URL(env.Enc)
	if err != nil || len(encBytes) != wantEncSz {
		return decodedEnvelope{}, fmt.Errorf("dm: invalid enc length")
	}
	nonceBytes, err := wire.DecodeBase64URL(env.Nonce)
	if err != nil || len(nonceBytes) != 12 {
		return decodedEnvelope{}, fmt.Errorf("dm: invalid nonce")
	}
	ctBytes, err := wire.DecodeBase64URL(env.CT)
	if err != nil || len(ctBytes) < 16 {
		return decodedEnvelope{}, fmt.Errorf("dm: invalid ct")
	}
	exp, err := wire.ParseUTC(env.ExpiresAt)
	if err != nil {
		return decodedEnvelope{}, fmt.Errorf("dm: invalid expires_at: %w", err)
	}
	return decodedEnvelope{expiresAt: exp, enc: encBytes, nonce: nonceBytes, ciphertext: ctBytes}, nil
}

// ParsePlaintextStrict parses a DM plaintext JSON object, rejecting unknown, case-mismatched, or duplicate keys.
func ParsePlaintextStrict(raw []byte) (Plaintext, error) {
	fields, err := decodeStrictObjectKeys(raw)
	if err != nil {
		return Plaintext{}, fmt.Errorf("dm: invalid plaintext json: %w", err)
	}
	for k := range fields {
		switch k {
		case "kind", "body", "ttl_ms", "reply_to", "from":
		default:
			return Plaintext{}, fmt.Errorf("dm: unknown plaintext field %q", k)
		}
	}
	kindRaw, ok := fields["kind"]
	if !ok {
		return Plaintext{}, fmt.Errorf("dm: missing plaintext field \"kind\"")
	}
	kind, err := decodeStrictString(kindRaw)
	if err != nil {
		return Plaintext{}, fmt.Errorf("dm: field \"kind\": %w", err)
	}
	bodyRaw, ok := fields["body"]
	if !ok || string(bytes.TrimSpace(bodyRaw)) == "null" {
		return Plaintext{}, fmt.Errorf("dm: missing or null plaintext field \"body\"")
	}
	msg := Plaintext{Kind: kind, Body: bodyRaw}
	if ttlRaw, ok := fields["ttl_ms"]; ok {
		v, err := decodeStrictUint32(ttlRaw)
		if err != nil {
			return Plaintext{}, fmt.Errorf("dm: field \"ttl_ms\": %w", err)
		}
		msg.TTLMs = &v
	}
	if replyRaw, ok := fields["reply_to"]; ok {
		r, err := decodeStrictString(replyRaw)
		if err != nil {
			return Plaintext{}, fmt.Errorf("dm: field \"reply_to\": %w", err)
		}
		if r == "" {
			return Plaintext{}, fmt.Errorf("dm: reply_to must be an envelope id")
		}
		msg.ReplyTo = r
	}
	if fromRaw, ok := fields["from"]; ok {
		fromFields, err := decodeStrictObjectKeys(fromRaw)
		if err != nil {
			return Plaintext{}, fmt.Errorf("dm: field \"from\": %w", err)
		}
		for k := range fromFields {
			switch k {
			case "alg", "key", "sig", "feed":
			default:
				return Plaintext{}, fmt.Errorf("dm: unknown from field %q", k)
			}
		}
		var from SealedFrom
		for _, req := range []struct {
			name string
			dst  *string
		}{
			{"alg", &from.Alg},
			{"key", &from.Key},
			{"sig", &from.Sig},
		} {
			rawVal, ok := fromFields[req.name]
			if !ok {
				return Plaintext{}, fmt.Errorf("dm: missing from.%s", req.name)
			}
			s, err := decodeStrictString(rawVal)
			if err != nil {
				return Plaintext{}, fmt.Errorf("dm: from.%s: %w", req.name, err)
			}
			*req.dst = s
		}
		if feedRaw, ok := fromFields["feed"]; ok {
			s, err := decodeStrictString(feedRaw)
			if err != nil {
				return Plaintext{}, fmt.Errorf("dm: from.feed: %w", err)
			}
			if s == "" {
				return Plaintext{}, fmt.Errorf("dm: from.feed must be an HTTPS URL")
			}
			from.Feed = s
		}
		msg.From = &from
	}
	return msg, nil
}

// ValidatePlaintext validates kind, body, ttl_ms, reply_to, and from per DM.stela #ms_obj/#ms_kind.
func ValidatePlaintext(msg Plaintext) error {
	return validatePlaintext(msg, true)
}

func validatePlaintext(msg Plaintext, requireFromSig bool) error {
	if msg.TTLMs != nil && *msg.TTLMs == 0 {
		return fmt.Errorf("dm: ttl_ms must be > 0")
	}
	if msg.ReplyTo != "" {
		b, err := wire.DecodeBase64URL(msg.ReplyTo)
		if err != nil || len(b) < 16 || len(b) > 32 {
			return fmt.Errorf("dm: invalid reply_to")
		}
	}
	body, err := canonicalBodyBytes(msg)
	if err != nil {
		return err
	}
	clear(body)
	if msg.From != nil {
		if !wire.IsAlgorithmID(msg.From.Alg) || !wire.IsKeyReference(msg.From.Key, msg.From.Alg) {
			return fmt.Errorf("dm: invalid from.alg or from.key")
		}
		if requireFromSig {
			if _, err := wire.DecodeBase64URL(msg.From.Sig); err != nil {
				return fmt.Errorf("dm: invalid from.sig: %w", err)
			}
		}
		if msg.From.Feed != "" && !wire.IsHTTPSURL(msg.From.Feed) {
			return fmt.Errorf("dm: invalid from.feed URL")
		}
	}
	return nil
}

func canonicalBodyBytes(msg Plaintext) ([]byte, error) {
	switch msg.Kind {
	case "stela":
		s, err := decodeStrictString(msg.Body)
		if err != nil {
			return nil, fmt.Errorf("dm: stela body must be string")
		}
		if _, err := stela.Parse(s); err != nil {
			return nil, fmt.Errorf("dm: invalid stela body: %w", err)
		}
		return []byte(s), nil
	case "vapor":
		s, err := decodeStrictString(msg.Body)
		if err != nil || s == "" {
			return nil, fmt.Errorf("dm: vapor body must be non-empty string")
		}
		return []byte(s), nil
	case "vapor_invite":
		fields, err := decodeStrictObjectKeys(msg.Body)
		if err != nil {
			return nil, fmt.Errorf("dm: invalid vapor_invite body: %w", err)
		}
		if len(fields) != 3 {
			return nil, fmt.Errorf("dm: vapor_invite must have exactly {url, token, ttl_ms}")
		}
		urlRaw, okU := fields["url"]
		tokRaw, okT := fields["token"]
		ttlRaw, okL := fields["ttl_ms"]
		if !okU || !okT || !okL {
			return nil, fmt.Errorf("dm: vapor_invite missing required field")
		}
		invURL, err := decodeStrictString(urlRaw)
		if err != nil || !wire.IsHTTPSURL(invURL) {
			return nil, fmt.Errorf("dm: invalid vapor_invite url")
		}
		invTok, err := decodeStrictString(tokRaw)
		if err != nil || invTok == "" || strings.ContainsRune(invTok, '\n') {
			return nil, fmt.Errorf("dm: invalid vapor_invite token")
		}
		invTTL, err := decodeStrictUint32(ttlRaw)
		if err != nil || invTTL == 0 {
			return nil, fmt.Errorf("dm: vapor_invite ttl_ms must be > 0")
		}
		return []byte(invURL + "\n" + invTok + "\n" + strconv.FormatUint(uint64(invTTL), 10)), nil
	default:
		return nil, fmt.Errorf("dm: unsupported plaintext kind %q", msg.Kind)
	}
}

func encapsulate(kem string, toPub []byte) (sharedSecret []byte, rawEnc []byte, err error) {
	switch kem {
	case KEMMLKEM768:
		ek, err := mlkem.NewEncapsulationKey768(toPub)
		if err != nil {
			return nil, nil, fmt.Errorf("dm: invalid ml-kem-768 pub: %w", err)
		}
		ss, ct := ek.Encapsulate()
		return ss, ct, nil
	case KEMHybrid768:
		if len(toPub) != 32+mlkem.EncapsulationKeySize768 {
			return nil, nil, fmt.Errorf("dm: invalid hybrid pub size %d", len(toPub))
		}
		xPub, err := ecdh.X25519().NewPublicKey(toPub[:32])
		if err != nil {
			return nil, nil, err
		}
		xEphem, err := ecdh.X25519().GenerateKey(rand.Reader)
		if err != nil {
			return nil, nil, err
		}
		xSS, err := xEphem.ECDH(xPub)
		if err != nil || isAllZero(xSS) {
			return nil, nil, fmt.Errorf("dm: x25519 ecdh failed")
		}
		defer clear(xSS)

		ek, err := mlkem.NewEncapsulationKey768(toPub[32:])
		if err != nil {
			return nil, nil, err
		}
		pqSS, pqCT := ek.Encapsulate()
		defer clear(pqSS)

		enc := append(append([]byte(nil), xEphem.PublicKey().Bytes()...), pqCT...)
		ss := combineHybrid768(xSS, pqSS, enc, toPub)
		return ss, enc, nil
	case KEMMLKEM1024:
		ek, err := mlkem.NewEncapsulationKey1024(toPub)
		if err != nil {
			return nil, nil, fmt.Errorf("dm: invalid ml-kem-1024 pub: %w", err)
		}
		ss, ct := ek.Encapsulate()
		return ss, ct, nil
	case KEMX25519:
		xPub, err := ecdh.X25519().NewPublicKey(toPub)
		if err != nil {
			return nil, nil, err
		}
		xEphem, err := ecdh.X25519().GenerateKey(rand.Reader)
		if err != nil {
			return nil, nil, err
		}
		xSS, err := xEphem.ECDH(xPub)
		if err != nil || isAllZero(xSS) {
			return nil, nil, fmt.Errorf("dm: x25519 ecdh failed")
		}
		return xSS, xEphem.PublicKey().Bytes(), nil
	default:
		return nil, nil, fmt.Errorf("dm: unsupported kem %q", kem)
	}
}

func decapsulate(rk *RecipientKey, rawEnc []byte) ([]byte, error) {
	switch rk.KEM {
	case KEMMLKEM768:
		return rk.mlkem768.Decapsulate(rawEnc)
	case KEMHybrid768:
		if len(rawEnc) != 32+mlkem.CiphertextSize768 {
			return nil, fmt.Errorf("dm: invalid hybrid ciphertext size")
		}
		xPeer, err := ecdh.X25519().NewPublicKey(rawEnc[:32])
		if err != nil {
			return nil, err
		}
		xSS, err := rk.x25519.ECDH(xPeer)
		if err != nil || isAllZero(xSS) {
			return nil, fmt.Errorf("dm: x25519 ecdh failed")
		}
		defer clear(xSS)

		pqSS, err := rk.mlkem768.Decapsulate(rawEnc[32:])
		if err != nil {
			return nil, err
		}
		defer clear(pqSS)

		return combineHybrid768(xSS, pqSS, rawEnc, rk.Pub), nil
	case KEMMLKEM1024:
		return rk.mlkem1024.Decapsulate(rawEnc)
	case KEMX25519:
		xPeer, err := ecdh.X25519().NewPublicKey(rawEnc)
		if err != nil {
			return nil, err
		}
		xSS, err := rk.x25519.ECDH(xPeer)
		if err != nil || isAllZero(xSS) {
			return nil, fmt.Errorf("dm: x25519 ecdh failed")
		}
		return xSS, nil
	default:
		return nil, fmt.Errorf("dm: unsupported kem %q", rk.KEM)
	}
}

func combineHybrid768(xSS, pqSS, rawEnc, rawPub []byte) []byte {
	h := sha3.New256()
	h.Write(xSS)
	h.Write(pqSS)
	h.Write(rawEnc)
	h.Write(rawPub)
	h.Write([]byte("vapela-dm/1/x25519-ml-kem-768"))
	return h.Sum(nil)
}

func deriveAEADKey(sharedSecret, aad []byte) ([]byte, error) {
	salt := sha256.Sum256(aad)
	return hkdf.Key(sha256.New, sharedSecret, salt[:], "vapela-dm/1/key", 32)
}

func isAllZero(b []byte) bool {
	var acc byte
	for _, x := range b {
		acc |= x
	}
	return acc == 0
}

func decodeStrictObjectKeys(raw []byte) (map[string]json.RawMessage, error) {
	if !utf8.Valid(raw) {
		return nil, fmt.Errorf("dm: invalid UTF-8")
	}
	if err := validateJSONNoLoneSurrogates(raw); err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	tok, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("dm: invalid json: %w", err)
	}
	if d, ok := tok.(json.Delim); !ok || d != '{' {
		return nil, fmt.Errorf("dm: expected JSON object")
	}
	out := make(map[string]json.RawMessage)
	for dec.More() {
		kTok, err := dec.Token()
		if err != nil {
			return nil, fmt.Errorf("dm: invalid json key: %w", err)
		}
		key, ok := kTok.(string)
		if !ok {
			return nil, fmt.Errorf("dm: non-string key")
		}
		if _, dup := out[key]; dup {
			return nil, fmt.Errorf("dm: duplicate json key %q", key)
		}
		var val json.RawMessage
		if err := dec.Decode(&val); err != nil {
			return nil, fmt.Errorf("dm: invalid json value for %q: %w", key, err)
		}
		out[key] = val
	}
	endTok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	if d, ok := endTok.(json.Delim); !ok || d != '}' {
		return nil, fmt.Errorf("dm: expected '}'")
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, fmt.Errorf("dm: trailing json data")
	}
	return out, nil
}

func decodeStrictString(raw json.RawMessage) (string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) < 2 || trimmed[0] != '"' || !utf8.Valid(trimmed) {
		return "", fmt.Errorf("expected JSON string")
	}
	if err := validateJSONNoLoneSurrogates(trimmed); err != nil {
		return "", err
	}
	var out string
	if err := json.Unmarshal(trimmed, &out); err != nil {
		return "", err
	}
	return out, nil
}

func decodeStrictUint32(raw json.RawMessage) (uint32, error) {
	s := string(bytes.TrimSpace(raw))
	if s == "" || (len(s) > 1 && s[0] == '0') {
		return 0, fmt.Errorf("invalid integer")
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, fmt.Errorf("expected base-10 integer")
		}
	}
	v, err := strconv.ParseUint(s, 10, 32)
	if err != nil {
		return 0, err
	}
	return uint32(v), nil
}

func validateJSONNoLoneSurrogates(raw []byte) error {
	inStr := false
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if !inStr {
			if ch == '"' {
				inStr = true
			}
			continue
		}
		if ch == '"' {
			inStr = false
			continue
		}
		if ch != '\\' {
			continue
		}
		if i+1 >= len(raw) {
			return fmt.Errorf("dm: unterminated json escape")
		}
		if raw[i+1] != 'u' {
			i++
			continue
		}
		if i+5 >= len(raw) {
			return fmt.Errorf("dm: invalid unicode escape")
		}
		v, err := strconv.ParseUint(string(raw[i+2:i+6]), 16, 16)
		if err != nil {
			return fmt.Errorf("dm: invalid unicode escape")
		}
		if v >= 0xD800 && v <= 0xDBFF {
			if i+11 < len(raw) && raw[i+6] == '\\' && raw[i+7] == 'u' {
				v2, err2 := strconv.ParseUint(string(raw[i+8:i+12]), 16, 16)
				if err2 == nil && v2 >= 0xDC00 && v2 <= 0xDFFF {
					i += 11
					continue
				}
			}
			return fmt.Errorf("dm: lone surrogate in JSON string")
		}
		if v >= 0xDC00 && v <= 0xDFFF {
			return fmt.Errorf("dm: lone surrogate in JSON string")
		}
		i += 5
	}
	return nil
}
