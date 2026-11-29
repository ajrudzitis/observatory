package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"time"

	"observatory/internal/protocol"
)

var errConflict = errors.New("object changed")

type objectStore interface {
	get(context.Context, string) ([]byte, string, error)
	put(context.Context, string, []byte, string) error
}

func validReport(minutes []protocol.Minute, now time.Time) bool {
	if len(minutes) == 0 || len(minutes) > 60 {
		return false
	}
	hour := protocol.HourStart(minutes[0].At)
	for _, minute := range minutes {
		if minute.At < now.Add(-protocol.Retention).Unix() || minute.At > now.Add(2*time.Minute).Unix() ||
			minute.At%60 != 0 || protocol.HourStart(minute.At) != hour {
			return false
		}
		for _, sample := range minute.Samples {
			if sample < -1 || sample > 1_000_000 {
				return false
			}
		}
	}
	return true
}

func merge(hour *protocol.Hour, reports []protocol.Minute) bool {
	changed := false
	for _, report := range reports {
		index, found := slices.BinarySearchFunc(hour.Minutes, report, func(a, b protocol.Minute) int {
			return int(a.At - b.At)
		})
		if !found {
			hour.Minutes = slices.Insert(hour.Minutes, index, report)
			changed = true
			continue
		}
		existing := &hour.Minutes[index]
		for second, sample := range report.Samples {
			if existing.Samples[second] == 0 && sample != 0 {
				existing.Samples[second] = sample
				changed = true
			}
		}
	}
	return changed
}

func storeReport(ctx context.Context, objects objectStore, minutes []protocol.Minute) error {
	at := protocol.HourStart(minutes[0].At)
	key := protocol.HourKey(at)
	for attempt := 0; attempt < 3; attempt++ {
		data, etag, err := objects.get(ctx, key)
		if err != nil {
			return err
		}
		hour := protocol.Hour{Version: protocol.Version, At: at}
		if data != nil {
			if err := json.Unmarshal(data, &hour); err != nil {
				return err
			}
			if hour.Version != protocol.Version || hour.At != at {
				return fmt.Errorf("unexpected telemetry format at %s", key)
			}
		}
		if !merge(&hour, minutes) {
			return nil
		}
		data, err = json.Marshal(hour)
		if err != nil {
			return err
		}
		if err := objects.put(ctx, key, data, etag); !errors.Is(err, errConflict) {
			return err
		}
	}
	return errConflict
}

func saveStatus(ctx context.Context, objects objectStore, status protocol.Status) error {
	data, err := json.Marshal(status)
	if err != nil {
		return err
	}
	return objects.put(ctx, "telemetry/status.json", data, "")
}

type localStore struct {
	dir string
	mu  sync.Mutex
}

func (s *localStore) get(_ context.Context, key string) ([]byte, string, error) {
	path := filepath.Join(s.dir, key)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, "*", nil
	}
	if err != nil {
		return nil, "", err
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, "", err
	}
	return data, strconv.FormatInt(info.ModTime().UnixNano(), 10), nil
}

func (s *localStore) put(ctx context.Context, key string, data []byte, etag string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if etag != "" {
		_, current, err := s.get(ctx, key)
		if err != nil {
			return err
		}
		if etag != current {
			return errConflict
		}
	}
	path := filepath.Join(s.dir, key)
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	return protocol.Save(path, data)
}
