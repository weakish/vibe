package main

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

const maxPlistBytes = 4 << 20

type plistValue struct {
	String string
	Array  []string
	IsArr  bool
}

func readPlistFile(path string, runner Runner) (map[string]plistValue, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular plist file", path)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxPlistBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxPlistBytes {
		return nil, fmt.Errorf("%s is larger than %d bytes", path, maxPlistBytes)
	}
	if bytes.HasPrefix(data, []byte("bplist")) {
		if runner == nil {
			return nil, fmt.Errorf("binary plist %s needs plutil", path)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		out, err := runner.Run(ctx, "plutil", "-convert", "xml1", "-o", "-", path)
		if err != nil {
			return nil, err
		}
		data = []byte(out)
	}
	return parsePlistXML(data)
}

// parsePlistXML reads top-level string and string-array values. Nested keys
// are ignored so a document type's CFBundleIdentifier cannot override the bundle's.
func parsePlistXML(data []byte) (map[string]plistValue, error) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = true
	vals := map[string]plistValue{}
	var stack []string
	var key string
	expectValue := false
	arrayDepth := -1
	var array []string
	for {
		tok, err := dec.Token()
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return nil, err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			stack = append(stack, t.Name.Local)
			depth := dictDepth(stack)
			switch t.Name.Local {
			case "key":
				if depth == 1 && arrayDepth < 0 {
					text, err := readCharData(dec)
					if err != nil {
						return nil, err
					}
					key = text
					expectValue = true
					stack = stack[:len(stack)-1]
				}
			case "string":
				text, err := readCharData(dec)
				if err != nil {
					return nil, err
				}
				stack = stack[:len(stack)-1]
				if arrayDepth >= 0 && len(stack) == arrayDepth {
					array = append(array, text)
				} else if expectValue && depth == 1 {
					vals[key] = plistValue{String: text}
					expectValue = false
					key = ""
				}
			case "array":
				if expectValue && depth == 1 && arrayDepth < 0 {
					arrayDepth = len(stack)
					array = nil
				}
			case "dict", "plist":
			default:
				if expectValue && depth == 1 && arrayDepth < 0 && t.Name.Local != "key" {
					expectValue = false
					key = ""
				}
			}
		case xml.EndElement:
			if t.Name.Local == "array" && arrayDepth == len(stack) {
				if key != "" {
					vals[key] = plistValue{Array: array, IsArr: true}
				}
				arrayDepth = -1
				array = nil
				expectValue = false
				key = ""
			}
			if len(stack) > 0 {
				stack = stack[:len(stack)-1]
			}
		}
	}
	return vals, nil
}

func dictDepth(stack []string) int {
	n := 0
	for _, s := range stack {
		if s == "dict" {
			n++
		}
	}
	return n
}

func readCharData(dec *xml.Decoder) (string, error) {
	var b strings.Builder
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", err
		}
		switch t := tok.(type) {
		case xml.CharData:
			b.Write(t)
		case xml.EndElement:
			return b.String(), nil
		case xml.Comment:
		default:
			return "", fmt.Errorf("unexpected %T inside plist text", tok)
		}
	}
}
