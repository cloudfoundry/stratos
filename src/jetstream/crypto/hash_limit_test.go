package crypto

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// No more password checks run at once than the setting allows, and the rest
// wait and still complete.
func TestHashConcurrencyIsCapped(t *testing.T) {
	SetMaxConcurrentHashes(2)
	t.Cleanup(func() { SetMaxConcurrentHashes(0) })
	hash, err := bcrypt.GenerateFromPassword([]byte("pw"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	// Hold both slots, then see that a third check waits.
	rel1, rel2 := holdHashSlot(), holdHashSlot()
	done := make(chan struct{})
	var started atomic.Bool
	go func() {
		started.Store(true)
		_ = CheckPasswordHash("pw", hash)
		close(done)
	}()
	for !started.Load() {
		time.Sleep(time.Millisecond)
	}
	select {
	case <-done:
		t.Fatal("a check ran while every slot was held")
	case <-time.After(100 * time.Millisecond):
	}
	rel1()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the check did not run after a slot was freed")
	}
	rel2()

	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); _ = CheckPasswordHash("pw", hash) }()
	}
	wg.Wait()
}

// Below 1 means the default.
func TestHashConcurrencyDefault(t *testing.T) {
	SetMaxConcurrentHashes(0)
	if got := cap(*hashSlots.Load()); got != DefaultMaxConcurrentHashes {
		t.Fatalf("slots = %d, want %d", got, DefaultMaxConcurrentHashes)
	}
	SetMaxConcurrentHashes(7)
	if got := cap(*hashSlots.Load()); got != 7 {
		t.Fatalf("slots = %d, want 7", got)
	}
	SetMaxConcurrentHashes(0)
}
