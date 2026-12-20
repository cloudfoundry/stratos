package kubernetes

import (
	"context"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"

	"helm.sh/helm/v4/pkg/release"
	"helm.sh/helm/v4/pkg/release/common"
	releasev1 "helm.sh/helm/v4/pkg/release/v1"
	"helm.sh/helm/v4/pkg/storage/driver"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

// storeRelease saves a release the way Helm does, through an unbounded driver.
func storeRelease(t *testing.T, cs *fake.Clientset, name, manifest string) {
	t.Helper()
	d := driver.NewSecrets(cs.CoreV1().Secrets("ns"))
	rel := &releasev1.Release{Name: name, Version: 1, Namespace: "ns", Manifest: manifest,
		Info: &releasev1.Info{Status: common.StatusDeployed}}
	if err := d.Create("sh.helm.release.v1."+name+".v1", rel); err != nil {
		t.Fatal(err)
	}
}

// bounded returns a driver reading through the limit.
func bounded(cs *fake.Clientset, limit int64) *driver.Secrets {
	return driver.NewSecrets(boundedSecrets{SecretInterface: cs.CoreV1().Secrets("ns"), maxBytes: limit})
}

// A release that unzips to more than the limit is an error to read, while a
// release under the limit reads as before.
func TestReleaseOverTheLimitIsNotRead(t *testing.T) {
	cs := fake.NewSimpleClientset()
	// Compresses to a few hundred bytes but is 200 KiB once unzipped
	storeRelease(t, cs, "big", strings.Repeat("a", 200<<10))
	storeRelease(t, cs, "small", "kind: ConfigMap")

	d := bounded(cs, 64<<10)
	if _, err := d.Get("sh.helm.release.v1.big.v1"); err == nil {
		t.Fatal("the oversized release was read")
	}
	rel, err := d.Get("sh.helm.release.v1.small.v1")
	if err != nil || rel.(*releasev1.Release).Name != "small" {
		t.Fatalf("the small release should read, got %v, %v", rel, err)
	}

	// Listing returns the readable release and leaves the oversized one out
	all, err := d.List(func(release.Releaser) bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 || all[0].(*releasev1.Release).Name != "small" {
		t.Fatalf("want only the small release, got %d", len(all))
	}
}

func TestReleaseUnderTheLimitReadsThroughTheWrapper(t *testing.T) {
	cs := fake.NewSimpleClientset()
	storeRelease(t, cs, "big", strings.Repeat("a", 200<<10))
	if _, err := bounded(cs, 1<<20).Get("sh.helm.release.v1.big.v1"); err != nil {
		t.Fatalf("a release under the limit must read: %v", err)
	}
}

// The wrapper only changes what it returns: the stored Secret is untouched.
func TestOversizedReleaseStaysStored(t *testing.T) {
	cs := fake.NewSimpleClientset()
	storeRelease(t, cs, "big", strings.Repeat("a", 200<<10))
	_, _ = bounded(cs, 1024).Get("sh.helm.release.v1.big.v1")
	s, err := cs.CoreV1().Secrets("ns").Get(context.Background(), "sh.helm.release.v1.big.v1", metav1.GetOptions{})
	if err != nil || len(s.Data["release"]) == 0 {
		t.Fatalf("the stored release was changed: %v", err)
	}
}

func TestMaxReleaseBytesSetting(t *testing.T) {
	if got := maxReleaseBytes(nil); got != 64<<20 {
		t.Fatalf("default = %d, want 64 MiB", got)
	}
	e := env.NewVarSet(env.WithMapLookup(map[string]string{maxReleaseBytesEnv: "1048576"}))
	if got := maxReleaseBytes(e); got != 1<<20 {
		t.Fatalf("got %d, want 1048576", got)
	}
}
