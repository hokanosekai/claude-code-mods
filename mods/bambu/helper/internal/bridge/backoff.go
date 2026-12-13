package bridge

import "time"

const (
	OfflineAfter   = 5 * time.Minute
	OfflineRetry   = time.Minute
	MaxBackoff     = 30 * time.Second
	PushallAfter   = 60 * time.Second
	StaleAfter     = 75 * time.Second
	EmitEvery      = 500 * time.Millisecond
	ConnectTimeout = 10 * time.Second
)

// Backoff for attempt n (1-based): 1s, 2s, 4s ... capped at 30s.
func Backoff(n int) time.Duration {
	d := time.Second
	for i := 1; i < n; i++ {
		d *= 2
		if d >= MaxBackoff {
			return MaxBackoff
		}
	}
	return d
}

// RetryPhase says what to show and how long to wait, given when failures started and the attempt number.
func RetryPhase(firstFailure, now time.Time, attempt int) (string, time.Duration) {
	if now.Sub(firstFailure) >= OfflineAfter {
		return "offline", OfflineRetry
	}
	return "reconnecting", Backoff(attempt)
}
