package cfapppush

import (
	"errors"
	"io"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

// Settings for the size and time limits on an app push. The defaults are
// generous enough for large applications; operators can raise or lower them.
const (
	// MaxMessageBytesEnvVar is the largest single WebSocket message the push
	// socket accepts. Each uploaded file arrives as one message, so this is
	// also the largest single file.
	MaxMessageBytesEnvVar = "CF_PUSH_MAX_MESSAGE_BYTES"
	// MaxUploadFilesEnvVar is the most files (and archive entries) in one push.
	MaxUploadFilesEnvVar = "CF_PUSH_MAX_FILES"
	// MaxUploadBytesEnvVar is the most bytes in one push, counted over every
	// uploaded file or every extracted archive entry.
	MaxUploadBytesEnvVar = "CF_PUSH_MAX_BYTES"
	// UploadTimeoutMinsEnvVar is how long the source upload may take.
	UploadTimeoutMinsEnvVar = "CF_PUSH_UPLOAD_TIMEOUT_MINS"

	// GitTimeoutMinsEnvVar is how long each git command of a clone may run.
	GitTimeoutMinsEnvVar = "CF_PUSH_GIT_TIMEOUT_MINS"
	// GitMaxRedirectsEnvVar is how many redirects of a repository URL a
	// clone follows (each one is checked before the next).
	GitMaxRedirectsEnvVar = "CF_PUSH_GIT_MAX_REDIRECTS"

	defaultGitTimeout = 10 * time.Minute

	defaultMaxMessageBytes = 512 << 20
	defaultMaxUploadFiles  = 50000
	defaultMaxUploadBytes  = 2 << 30
	defaultUploadTimeout   = 60 * time.Minute
)

// uploadLimits holds the resolved limits for one push.
type uploadLimits struct {
	MaxMessageBytes int64
	MaxFiles        int64
	MaxBytes        int64
	Timeout         time.Duration
	GitTimeout      time.Duration
	GitMaxRedirects int
}

func defaultUploadLimits() uploadLimits {
	return uploadLimits{
		MaxMessageBytes: defaultMaxMessageBytes,
		MaxFiles:        defaultMaxUploadFiles,
		MaxBytes:        defaultMaxUploadBytes,
		Timeout:         defaultUploadTimeout,
		GitTimeout:      defaultGitTimeout,
		GitMaxRedirects: defaultGitMaxRedirects,
	}
}

// loadUploadLimits reads the limits from the configuration, using the
// defaults for any that are unset or not a positive number.
func loadUploadLimits(v *env.VarSet) uploadLimits {
	d := defaultUploadLimits()
	return uploadLimits{
		MaxMessageBytes: v.Int(MaxMessageBytesEnvVar, d.MaxMessageBytes),
		MaxFiles:        v.Int(MaxUploadFilesEnvVar, d.MaxFiles),
		MaxBytes:        v.Int(MaxUploadBytesEnvVar, d.MaxBytes),
		Timeout:         time.Duration(v.Int(UploadTimeoutMinsEnvVar, int64(d.Timeout/time.Minute))) * time.Minute,
		GitTimeout:      time.Duration(v.Int(GitTimeoutMinsEnvVar, int64(d.GitTimeout/time.Minute))) * time.Minute,
		GitMaxRedirects: int(v.Int(GitMaxRedirectsEnvVar, int64(d.GitMaxRedirects))),
	}
}

var errUploadTooLarge = errors.New("the application source is larger than the push size limit")

// byteBudget counts bytes against a total limit.
type byteBudget struct{ left int64 }

// take uses n bytes of the budget and reports whether they fitted.
func (b *byteBudget) take(n int64) bool {
	if n > b.left {
		b.left = 0
		return false
	}
	b.left -= n
	return true
}

// copyWithin copies src to dst, failing with errUploadTooLarge once more than
// the budget's remaining bytes would be written.
func (b *byteBudget) copyWithin(dst io.Writer, src io.Reader) error {
	n, err := io.Copy(dst, io.LimitReader(src, b.left+1))
	if !b.take(n) {
		return errUploadTooLarge
	}
	return err
}
