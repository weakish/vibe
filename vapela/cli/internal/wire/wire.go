package wire

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"
	"time"
)

func DecodeBase64URL(s string) ([]byte, error) {
	if s == "" || strings.ContainsAny(s, "\r\n=") {
		return nil, fmt.Errorf("expected unpadded base64url")
	}
	return base64.RawURLEncoding.Strict().DecodeString(s)
}

func DecodePublicKey(s string) ([]byte, error) {
	encoding, raw, _ := strings.Cut(s, ":")
	switch encoding {
	case "hex":
		if raw == "" || raw != strings.ToLower(raw) {
			return nil, fmt.Errorf("expected lowercase hex")
		}
		return hex.DecodeString(raw)
	case "base64url":
		return DecodeBase64URL(raw)
	default:
		return nil, fmt.Errorf("unsupported key encoding %q", encoding)
	}
}

func ParseUTC(s string) (time.Time, error) {
	if len(s) < 20 || s[10] != 'T' || s[13] != ':' || s[16] != ':' || s[len(s)-1] != 'Z' ||
		(len(s) > 20 && (s[19] != '.' || len(s) == 21)) {
		return time.Time{}, fmt.Errorf("expected UTC timestamp with uppercase T and Z and seconds")
	}
	return time.Parse(time.RFC3339Nano, s)
}

func IsKeyID(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !isLetter(c) && !isDigit(c) && c != '-' && c != '_' {
			return false
		}
	}
	return s != ""
}

func IsAlgorithmID(s string) bool {
	for part := range strings.SplitSeq(s, "-") {
		if part == "" {
			return false
		}
		for i := 0; i < len(part); i++ {
			c := part[i]
			if (c < 'a' || c > 'z') && !isDigit(c) {
				return false
			}
		}
	}
	return true
}

func IsKeyReference(key, alg string) bool {
	if IsKeyID(key) {
		return true
	}
	raw, ok := strings.CutPrefix(key, alg+":")
	if !ok || raw == "" || len(raw)%2 != 0 {
		return false
	}
	for i := 0; i < len(raw); i++ {
		if !isLowerHex(raw[i]) {
			return false
		}
	}
	return true
}

func MatchesEd25519Key(reference string, publicKey ed25519.PublicKey) bool {
	return len(publicKey) == ed25519.PublicKeySize &&
		(IsKeyID(reference) || reference == "ed25519:"+hex.EncodeToString(publicKey))
}

func ParseURI(raw string) (*url.URL, error) {
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c == '%' && i+2 < len(raw) && isHex(raw[i+1]) && isHex(raw[i+2]) {
			i += 2
			continue
		}
		if !isLetter(c) && !isDigit(c) && !strings.ContainsRune("-._~:/?#[]@!$&'()*+,;=", rune(c)) {
			return nil, fmt.Errorf("invalid URI character or escape")
		}
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" {
		return nil, fmt.Errorf("invalid absolute URI")
	}
	return u, nil
}

func IsHTTPSURL(raw string) bool {
	u, err := ParseURI(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != ""
}

func isLetter(c byte) bool   { return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' }
func isDigit(c byte) bool    { return c >= '0' && c <= '9' }
func isLowerHex(c byte) bool { return isDigit(c) || c >= 'a' && c <= 'f' }
func isHex(c byte) bool      { return isLowerHex(c) || c >= 'A' && c <= 'F' }
