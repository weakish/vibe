package stela

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseRepoDocuments(t *testing.T) {
	documents := []string{
		"README.stela",
		"STELA.stela",
		"TWSTELA.stela",
		"DM.stela",
		"VAPOR.stela",
		"news/feed.stela",
	}
	for _, name := range documents {
		t.Run(name, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join("..", "..", name))
			if err != nil {
				t.Fatalf("read %s: %v", name, err)
			}
			doc, err := Parse(string(raw))
			if err != nil {
				t.Fatalf("parse %s: %v", name, err)
			}
			if doc.Version != 1 {
				t.Fatalf("expected version 1, got %d", doc.Version)
			}
			if len(doc.Statements) == 0 {
				t.Fatalf("expected statements in %s", name)
			}
		})
	}
}

func TestCanonicalizeAndDigest(t *testing.T) {
	input := "@stela/1\n" +
		"$def svc=auth.svc\n" +
		"$tbl pair(k, v)\n" +
		"$ctx :ops ^2026-12-11T16:00Z\n" +
		"#1 ! svc.items=pair[\"a\", 1 | \"b\", 2] :z :a *0.95\n"

	doc, err := Parse(input)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	s, ok := doc.StatementByHandle("#1")
	if !ok {
		t.Fatalf("missing #1")
	}
	want := `! auth.svc.items=[{k:"a",v:1},{k:"b",v:2}] ^2026-12-11T16:00Z *0.95 :a :ops :z`
	if s.Canonical != want {
		t.Fatalf("canonical mismatch:\ngot:  %s\nwant: %s", s.Canonical, want)
	}

	canon, digest, err := ParseCanonicalClauses(want)
	if err != nil {
		t.Fatalf("ParseCanonicalClauses failed: %v", err)
	}
	if canon != want || digest != s.Digest {
		t.Fatalf("roundtrip mismatch")
	}
}

func TestCanonicalizeTransitionAndURIAlias(t *testing.T) {
	src := "@stela/1\n$def page=https://example.test/?a=1&b=2\n#1 ! n=1e1000\n#2 > #1->page\n"
	doc, err := Parse(src)
	if err != nil {
		t.Fatal(err)
	}
	const want = `> #1->"https://example.test/?a=1&b=2"`
	if got := doc.Statements[1].Canonical; got != want {
		t.Fatalf("canonical transition = %q, want %q", got, want)
	}
	if _, _, err := ParseCanonicalClauses(want); err != nil {
		t.Fatal(err)
	}
}

func TestRejectMalformedCanonicalStatements(t *testing.T) {
	for _, clauses := range []string{`! a=1; ! a=2`, `~ #1 a=2; ~ #2 a=3`, `! a=1; ~ #1 b=2`} {
		if _, _, err := ParseCanonicalClauses(clauses); err == nil {
			t.Errorf("accepted invalid canonical statement %q", clauses)
		}
	}
}

func TestRejectMalformed(t *testing.T) {
	cases := map[string]string{
		"bad version":             "@stela/2\n#1 ! a=1\n",
		"signed version":          "@stela/+1\n#1 ! a=1\n",
		"bom":                     "\uFEFF@stela/1\n#1 ! a=1\n",
		"crlf":                    "@stela/1\r\n#1 ! a=1\r\n",
		"cyclic def":              "@stela/1\n$def a=b\n$def b=a\n#1 ! a=1\n",
		"forward handle":          "@stela/1\n#1 + #2\n#2 ! a=1\n",
		"alias forward handle":    "@stela/1\n$def ref=#2\n#1 ! x=ref\n#2 ! a=1\n",
		"alias unknown handle":    "@stela/1\n$def ref=#999\n#1 ! x=ref.v\n",
		"reserved assign":         "@stela/1\n#1 ! true=1\n",
		"alias reserved assign":   "@stela/1\n$def t=true\n#1 ! t=1\n",
		"table arity":             "@stela/1\n$tbl t(a, b)\n#1 ! x=t[1]\n",
		"table leading space col": "@stela/1\n$tbl t( a, b)\n#1 ! x=t[]\n",
		"undeclared table":        "@stela/1\n#1 ! x=nope[1]\n",
		"bad confidence":          "@stela/1\n#1 ! a=1 *1.5\n",
		"dup map key":             "@stela/1\n#1 ! a={x:1, x:2}\n",
		"directive in body":       "@stela/1\n#1 ! a=1\n$def x=y\n",
		"multi delta clauses":     "@stela/1\n#1 ! a=1\n#2 ~ #1 a=2; ~ #1 b=3\n",
		"mixed assign and delta":  "@stela/1\n#1 ! a=1\n#2 ! b=2; ~ #1 a=3\n",
		"dup field map key":       "@stela/1\n$def x=a\n#1 ! a=1; ! x=2\n",
		"delta non field map":     "@stela/1\n#1 ! 42\n#2 ~ #1 a=1\n",
		"delta to self":           "@stela/1\n#1 ~ #1 a=1\n",
		"unterminated line":       "@stela/1\n#1 ! a=1",
		"invalid date":            "@stela/1\n#1 ! a=1 ^2026-02-30\n",
		"invalid offset":          "@stela/1\n#1 ! a=1 ^2026-02-28T08:59+24:00\n",
		"invalid URI escape":      "@stela/1\n#1 ! a=1 @url:https://example.test/?q=%\n",
		"space before clause":     "@stela/1\n#1 ! a=1 :test ; ! b=2\n",
		"deep value":              "@stela/1\n#1 ! a=" + strings.Repeat("[", 130) + "1" + strings.Repeat("]", 130) + "\n",
	}
	for name, src := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := Parse(src); err == nil {
				t.Fatalf("expected error for %s", name)
			}
		})
	}
}
