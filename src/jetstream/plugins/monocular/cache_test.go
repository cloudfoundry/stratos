package monocular

import (
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"
)

func TestSafeSegmentNeutralisesTraversal(t *testing.T) {
	cases := map[string]string{
		"..":            "_",
		".":             "_",
		"":              "_",
		"../etc":        ".._etc",
		"a/b":           "a_b",
		"a/../../b":     "a_.._.._b",
		"nginx":         "nginx",
		"1.2.3":         "1.2.3",
		"1.0.0+build.5": "1.0.0_build.5",
	}
	for in, want := range cases {
		if got := safeSegment(in); got != want {
			t.Errorf("safeSegment(%q) = %q, want %q", in, got, want)
		}
	}
}

// A sanitised segment must never let a component escape its parent when joined.
func TestSafeSegmentStaysWithinParent(t *testing.T) {
	base := "/cache/endpoint"
	for _, hostile := range []string{"..", "../..", "../../etc", "a/../../b", "/abs"} {
		joined := path.Join(base, safeSegment(hostile))
		if !strings.HasPrefix(joined, base+"/") {
			t.Errorf("%q escaped base: joined = %q", hostile, joined)
		}
	}
}

func TestParseIconTypesDefaultsAndOverride(t *testing.T) {
	if !parseIconTypes("")["image/png"] || !parseIconTypes("")["image/svg+xml"] {
		t.Fatal("defaults should allow png and svg")
	}
	got := parseIconTypes(" image/png , ")
	if !got["image/png"] || got["image/svg+xml"] || len(got) != 1 {
		t.Fatalf("override not applied: %v", got)
	}
}

func TestIconContentTypeIgnoresExtension(t *testing.T) {
	dir := t.TempDir()
	f := filepath.Join(dir, "icon")
	allowed := parseIconTypes("")
	_ = os.WriteFile(f, []byte("<html><script>alert(1)</script></html>"), 0600)
	if _, ok := iconContentType(f, allowed); ok {
		t.Fatal("html must be refused")
	}
	_ = os.WriteFile(f, []byte(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>`), 0600)
	if ct, ok := iconContentType(f, allowed); !ok || ct != "image/svg+xml" {
		t.Fatalf("svg: %s %v", ct, ok)
	}
	if _, ok := iconContentType(f, parseIconTypes("image/png")); ok {
		t.Fatal("svg should be refused when not listed")
	}
}
