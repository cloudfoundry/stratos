package main

import "testing"

func TestPathWithinBase(t *testing.T) {
	cases := []struct {
		base, req string
		want      bool
	}{
		{"", "/v2/info", true},
		{"/", "/v2/info", true},
		{"/api", "/api/v1/pods", true},
		{"/api", "/api", true},
		{"/api/", "/api/v1", true},
		{"/api", "/api/../admin", false},
		{"/api", "/api/..", false},
		{"/api", "/apix/v1", false},
		{"/api/v1", "/api/v1/../v2", false},
	}
	for _, tc := range cases {
		if got := pathWithinBase(tc.base, tc.req); got != tc.want {
			t.Errorf("pathWithinBase(%q, %q) = %v, want %v", tc.base, tc.req, got, tc.want)
		}
	}
}

func TestHasDotDotSegment(t *testing.T) {
	cases := map[string]bool{
		"/a/b":     false,
		"/a/../b":  true,
		"/a/..":    true,
		"/..":      true,
		"/a/..b":   false,
		"/a/b..":   false,
		"/a/.../b": false,
	}
	for in, want := range cases {
		if got := hasDotDotSegment(in); got != want {
			t.Errorf("hasDotDotSegment(%q) = %v, want %v", in, got, want)
		}
	}
}
