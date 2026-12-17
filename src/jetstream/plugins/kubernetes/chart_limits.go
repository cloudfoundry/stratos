package kubernetes

import (
	"errors"
	"io"
	"net/http"
	"sync"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

const (
	// maxChartBytesEnv names the setting for the largest chart archive the
	// console will download to install or upgrade a release. The same setting
	// limits the chart downloads of the Helm repository browser.
	maxChartBytesEnv = "HELM_MAX_CHART_BYTES"
	// maxConcurrentRendersEnv names the setting for how many chart installs
	// and upgrades may be loading and rendering at once.
	maxConcurrentRendersEnv = "HELM_MAX_CONCURRENT_RENDERS"

	defaultMaxChartBytes       int64 = 256 << 20
	defaultMaxConcurrentRender int64 = 4
)

var errChartTooLarge = errors.New("the chart download is larger than the size limit")

func maxChartBytes(e *env.VarSet) int64 {
	return e.Int(maxChartBytesEnv, defaultMaxChartBytes)
}

// limitedChartBody reads at most max bytes of r. Reading past the limit fails
// with errChartTooLarge rather than ending quietly, so a truncated archive is
// never loaded.
func limitedChartBody(r io.Reader, max int64) io.Reader {
	return &limitedChartReader{r: r, left: max}
}

type limitedChartReader struct {
	r    io.Reader
	left int64
}

func (l *limitedChartReader) Read(p []byte) (int, error) {
	if l.left <= 0 {
		// At the limit: only the end of the input is acceptable
		var one [1]byte
		n, err := l.r.Read(one[:])
		if n > 0 {
			return 0, errChartTooLarge
		}
		return 0, err
	}
	if int64(len(p)) > l.left {
		p = p[:l.left]
	}
	n, err := l.r.Read(p)
	l.left -= int64(n)
	return n, err
}

// renderGate counts the installs and upgrades in progress. Loading and
// rendering a chart happens inside the console process and its memory use
// grows with the chart, so only a few run at once; the rest are told to
// try again.
type renderGate struct {
	mu     sync.Mutex
	active int64
}

var renders renderGate

// acquire takes a place if fewer than max are in use. It returns the function
// that gives the place back, or nil when all places are taken.
func (g *renderGate) acquire(max int64) func() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.active >= max {
		return nil
	}
	g.active++
	var once sync.Once
	return func() {
		once.Do(func() {
			g.mu.Lock()
			g.active--
			g.mu.Unlock()
		})
	}
}

// acquireRender takes a place for one install or upgrade, or returns the
// error to send when the console is busy.
func acquireRender(e *env.VarSet) (func(), error) {
	release := renders.acquire(e.Int(maxConcurrentRendersEnv, defaultMaxConcurrentRender))
	if release == nil {
		err := api.NewJetstreamError("The console is busy installing or upgrading other releases, please try again shortly")
		err.Status = http.StatusServiceUnavailable
		return nil, err
	}
	return release, nil
}
