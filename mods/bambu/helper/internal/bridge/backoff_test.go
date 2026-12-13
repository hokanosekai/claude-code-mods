package bridge

import (
	"testing"
	"time"
)

func TestBackoffSchedule(t *testing.T) {
	want := []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second, 16 * time.Second, 30 * time.Second, 30 * time.Second}
	for i, w := range want {
		if got := Backoff(i + 1); got != w {
			t.Fatalf("attempt %d: got %v want %v", i+1, got, w)
		}
	}
}

func TestRetryPhase(t *testing.T) {
	start := time.Unix(0, 0)
	if c, d := RetryPhase(start, start.Add(time.Minute), 3); c != "reconnecting" || d != 4*time.Second {
		t.Fatalf("got %s %v", c, d)
	}
	if c, d := RetryPhase(start, start.Add(6*time.Minute), 12); c != "offline" || d != time.Minute {
		t.Fatalf("got %s %v", c, d)
	}
}
