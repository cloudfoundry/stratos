package monocular

import "testing"

// A chart whose index entry lists no versions used to panic the sync worker.
func TestProcesChartVersionsWithNoVersions(t *testing.T) {
	m := &Monocular{}
	res := m.procesChartVersions("ep", "https://example.test", "repo", "empty", nil)
	if len(res.Charts) != 0 {
		t.Fatalf("expected no charts, got %d", len(res.Charts))
	}
}
