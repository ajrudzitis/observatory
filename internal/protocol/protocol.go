// Package protocol defines the TLS wire format and S3 telemetry format.
package protocol

import (
	"bufio"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	Version   = 1
	MaxFrame  = 64 * 1024
	Port      = 8443
	Retention = 90 * 24 * time.Hour
)

type Frame struct {
	Type    string   `json:"type"`
	Version int      `json:"version,omitempty"`
	Token   string   `json:"token,omitempty"`
	Minutes []Minute `json:"minutes,omitempty"`
}

// Samples are indexed by UTC second within the minute. 0 means unobserved,
// -1 means probe failure, and a positive integer is round-trip microseconds.
type Minute struct {
	At      int64   `json:"at"`
	Samples [60]int `json:"samples"`
}

type Hour struct {
	Version int      `json:"version"`
	At      int64    `json:"at"`
	Minutes []Minute `json:"minutes"`
}

type Status struct {
	Version     int   `json:"version"`
	PublishedAt int64 `json:"publishedAt"`
	LastSeen    int64 `json:"lastSeen"`
}

func HourStart(t int64) int64 { return t / 3600 * 3600 }

func HourKey(t int64) string {
	return "telemetry/hours/" + time.Unix(t, 0).UTC().Format("2006/01/02/15") + ".json"
}

func Reader(r io.Reader) *bufio.Reader { return bufio.NewReaderSize(r, MaxFrame) }

func Read(r *bufio.Reader) (Frame, error) {
	var frame Frame
	data, err := r.ReadSlice('\n')
	if err != nil {
		return frame, err
	}
	return frame, json.Unmarshal(data, &frame)
}

func Send(w io.Writer, frame Frame) error { return json.NewEncoder(w).Encode(frame) }

func Token(value string) (string, error) {
	token := strings.TrimSpace(value)
	decoded, err := hex.DecodeString(token)
	if err != nil || len(decoded) != 32 {
		return "", fmt.Errorf("expected a 64-character hexadecimal token")
	}
	return token, nil
}

// Save makes a record visible to readers only after it has been written.
func Save(path string, data []byte) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if _, err := file.Write(data); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := os.Rename(file.Name(), path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
