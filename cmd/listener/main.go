// observatory-listener answers authorized probes and persists reports.
package main

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"
	"time"

	"observatory/internal/protocol"
)

type credentials struct {
	cert  tls.Certificate
	token string
}

type server struct {
	creds    atomic.Pointer[credentials]
	lastSeen atomic.Int64
	reports  chan struct{}
	objects  objectStore
}

func (s *server) handle(ctx context.Context, conn net.Conn) {
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	reader := protocol.Reader(conn)
	hello, err := protocol.Read(reader)
	creds := s.creds.Load()
	if err != nil || hello.Version != protocol.Version ||
		subtle.ConstantTimeCompare([]byte(hello.Token), []byte(creds.token)) != 1 {
		return
	}
	switch hello.Type {
	case "probe", "report":
		if err := protocol.Send(conn, protocol.Frame{Type: "ready"}); err != nil {
			return
		}
	default:
		return
	}
	if hello.Type == "report" {
		select {
		case s.reports <- struct{}{}:
			defer func() { <-s.reports }()
		default:
			return
		}
		conn.SetDeadline(time.Now().Add(40 * time.Second))
		frame, err := protocol.Read(reader)
		if err != nil || frame.Type != "upload" || !validReport(frame.Minutes, time.Now()) {
			return
		}
		ctx, cancel := context.WithTimeout(ctx, 35*time.Second)
		defer cancel()
		if err := storeReport(ctx, s.objects, frame.Minutes); err != nil {
			log.Printf("store report: %v", err)
			return
		}
		protocol.Send(conn, protocol.Frame{Type: "stored"})
		return
	}
	for {
		conn.SetDeadline(time.Now().Add(8 * time.Second))
		frame, err := protocol.Read(reader)
		if err != nil || frame.Type != "ping" {
			return
		}
		if err := protocol.Send(conn, protocol.Frame{Type: "pong"}); err != nil {
			return
		}
		s.lastSeen.Store(time.Now().Unix())
	}
}

func (s *server) publishStatus(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		lastSeen := s.lastSeen.Load()
		status := protocol.Status{
			Version: protocol.Version, PublishedAt: time.Now().Unix(), LastSeen: lastSeen,
		}
		publishCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := saveStatus(publishCtx, s.objects, status)
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Printf("publish status: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func run(ctx context.Context) error {
	bind := flag.String("listen", fmt.Sprintf(":%d", protocol.Port), "TCP listen address")
	ec2 := flag.Bool("ec2", false, "read deployment settings from EC2 IMDSv2 user data")
	secretFile := flag.String("secret-file", "", "local JSON credentials file")
	outputDir := flag.String("output-dir", "", "local directory to receive telemetry")
	flag.Parse()
	s := &server{reports: make(chan struct{}, 1)}
	var load func(context.Context) ([]byte, error)
	switch {
	case *ec2 && *secretFile == "" && *outputDir == "":
		config, err := loadEC2(ctx)
		if err != nil {
			return err
		}
		aws := awsConfig{region: config.Region}
		s.objects = s3Store{aws: aws, bucket: config.Bucket}
		load = func(ctx context.Context) ([]byte, error) { return aws.secret(ctx, config.SecretParameter) }
	case !*ec2 && *secretFile != "" && *outputDir != "":
		s.objects = &localStore{dir: *outputDir}
		load = func(context.Context) ([]byte, error) { return os.ReadFile(*secretFile) }
	default:
		return errors.New("use --ec2 or provide --secret-file and --output-dir")
	}
	if err := s.loadCredentials(ctx, load); err != nil {
		return err
	}
	go s.reload(ctx, load)
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS13, GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
		return &s.creds.Load().cert, nil
	}}
	listener, err := tls.Listen("tcp", *bind, tlsConfig)
	if err != nil {
		return err
	}
	defer listener.Close()
	stop := context.AfterFunc(ctx, func() { listener.Close() })
	defer stop()
	go s.publishStatus(ctx)
	log.Printf("listening on %s", listener.Addr())
	connections := make(chan struct{}, 64)
	for {
		conn, err := listener.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		select {
		case connections <- struct{}{}:
			go func() {
				defer func() { <-connections }()
				s.handle(ctx, conn)
			}()
		default:
			conn.Close()
		}
	}
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}
