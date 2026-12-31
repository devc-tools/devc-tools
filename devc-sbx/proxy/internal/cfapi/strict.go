package cfapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode/utf8"
)

// maxDepth bounds a judged JSON body's nesting.
const maxDepth = 64

// parseObject reads a JSON object that has one reading only: valid UTF-8, no key twice, nothing
// after it.
func parseObject(b []byte) (map[string]any, error) {
	if !utf8.Valid(b) {
		return nil, errors.New("not UTF-8")
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	v, err := parseValue(dec, 0)
	if err != nil {
		return nil, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errors.New("something follows the JSON object")
	}
	o, ok := v.(map[string]any)
	if !ok {
		return nil, errors.New("not a JSON object")
	}
	return o, nil
}

func parseValue(dec *json.Decoder, depth int) (any, error) {
	if depth > maxDepth {
		return nil, errors.New("nested too deep")
	}
	t, err := dec.Token()
	if err != nil {
		return nil, errors.New("not JSON")
	}
	switch t {
	case json.Delim('{'):
		o := map[string]any{}
		for dec.More() {
			k, err := dec.Token()
			if err != nil {
				return nil, errors.New("not JSON")
			}
			key, ok := k.(string)
			if !ok {
				return nil, errors.New("not JSON")
			}
			if _, dup := o[key]; dup {
				return nil, fmt.Errorf("the key %q is there twice", clip(key))
			}
			if o[key], err = parseValue(dec, depth+1); err != nil {
				return nil, err
			}
		}
		if _, err := dec.Token(); err != nil {
			return nil, errors.New("not JSON")
		}
		return o, nil
	case json.Delim('['):
		l := []any{}
		for dec.More() {
			v, err := parseValue(dec, depth+1)
			if err != nil {
				return nil, err
			}
			l = append(l, v)
		}
		if _, err := dec.Token(); err != nil {
			return nil, errors.New("not JSON")
		}
		return l, nil
	}
	return t, nil
}

// write is a judged value as JSON again.
func write(v any) []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.Encode(v) //nolint:errcheck // values parseValue made
	return bytes.TrimRight(b.Bytes(), "\n")
}

// onlyKeys: o has no key but these. at names o in the message.
func onlyKeys(o map[string]any, at string, keys ...string) error {
	var bad []string
	for k := range o {
		if !slices.Contains(keys, k) {
			bad = append(bad, k)
		}
	}
	if len(bad) == 0 {
		return nil
	}
	slices.Sort(bad)
	return fmt.Errorf("%s: %q is not something the proxy can check, so it is refused", at, clip(strings.Join(bad, ", ")))
}

// str is o[k] as a string; "" and false when it is missing, null or something else.
func str(o map[string]any, k string) (string, bool) {
	s, ok := o[k].(string)
	return s, ok
}

// objects is o[k] as a list of objects; a missing or null one is empty.
func objects(o map[string]any, k, at string) ([]map[string]any, error) {
	v, ok := o[k]
	if !ok || v == nil {
		return nil, nil
	}
	l, ok := v.([]any)
	if !ok {
		return nil, fmt.Errorf("%s.%s is not a list", at, k)
	}
	out := make([]map[string]any, len(l))
	for i, x := range l {
		if out[i], ok = x.(map[string]any); !ok {
			return nil, fmt.Errorf("%s.%s[%d] is not an object", at, k, i)
		}
	}
	return out, nil
}

// object is o[k] as an object; a missing or null one is nil.
func object(o map[string]any, k, at string) (map[string]any, error) {
	v, ok := o[k]
	if !ok || v == nil {
		return nil, nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("%s.%s is not an object", at, k)
	}
	return m, nil
}

// nonEmpty reports whether o[k] holds anything: not missing, null, false, "" or an empty list or
// object.
func nonEmpty(o map[string]any, k string) bool {
	switch v := o[k].(type) {
	case nil:
		return false
	case bool:
		return v
	case string:
		return v != ""
	case []any:
		return len(v) > 0
	case map[string]any:
		return len(v) > 0
	}
	return true
}
