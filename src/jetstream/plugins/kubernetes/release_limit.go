package kubernetes

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"log/slog"

	v1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	corev1 "k8s.io/client-go/kubernetes/typed/core/v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

const (
	// maxReleaseBytesEnv names the setting for the largest Helm release, once
	// uncompressed, that the console will read.
	maxReleaseBytesEnv = "HELM_MAX_RELEASE_BYTES"
	// defaultMaxReleaseBytes is far above any real release.
	defaultMaxReleaseBytes = 64 << 20

	// releaseSecretKey is the key Helm stores a release under in its Secret.
	releaseSecretKey = "release"
)

var gzipMagic = []byte{0x1f, 0x8b, 0x08}

// maxReleaseBytes is the configured limit on the uncompressed size of one
// release.
func maxReleaseBytes(e *env.VarSet) int64 {
	return e.Int(maxReleaseBytesEnv, defaultMaxReleaseBytes)
}

// boundedSecrets wraps the Secrets Helm keeps its releases in. Helm unzips
// each release in full before it reads it, however large it becomes, so a
// small Secret can expand to a great deal of memory. Reads through this
// wrapper check the unzipped size first. A single release over the limit is
// returned as an error, and one in a list is left out of it, so the release
// shows as unreadable or missing instead of being decoded.
type boundedSecrets struct {
	corev1.SecretInterface
	maxBytes int64
}

// Get returns the Secret, or an error when it holds a release over the limit.
func (b boundedSecrets) Get(ctx context.Context, name string, opts metav1.GetOptions) (*v1.Secret, error) {
	secret, err := b.SecretInterface.Get(ctx, name, opts)
	if err != nil {
		return secret, err
	}
	if !b.withinLimit(secret) {
		return nil, fmt.Errorf("the Helm release is larger than %d bytes (%s)", b.maxBytes, maxReleaseBytesEnv)
	}
	return secret, nil
}

// List returns the Secrets without any that hold a release over the limit.
func (b boundedSecrets) List(ctx context.Context, opts metav1.ListOptions) (*v1.SecretList, error) {
	list, err := b.SecretInterface.List(ctx, opts)
	if err != nil || list == nil {
		return list, err
	}
	kept := list.Items[:0:0]
	for i := range list.Items {
		if b.withinLimit(&list.Items[i]) {
			kept = append(kept, list.Items[i])
		}
	}
	list.Items = kept
	return list, nil
}

func (b boundedSecrets) withinLimit(secret *v1.Secret) bool {
	data, ok := secret.Data[releaseSecretKey]
	if !ok || releaseWithinLimit(data, b.maxBytes) {
		return true
	}
	slog.Warn("a Helm release is larger than the limit and will not be read",
		"secret", secret.Name, "namespace", secret.Namespace, "limitBytes", b.maxBytes, "setting", maxReleaseBytesEnv)
	return false
}

// releaseWithinLimit reports whether a stored release, as Helm would decode
// it, is no larger than limit bytes. A value that does not decode is within
// the limit: Helm rejects it itself.
func releaseWithinLimit(stored []byte, limit int64) bool {
	raw, err := base64.StdEncoding.DecodeString(string(stored))
	if err != nil {
		return true
	}
	if len(raw) <= 3 || !bytes.Equal(raw[:3], gzipMagic) {
		return int64(len(raw)) <= limit
	}
	zr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return true
	}
	defer func() { _ = zr.Close() }()
	n, err := io.Copy(io.Discard, io.LimitReader(zr, limit+1))
	return err != nil || n <= limit
}
