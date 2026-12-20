package kubernetes

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"helm.sh/helm/v4/pkg/chart/common"
	chart "helm.sh/helm/v4/pkg/chart/v2"
	"helm.sh/helm/v4/pkg/chart/v2/loader"
	chartutil "helm.sh/helm/v4/pkg/chart/v2/util"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

// An archive over the limit fails to load; one under it loads.
func TestChartOverTheDownloadLimitDoesNotLoad(t *testing.T) {
	// Incompressible content, so the archive really is large
	data := make([]byte, 64<<10)
	for i := range data {
		data[i] = byte(i*131 + i>>8)
	}
	c := &chart.Chart{
		Metadata:  &chart.Metadata{Name: "demo", Version: "0.1.0", APIVersion: "v2"},
		Templates: []*common.File{{Name: "templates/cm.yaml", Data: data}},
	}
	path, err := chartutil.Save(c, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Clean(path))
	if err != nil {
		t.Fatal(err)
	}

	if _, err := loader.LoadArchive(limitedChartBody(bytes.NewReader(b), int64(len(b))/2)); err == nil {
		t.Fatal("a chart over the limit was loaded")
	}
	if _, err := loader.LoadArchive(limitedChartBody(bytes.NewReader(b), int64(len(b)))); err != nil {
		t.Fatalf("a chart exactly at the limit must load: %v", err)
	}
}

func TestLimitedChartBodyReportsTheLimit(t *testing.T) {
	_, err := io.ReadAll(limitedChartBody(strings.NewReader("0123456789"), 4))
	if !errors.Is(err, errChartTooLarge) {
		t.Fatalf("got %v, want errChartTooLarge", err)
	}
	got, err := io.ReadAll(limitedChartBody(strings.NewReader("0123"), 4))
	if err != nil || string(got) != "0123" {
		t.Fatalf("a body at the limit must read whole, got %q, %v", got, err)
	}
}

func TestChartLimitSettings(t *testing.T) {
	if got := maxChartBytes(nil); got != 256<<20 {
		t.Fatalf("default = %d", got)
	}
	e := env.NewVarSet(env.WithMapLookup(map[string]string{maxChartBytesEnv: "1000"}))
	if got := maxChartBytes(e); got != 1000 {
		t.Fatalf("got %d, want 1000", got)
	}
}

func TestRenderGateRefusesOverTheLimit(t *testing.T) {
	var g renderGate
	r1, r2 := g.acquire(2), g.acquire(2)
	if r1 == nil || r2 == nil {
		t.Fatal("two places should be free")
	}
	if g.acquire(2) != nil {
		t.Fatal("a third place was given out")
	}
	r1()
	r1() // giving a place back twice must not free a second one
	if g.acquire(2) == nil {
		t.Fatal("a returned place should be free")
	}
	if g.acquire(2) != nil {
		t.Fatal("a double release freed an extra place")
	}
}

// With every place taken the error is a 503 with a message to retry, and the
// limit comes from the setting.
func TestAcquireRenderBusy(t *testing.T) {
	e := env.NewVarSet(env.WithMapLookup(map[string]string{maxConcurrentRendersEnv: "1"}))
	release, err := acquireRender(e)
	if err != nil {
		t.Fatal(err)
	}
	defer release()

	_, err = acquireRender(e)
	var je api.JetstreamError
	if !errors.As(err, &je) || je.Status != http.StatusServiceUnavailable {
		t.Fatalf("got %v, want a 503", err)
	}
}
