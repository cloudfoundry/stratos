package crypto

import (
	"encoding/base64"
	"errors"
	"strings"
)

// sealedSecretPrefix marks a secret in a text column that is encrypted with
// ENCRYPTION_KEY. A value without it is a legacy plaintext value.
const sealedSecretPrefix = "enc1:"

// SealSecret encrypts a secret for storage in a text column.
func SealSecret(key []byte, plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	ct, err := EncryptToken(key, plain)
	if err != nil {
		return "", err
	}
	return sealedSecretPrefix + base64.StdEncoding.EncodeToString(ct), nil
}

// OpenSecret reverses SealSecret. legacy is true for a value stored as plain
// text, which is returned unchanged.
func OpenSecret(key []byte, stored string) (plain string, legacy bool, err error) {
	if !strings.HasPrefix(stored, sealedSecretPrefix) {
		return stored, true, nil
	}
	ct, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, sealedSecretPrefix))
	if err != nil {
		return "", false, errors.New("the stored value is not valid")
	}
	plain, err = DecryptToken(key, ct)
	if err != nil {
		return "", false, err
	}
	return plain, false, nil
}
