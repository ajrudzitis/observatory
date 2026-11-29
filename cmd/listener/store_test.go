package main

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"observatory/internal/protocol"
)

type competingStore struct {
	objectStore
	concurrent protocol.Minute
	conflicted bool
}

func (s *competingStore) put(ctx context.Context, key string, data []byte, etag string) error {
	if !s.conflicted {
		s.conflicted = true
		if err := storeReport(ctx, s.objectStore, []protocol.Minute{s.concurrent}); err != nil {
			return err
		}
	}
	return s.objectStore.put(ctx, key, data, etag)
}

func TestStoreReportMergesConcurrentAndRepeatedPartialMinutes(t *testing.T) {
	ctx := context.Background()
	at := protocol.HourStart(time.Now().Unix())
	first := protocol.Minute{At: at, Samples: [60]int{30000, -1}}
	second := protocol.Minute{At: at, Samples: [60]int{45000, 0, 50000}}
	nextMinute := protocol.Minute{At: at + 60, Samples: [60]int{60000}}
	store := &competingStore{objectStore: &localStore{dir: t.TempDir()}, concurrent: first}
	for range 2 {
		if err := storeReport(ctx, store, []protocol.Minute{nextMinute, second}); err != nil {
			t.Fatal(err)
		}
	}
	data, _, err := store.get(ctx, protocol.HourKey(at))
	if err != nil {
		t.Fatal(err)
	}
	var hour protocol.Hour
	if err := json.Unmarshal(data, &hour); err != nil {
		t.Fatal(err)
	}
	first.Samples[2] = 50000
	want := []protocol.Minute{first, nextMinute}
	if !store.conflicted || !reflect.DeepEqual(hour.Minutes, want) {
		t.Fatalf("got %v, want %v", hour.Minutes, want)
	}
}
