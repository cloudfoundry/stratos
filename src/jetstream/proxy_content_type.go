package main

import (
	"mime"
	"strings"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

// proxiedTypes are the media types the single-request proxy passes on as the
// endpoint sent them. The proxied body belongs to the endpoint, but it is
// written on the Stratos origin; a type that a browser renders as a document
// (HTML, XHTML, SVG, XML, script) would be a page there. Types that cannot
// be rendered that way keep working, so a PDF, an image or a download still
// opens as before.
var proxiedTypes = map[string]bool{
	"application/json":                  true,
	"application/octet-stream":          true,
	"application/pdf":                   true,
	"application/postscript":            true,
	"application/zip":                   true,
	"application/gzip":                  true,
	"application/x-gzip":                true,
	"application/x-tar":                 true,
	"application/x-yaml":                true,
	"application/yaml":                  true,
	"application/x-ndjson":              true,
	"application/x-www-form-urlencoded": true,
	"text/plain":                        true,
	"text/csv":                          true,
	"text/yaml":                         true,
	"text/x-yaml":                       true,
	"text/markdown":                     true,
	"image/png":                         true,
	"image/jpeg":                        true,
	"image/gif":                         true,
	"image/webp":                        true,
	"image/avif":                        true,
	"image/bmp":                         true,
	"image/x-icon":                      true,
	"image/vnd.microsoft.icon":          true,
}

// proxiedTypePrefixes are whole families that hold no document type.
var proxiedTypePrefixes = []string{"audio/", "video/", "font/"}

// proxiedContentType returns the Content-Type to send with a proxied body,
// or "" when the endpoint's type is not one to pass on. extra holds more
// media types the operator allows (PROXY_EXTRA_RESPONSE_CONTENT_TYPES).
func proxiedContentType(declared, extra string) string {
	mediaType, _, err := mime.ParseMediaType(declared)
	if err != nil {
		return ""
	}
	allowed := proxiedTypes[mediaType] || strings.HasSuffix(mediaType, "+json")
	for _, prefix := range proxiedTypePrefixes {
		allowed = allowed || strings.HasPrefix(mediaType, prefix)
	}
	for _, t := range strings.Split(extra, ",") {
		allowed = allowed || (strings.TrimSpace(strings.ToLower(t)) == mediaType)
	}
	if !allowed {
		return ""
	}
	return declared
}

// setProxiedContentType sets the type headers for a proxied body. An empty
// body gets none. Otherwise the endpoint's type is kept when it is one that
// proxiedContentType passes on, and the body is sent as
// application/octet-stream when it is not or when none was given (the
// browser would otherwise guess one from the content). Every such answer
// carries nosniff, and, except for a PDF (a browser's viewer does not run
// under a sandbox), a policy that allows nothing and sandboxes the answer.
func (p *portalProxy) setProxiedContentType(c *echo.Context, res *api.CNSIRequest) {
	if len(res.Response) == 0 {
		return
	}
	h := c.Response().Header()
	contentType := proxiedContentType(res.ResponseContentType, p.GetConfig().ProxyExtraContentTypes)
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	h.Set("Content-Type", contentType)
	h.Set("X-Content-Type-Options", "nosniff")
	if mediaType, _, _ := mime.ParseMediaType(contentType); mediaType != "application/pdf" {
		h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	}
}
