package ratelimit

import (
	"testing"
	"time"
)

func TestPerMinuteWindow(t *testing.T) {
	now := time.Unix(1000, 0)
	l := New(2, 10)
	l.now = func() time.Time { return now }
	for i := 0; i < 2; i++ {
		release, _, ok := l.Acquire("a")
		if !ok {
			t.Fatalf("request %d refused", i)
		}
		release()
	}
	if _, reason, ok := l.Acquire("a"); ok || reason == "" {
		t.Fatal("third request in the same minute must be refused")
	}
	if _, _, ok := l.Acquire("b"); !ok {
		t.Fatal("other keys are independent")
	}
	now = now.Add(61 * time.Second)
	if _, _, ok := l.Acquire("a"); !ok {
		t.Fatal("window must slide")
	}
}

func TestConcurrency(t *testing.T) {
	l := New(100, 1)
	release, _, ok := l.Acquire("a")
	if !ok {
		t.Fatal("first request refused")
	}
	if _, _, ok := l.Acquire("a"); ok {
		t.Fatal("second concurrent request must be refused")
	}
	release()
	release() // idempotente
	if _, _, ok := l.Acquire("a"); !ok {
		t.Fatal("slot must be released")
	}
	if _, _, ok := l.Acquire("a"); ok {
		t.Fatal("double release must not free two slots")
	}
}
