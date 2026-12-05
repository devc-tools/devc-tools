package proxy

import (
	"context"
	"encoding/base64"
	"net/http"
	"testing"
)

const testPH = "devcsbx_0123456789abcdefghijABCDEFGHIJ0123456789"

func basic(s string) string { return "Basic " + base64.StdEncoding.EncodeToString([]byte(s)) }

func TestPlaceholderRecognition(t *testing.T) {
	for _, c := range []struct {
		v    string
		want authKind
	}{
		{basic("x-access-token:" + testPH), authPlaceholder},
		{basic(testPH + ":x-oauth-basic"), authPlaceholder},
		{basic(testPH + ":"), authPlaceholder},
		{"basic " + base64.StdEncoding.EncodeToString([]byte("u:"+testPH)), authPlaceholder},
		{"token " + testPH, authPlaceholder},
		{"Bearer " + testPH, authPlaceholder},
		{"bearer  " + testPH + " ", authPlaceholder},
		{basic("x-access-token:ghp_other"), authNone},
		{"token ghp_other", authNone},
		{"Bearer ghp_other", authNone},
		{"Digest " + testPH, authMangled},
		{"token " + testPH + "x", authMangled},
		{basic("x:" + testPH + "x"), authMangled},
		{basic("x:prefix" + testPH), authMangled},
		{testPH, authMangled},
		{"", authNone},
	} {
		h := http.Header{}
		if c.v != "" {
			h.Set("Authorization", c.v)
		}
		if got := authState(h, testPH); got != c.want {
			t.Errorf("authState(%q) = %v, want %v", c.v, got, c.want)
		}
	}

	// Two Authorization headers, one with the placeholder: never injected for, and stripped.
	h := http.Header{}
	h.Add("Authorization", "token "+testPH)
	h.Add("Authorization", "token other")
	if got := authState(h, testPH); got != authMangled {
		t.Errorf("two headers: %v", got)
	}
	stripPlaceholder(h, testPH)
	if v := h.Values("Authorization"); len(v) != 1 || v[0] != "token other" {
		t.Errorf("strip kept %q", v)
	}
	h = http.Header{"Authorization": {basic("x:" + testPH)}}
	stripPlaceholder(h, testPH)
	if _, ok := h["Authorization"]; ok {
		t.Error("placeholder not stripped")
	}
}

func TestGuardedDialerRefusesLoopback(t *testing.T) {
	for _, addr := range []string{"127.0.0.1:1", "[::1]:1", "0.0.0.0:1"} {
		c, err := guardedDialer().DialContext(context.Background(), "tcp", addr)
		if err == nil {
			c.Close()
			t.Errorf("dialed %s", addr)
		}
	}
}
