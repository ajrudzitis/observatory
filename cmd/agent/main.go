// observatory-agent measures a single route and uploads the recorded outcomes.
package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"flag"
	"fmt"
	"log"
	randv2 "math/rand/v2"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"

	"observatory/internal/protocol"
)

type client struct {
	endpoint string
	token    string
	tls      *tls.Config
}

type session struct {
	net.Conn
	reader *bufio.Reader
}

func (c client) dial(ctx context.Context, role string) (*session, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	dialer := tls.Dialer{Config: c.tls}
	raw, err := dialer.DialContext(ctx, "tcp", c.endpoint)
	if err != nil {
		return nil, err
	}
	conn := &session{Conn: raw, reader: protocol.Reader(raw)}
	deadline, _ := ctx.Deadline()
	if err := conn.exchange(deadline, protocol.Frame{Type: role, Version: protocol.Version, Token: c.token}, "ready"); err != nil {
		conn.Close()
		return nil, err
	}
	return conn, nil
}

func (s *session) exchange(deadline time.Time, frame protocol.Frame, expected string) error {
	if err := s.SetDeadline(deadline); err != nil {
		return err
	}
	if err := protocol.Send(s, frame); err != nil {
		return err
	}
	reply, err := protocol.Read(s.reader)
	if err == nil && reply.Type != expected {
		return fmt.Errorf("expected %s, received %q", expected, reply.Type)
	}
	return err
}

func wait(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (c client) reconnect(ctx context.Context, ready chan<- *session) {
	delay := 200 * time.Millisecond
	for ctx.Err() == nil {
		conn, err := c.dial(ctx, "probe")
		if err == nil {
			select {
			case ready <- conn:
			case <-ctx.Done():
				conn.Close()
			}
			return
		}
		if !wait(ctx, delay+randv2.N(delay/4)) {
			return
		}
		delay = min(800*time.Millisecond, delay*2)
	}
}

func (c client) measure(ctx context.Context, records *spool, timeout time.Duration) error {
	ready := make(chan *session)
	go c.reconnect(ctx, ready)
	var conn *session
	defer func() {
		if conn != nil {
			conn.Close()
		}
	}()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return records.flush()
		case conn = <-ready:
			log.Print("probe connected")
		case tick := <-ticker.C:
			sample := -1
			if conn != nil {
				start := time.Now()
				err := conn.exchange(start.Add(timeout), protocol.Frame{Type: "ping"}, "pong")
				if err == nil {
					sample = int(max(1, time.Since(start).Microseconds()))
				} else {
					log.Printf("probe lost: %v", err)
					conn.Close()
					conn = nil
					go c.reconnect(ctx, ready)
				}
			}
			if err := records.record(tick, sample); err != nil {
				return err
			}
		}
	}
}

func run(ctx context.Context) error {
	endpoint := flag.String("endpoint", "", "listener DNS name and port")
	caFile := flag.String("ca-file", "", "PEM file holding the private CA")
	tokenFile := flag.String("token-file", "", "file holding the shared token")
	dir := flag.String("state-dir", "", "persistent directory for pending reports")
	timeout := flag.Duration("timeout", 850*time.Millisecond, "probe deadline (less than one second)")
	flag.Parse()
	host, _, err := net.SplitHostPort(*endpoint)
	if err != nil || host == "" || *caFile == "" || *tokenFile == "" || *dir == "" || *timeout <= 0 || *timeout >= time.Second {
		return errors.New("provide --endpoint host:port, --ca-file, --token-file and --state-dir with a probe timeout below 1s")
	}
	roots := x509.NewCertPool()
	pem, err := os.ReadFile(*caFile)
	if err != nil {
		return err
	}
	if !roots.AppendCertsFromPEM(pem) {
		return errors.New("CA file contains no valid certificates")
	}
	raw, err := os.ReadFile(*tokenFile)
	if err != nil {
		return err
	}
	token, err := protocol.Token(string(raw))
	if err != nil {
		return err
	}
	if err := os.MkdirAll(*dir, 0700); err != nil {
		return err
	}
	lock, err := os.OpenFile(*dir+"/.lock", os.O_CREATE|os.O_RDONLY, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return fmt.Errorf("lock state directory: %w", err)
	}
	if err := cleanTemporaryFiles(*dir); err != nil {
		return err
	}
	c := client{endpoint: *endpoint, token: token, tls: &tls.Config{
		RootCAs: roots, ServerName: host, MinVersion: tls.VersionTLS13,
	}}
	records := &spool{dir: *dir, id: rand.Text()}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.upload(ctx, *dir)
	}()
	err = c.measure(ctx, records, *timeout)
	cancel()
	<-done
	return err
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}
