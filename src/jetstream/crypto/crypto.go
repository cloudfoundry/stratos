package crypto

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"sync/atomic"

	"golang.org/x/crypto/bcrypt"
)

// DefaultMaxConcurrentHashes is how many password hashes or checks may run at
// the same time unless SetMaxConcurrentHashes says otherwise.
const DefaultMaxConcurrentHashes = 4

// hashSlots holds one token for every password hash or check that is running.
// A hash at this cost keeps a processor busy for about a second, so a burst
// of them is made to wait for a free slot.
var hashSlots atomic.Pointer[chan struct{}]

func init() { SetMaxConcurrentHashes(DefaultMaxConcurrentHashes) }

// SetMaxConcurrentHashes sets how many password hashes and checks may run at
// once; a value below 1 means DefaultMaxConcurrentHashes. Call it before the
// server starts taking requests.
func SetMaxConcurrentHashes(n int) {
	if n < 1 {
		n = DefaultMaxConcurrentHashes
	}
	slots := make(chan struct{}, n)
	hashSlots.Store(&slots)
}

// holdHashSlot waits for a free slot and returns the function that gives it back.
func holdHashSlot() func() {
	slots := *hashSlots.Load()
	slots <- struct{}{}
	return func() { <-slots }
}

// See: https://github.com/gorilla/csrf/blob/a8abe8abf66db8f4a9750d76ba95b4021a354757/helpers.go
// generateRandomBytes returns securely generated random bytes.
// It will return an error if the system's secure random number generator fails to function correctly.
func GenerateRandomBytes(n int) ([]byte, error) {
	b := make([]byte, n)
	_, err := rand.Read(b)
	// err == nil only if len(b) == n
	if err != nil {
		return nil, err
	}

	return b, nil

}

// HashPassword accepts a plaintext password string and generates a salted hash
func HashPassword(password string) ([]byte, error) {
	defer holdHashSlot()()
	bytes, err := bcrypt.GenerateFromPassword([]byte(password), 14)
	return bytes, err
}

// dummyPasswordHash is a valid bcrypt hash, at the same cost HashPassword
// uses, of a password nobody has. A login for an unknown user is checked
// against it so that it takes as long as one for a known user.
var dummyPasswordHash = []byte("$2a$14$HLhW286Vk8ambZRKaL3hGOQzonnrSU5/JeSlZXAURRwPB.vdjZY32")

// BurnPasswordCheck spends the time of one password check without any user's
// hash. The result is always a failure.
func BurnPasswordCheck(password string) error {
	defer holdHashSlot()()
	_ = bcrypt.CompareHashAndPassword(dummyPasswordHash, []byte(password))
	return bcrypt.ErrMismatchedHashAndPassword
}

// CheckPasswordHash accepts a bcrypt salted hash and plaintext password.
// It verifies the password against the salted hash
func CheckPasswordHash(password string, hash []byte) error {
	defer holdHashSlot()()
	err := bcrypt.CompareHashAndPassword(hash, []byte(password))
	return err
}

// HashAPIKey returns a hex-encoded HMAC-SHA256 of an API key secret, keyed with
// the server's encryption key as a pepper. API keys are high-entropy random
// tokens, so a fast keyed hash is appropriate (unlike low-entropy user
// passwords, which use bcrypt) and it preserves the indexed exact-match lookup
// used to authenticate a key. Peppering with a key held outside the database
// means a database dump alone cannot verify guessed secrets. Note: the hash is
// tied to the encryption key, so changing that key invalidates stored API keys.
func HashAPIKey(key []byte, secret string) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(secret))
	return hex.EncodeToString(mac.Sum(nil))
}

// Note:
// When it's time to store the encrypted token in PostgreSQL, it's gets a bit
// hairy. The encrypted token is binary data, not really text data, which
// typically has a character set, unlike binary data. Generally speaking, it
// comes down to one of two choices: store it in a bytea column, and deal with
// some funkiness; or store it in a text column and make sure to base64 encode
// it going in and decode it coming out.
// https://wiki.postgresql.org/wiki/BinaryFilesInDB
// http://engineering.pivotal.io/post/ByteA_versus_TEXT_in_PostgreSQL/
// I chose option 1.

// EncryptToken - Encrypt a token being
func EncryptToken(key []byte, t string) ([]byte, error) {
	slog.Debug("encryptToken")
	var plaintextToken = []byte(t)
	ciphertextToken, err := Encrypt(key, plaintextToken)
	if err != nil {
		const msg = "unable to encrypt token"
		slog.Error(msg, "error", err)
		return nil, fmt.Errorf("%s: %w", msg, err)
	}

	return ciphertextToken, nil
}

// DecryptToken - Decrypt a token
func DecryptToken(key, t []byte) (string, error) {
	slog.Debug("decryptToken")
	plaintextToken, err := Decrypt(key, t)
	if err != nil {
		const msg = "unable to decrypt token"
		slog.Error(msg, "error", err)
		return "", fmt.Errorf("%s: %w", msg, err)
	}

	return string(plaintextToken), nil
}
