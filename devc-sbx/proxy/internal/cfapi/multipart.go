package cfapi

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"strings"
	"unicode/utf8"
)

// maxParts bounds a judged multipart body's parts (a worker's modules).
const maxParts = 20000

// part is one form-data part.
type part struct {
	name, filename, ctype string
	hasFile               bool
	data                  []byte
}

// parseForm reads a multipart/form-data body: every part named, no name twice (nor two that differ
// in case only), no header but its disposition and type.
func parseForm(body []byte, boundary string) ([]*part, error) {
	mr := multipart.NewReader(bytes.NewReader(body), boundary)
	var out []*part
	seen := map[string]bool{}
	for {
		p, err := mr.NextRawPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errors.New("not a multipart form the proxy can read")
		}
		x, err := readPart(p)
		if err != nil {
			return nil, err
		}
		if k := strings.ToLower(x.name); seen[k] {
			return nil, fmt.Errorf("the part %q is there twice", clip(x.name))
		} else {
			seen[k] = true
		}
		if out = append(out, x); len(out) > maxParts {
			return nil, errors.New("too many parts")
		}
	}
	if len(out) == 0 {
		return nil, errors.New("a multipart form with no parts")
	}
	return out, nil
}

func readPart(p *multipart.Part) (*part, error) {
	for k, v := range p.Header {
		if (k != "Content-Disposition" && k != "Content-Type") || len(v) != 1 {
			return nil, fmt.Errorf("a part with the header %q is refused", clip(k))
		}
	}
	disp, params, err := mime.ParseMediaType(p.Header.Get("Content-Disposition"))
	if err != nil || disp != "form-data" || params["name"] == "" {
		return nil, errors.New("a part that is not a named form field")
	}
	x := &part{name: params["name"], ctype: p.Header.Get("Content-Type")}
	x.filename, x.hasFile = params["filename"]
	for k := range params {
		if k != "name" && k != "filename" {
			return nil, fmt.Errorf("a part with the parameter %q is refused", clip(k))
		}
	}
	for _, s := range []string{x.name, x.filename, x.ctype} {
		if !utf8.ValidString(s) || strings.ContainsFunc(s, func(r rune) bool { return r < ' ' || r == 0x7f }) {
			return nil, errors.New("a part with a control character in its name")
		}
	}
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(x.ctype)), "multipart/") {
		return nil, errors.New("a part that is a form of its own")
	}
	if strings.ContainsAny(x.name+x.filename, "\"\\") {
		return nil, errors.New("a part with a quote or a backslash in its name")
	}
	if x.data, err = io.ReadAll(p); err != nil {
		return nil, errors.New("a multipart form that ends early")
	}
	return x, nil
}

// writeForm writes the parts as a new form with a boundary of its own.
func writeForm(parts []*part) (body []byte, boundary string) {
	var r [24]byte
	rand.Read(r[:]) //nolint:errcheck // never fails
	boundary = "----devcsbx" + hex.EncodeToString(r[:])
	size := 0
	for _, p := range parts {
		size += len(p.data) + len(p.name) + len(p.filename) + len(p.ctype) + 200
	}
	b := bytes.NewBuffer(make([]byte, 0, size))
	for _, p := range parts {
		fmt.Fprintf(b, "--%s\r\nContent-Disposition: form-data; name=\"%s\"", boundary, p.name)
		if p.hasFile {
			fmt.Fprintf(b, "; filename=\"%s\"", p.filename)
		}
		if p.ctype != "" {
			fmt.Fprintf(b, "\r\nContent-Type: %s", p.ctype)
		}
		b.WriteString("\r\n\r\n")
		b.Write(p.data)
		b.WriteString("\r\n")
	}
	fmt.Fprintf(b, "--%s--\r\n", boundary)
	return b.Bytes(), boundary
}

// formBoundary is the boundary of a multipart/form-data Content-Type.
func formBoundary(ctype string) (string, error) {
	mt, params, err := mime.ParseMediaType(ctype)
	if err != nil || mt != "multipart/form-data" || params["boundary"] == "" {
		return "", errors.New("not a multipart form")
	}
	return params["boundary"], nil
}

// innerBoundary is the boundary of a form carried as a part's data (Pages' _worker.bundle), which
// has no Content-Type: its first line is "--<boundary>".
func innerBoundary(data []byte) (string, error) {
	line, _, ok := bytes.Cut(data, []byte("\r\n"))
	b, dashes := bytes.CutPrefix(line, []byte("--"))
	if !ok || !dashes || len(b) == 0 || len(b) > 70 {
		return "", errors.New("not a multipart form")
	}
	for _, c := range b {
		if c <= ' ' || c > '~' {
			return "", errors.New("not a multipart form")
		}
	}
	return string(b), nil
}
