package monocular

import (
	"errors"
	"io"
)

// Settings for the size limits on Helm repository downloads. The defaults
// are well above real repositories and charts.
const (
	// maxIndexBytesEnvVar limits a repository's index.yaml.
	maxIndexBytesEnvVar = "HELM_MAX_INDEX_BYTES"
	// maxChartBytesEnvVar limits a chart archive download.
	maxChartBytesEnvVar = "HELM_MAX_CHART_BYTES"
	// maxChartFileBytesEnvVar limits each file read out of a chart archive
	// (Chart.yaml, README.md, values.yaml, values.schema.json).
	maxChartFileBytesEnvVar = "HELM_MAX_CHART_FILE_BYTES"
	// maxIconBytesEnvVar limits a chart icon download.
	maxIconBytesEnvVar = "HELM_MAX_ICON_BYTES"

	defaultMaxIndexBytes     int64 = 128 << 20
	defaultMaxChartBytes     int64 = 256 << 20
	defaultMaxChartFileBytes int64 = 32 << 20
	defaultMaxIconBytes      int64 = 16 << 20
)

var errTooLarge = errors.New("the download is larger than the size limit")

// limitedBody reads at most max bytes of r. Reading past the limit fails with
// errTooLarge rather than ending quietly, so a truncated file is not used.
func limitedBody(r io.Reader, max int64) io.Reader {
	return &limitedReader{r: r, left: max}
}

type limitedReader struct {
	r    io.Reader
	left int64
}

func (l *limitedReader) Read(p []byte) (int, error) {
	if l.left <= 0 {
		// At the limit: only an end of input is acceptable.
		var one [1]byte
		n, err := l.r.Read(one[:])
		if n > 0 {
			return 0, errTooLarge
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
