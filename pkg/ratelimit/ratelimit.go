// Package ratelimit implementa limites de requisições e de concorrência por
// usuário.
package ratelimit

import (
	"sync"
	"time"
)

// Limiter aplica uma janela deslizante de um minuto para requisições e um
// teto de concorrência por chave. É seguro para uso concorrente.
type Limiter struct {
	mu            sync.Mutex
	perMinute     int
	maxConcurrent int
	hits          map[string][]time.Time
	active        map[string]int
	now           func() time.Time
}

// New retorna um limitador.
func New(perMinute, maxConcurrent int) *Limiter {
	return &Limiter{
		perMinute:     perMinute,
		maxConcurrent: maxConcurrent,
		hits:          map[string][]time.Time{},
		active:        map[string]int{},
		now:           time.Now,
	}
}

// Acquire registra uma requisição para key. Retorna uma função de liberação,
// ou ok=false com um motivo quando um limite é excedido.
func (l *Limiter) Acquire(key string) (release func(), reason string, ok bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	cutoff := now.Add(-time.Minute)
	recent := l.hits[key][:0]
	for _, t := range l.hits[key] {
		if t.After(cutoff) {
			recent = append(recent, t)
		}
	}
	l.hits[key] = recent
	if len(recent) >= l.perMinute {
		return nil, "too many requests per minute", false
	}
	if l.active[key] >= l.maxConcurrent {
		return nil, "too many concurrent requests", false
	}
	l.hits[key] = append(recent, now)
	l.active[key]++
	var once sync.Once
	return func() {
		once.Do(func() {
			l.mu.Lock()
			defer l.mu.Unlock()
			l.active[key]--
			if l.active[key] <= 0 {
				delete(l.active, key)
			}
		})
	}, "", true
}
