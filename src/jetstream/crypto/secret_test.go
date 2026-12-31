package crypto

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

var testSecretKey = []byte("0123456789abcdef0123456789abcdef")

func TestSealSecretRoundTrip(t *testing.T) {
	sealed, err := SealSecret(testSecretKey, "s3cret-value")
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(sealed, sealedSecretPrefix))
	require.NotContains(t, sealed, "s3cret-value")

	plain, legacy, err := OpenSecret(testSecretKey, sealed)
	require.NoError(t, err)
	require.False(t, legacy)
	require.Equal(t, "s3cret-value", plain)

	// A different key cannot read it as the original text.
	other := []byte("fedcba9876543210fedcba9876543210")
	got, _, err := OpenSecret(other, sealed)
	if err == nil {
		require.NotEqual(t, "s3cret-value", got)
	}

	plain, legacy, err = OpenSecret(testSecretKey, "old-plain")
	require.NoError(t, err)
	require.True(t, legacy)
	require.Equal(t, "old-plain", plain)
}
