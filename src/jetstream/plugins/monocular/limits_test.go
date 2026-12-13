package monocular

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func TestLimitedBody(t *testing.T) {
	got, err := io.ReadAll(limitedBody(strings.NewReader("12345"), 5))
	if err != nil || string(got) != "12345" {
		t.Fatalf("at the limit = %q, %v", got, err)
	}
	if _, err := io.ReadAll(limitedBody(strings.NewReader("123456"), 5)); err != errTooLarge {
		t.Fatalf("over the limit err = %v, want errTooLarge", err)
	}
}

func TestSizeLimitSettingsDefaultsAndOverrides(t *testing.T) {
	unset := env.NewVarSet()
	if unset.Int(maxIndexBytesEnvVar, defaultMaxIndexBytes) != defaultMaxIndexBytes ||
		unset.Int(maxChartBytesEnvVar, defaultMaxChartBytes) != defaultMaxChartBytes ||
		unset.Int(maxChartFileBytesEnvVar, defaultMaxChartFileBytes) != defaultMaxChartFileBytes ||
		unset.Int(maxIconBytesEnvVar, defaultMaxIconBytes) != defaultMaxIconBytes {
		t.Error("defaults not applied")
	}
	set := env.NewVarSet(env.WithMapLookup(map[string]string{maxIndexBytesEnvVar: "7"}))
	if set.Int(maxIndexBytesEnvVar, defaultMaxIndexBytes) != 7 {
		t.Error("override not read")
	}
}

func chartArchive(t *testing.T, body string) string {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	if err := tw.WriteHeader(&tar.Header{Name: "mychart/values.yaml", Typeflag: tar.TypeReg, Mode: 0600, Size: int64(len(body))}); err != nil {
		t.Fatal(err)
	}
	_, _ = tw.Write([]byte(body))
	_ = tw.Close()
	_ = gz.Close()
	p := filepath.Join(t.TempDir(), "chart.tgz")
	if err := os.WriteFile(p, buf.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestExtractArchiveFilesLimitsEachFile(t *testing.T) {
	archive := chartArchive(t, "0123456789")
	out := t.TempDir()
	if err := extractArchiveFiles(archive, "mychart", out, []string{"values.yaml"}, 10); err != nil {
		t.Fatalf("a file at the limit failed: %v", err)
	}
	out = t.TempDir()
	if err := extractArchiveFiles(archive, "mychart", out, []string{"values.yaml"}, 9); err == nil {
		t.Fatal("a file over the limit must be refused")
	}
	if _, err := os.Stat(filepath.Join(out, "values.yaml")); !os.IsNotExist(err) {
		t.Error("the partial file must be removed")
	}
}
