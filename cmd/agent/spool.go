package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"observatory/internal/protocol"
)

type spool struct {
	dir, id string
	current protocol.Minute
}

func (s *spool) record(t time.Time, sample int) error {
	second := t.Unix()
	minute := second / 60 * 60
	if s.current.At != minute {
		if err := s.flush(); err != nil {
			return err
		}
		s.current = protocol.Minute{At: minute}
	}
	s.current.Samples[second-minute] = sample
	return nil
}

func (s *spool) flush() error {
	if s.current.At == 0 {
		return nil
	}
	data, err := json.Marshal(s.current)
	if err != nil {
		return err
	}
	name := fmt.Sprintf("%d-%s.json", s.current.At, s.id)
	return protocol.Save(filepath.Join(s.dir, name), data)
}

func cleanTemporaryFiles(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".tmp-") {
			if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil {
				return err
			}
		}
	}
	return nil
}

func pending(dir string) ([]string, []protocol.Minute, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, nil, err
	}
	var paths []string
	var minutes []protocol.Minute
	cutoff := time.Now().Add(-7 * 24 * time.Hour).Unix()
	for _, entry := range entries {
		prefix, _, ok := strings.Cut(entry.Name(), "-")
		if !ok || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		timestamp, err := strconv.ParseInt(prefix, 10, 64)
		if err != nil || timestamp <= 0 || timestamp%60 != 0 {
			continue
		}
		path := filepath.Join(dir, entry.Name())
		if timestamp < cutoff {
			log.Printf("expiring unsent report %s", entry.Name())
			if err := os.Remove(path); err != nil {
				return nil, nil, err
			}
			continue
		}
		if len(minutes) == 60 || len(minutes) != 0 && protocol.HourStart(timestamp) != protocol.HourStart(minutes[0].At) {
			break
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, nil, err
		}
		var minute protocol.Minute
		if err := json.Unmarshal(data, &minute); err != nil || minute.At != timestamp {
			return nil, nil, fmt.Errorf("invalid pending report %s", path)
		}
		paths = append(paths, path)
		minutes = append(minutes, minute)
	}
	return paths, minutes, nil
}

func (c client) upload(ctx context.Context, dir string) {
	delay := time.Second
	for ctx.Err() == nil {
		sent, err := c.uploadBatch(ctx, dir)
		if err != nil && ctx.Err() == nil {
			log.Printf("report pending: %v", err)
			if !wait(ctx, delay) {
				return
			}
			delay = min(5*time.Second, delay*2)
			continue
		}
		delay = time.Second
		if !sent && !wait(ctx, time.Second) {
			return
		}
	}
}

func (c client) uploadBatch(ctx context.Context, dir string) (bool, error) {
	paths, minutes, err := pending(dir)
	if err != nil || len(paths) == 0 {
		return false, err
	}
	conn, err := c.dial(ctx, "report")
	if err != nil {
		return false, err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	if err := conn.exchange(time.Now().Add(45*time.Second), protocol.Frame{Type: "upload", Minutes: minutes}, "stored"); err != nil {
		return false, err
	}
	for _, path := range paths {
		if err := os.Remove(path); err != nil {
			return false, err
		}
	}
	return true, nil
}
