package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"time"

	"observatory/internal/protocol"
)

type deployment struct {
	Region          string `json:"region"`
	Bucket          string `json:"bucket"`
	SecretParameter string `json:"secretParameter"`
}

func loadEC2(ctx context.Context) (deployment, error) {
	const metadata = "http://169.254.169.254/latest"
	client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{}}
	defer client.CloseIdleConnections()
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, metadata+"/api/token", nil)
	if err != nil {
		return deployment{}, err
	}
	request.Header.Set("X-aws-ec2-metadata-token-ttl-seconds", "60")
	token, err := metadataRequest(client, request)
	if err != nil {
		return deployment{}, fmt.Errorf("IMDSv2 token: %w", err)
	}
	request, err = http.NewRequestWithContext(ctx, http.MethodGet, metadata+"/user-data", nil)
	if err != nil {
		return deployment{}, err
	}
	request.Header.Set("X-aws-ec2-metadata-token", string(token))
	data, err := metadataRequest(client, request)
	if err != nil {
		return deployment{}, fmt.Errorf("EC2 user data: %w", err)
	}
	var config deployment
	if err := json.Unmarshal(data, &config); err != nil {
		return deployment{}, err
	}
	if config.Region == "" || config.Bucket == "" || config.SecretParameter == "" {
		return deployment{}, errors.New("incomplete EC2 user data")
	}
	return config, nil
}

func metadataRequest(client *http.Client, request *http.Request) ([]byte, error) {
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %s", response.Status)
	}
	return io.ReadAll(io.LimitReader(response.Body, 16*1024))
}

func (s *server) loadCredentials(ctx context.Context, load func(context.Context) ([]byte, error)) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	data, err := load(ctx)
	if err != nil {
		return err
	}
	var secret struct {
		Token       string `json:"token"`
		Certificate string `json:"certificate"`
		PrivateKey  string `json:"privateKey"`
	}
	if err := json.Unmarshal(data, &secret); err != nil {
		return errors.New("invalid credentials JSON")
	}
	token, err := protocol.Token(secret.Token)
	if err != nil {
		return err
	}
	cert, err := tls.X509KeyPair([]byte(secret.Certificate), []byte(secret.PrivateKey))
	if err != nil {
		return err
	}
	now := time.Now()
	if now.Before(cert.Leaf.NotBefore) || !now.Before(cert.Leaf.NotAfter) {
		return errors.New("listener certificate is outside its validity period")
	}
	s.creds.Store(&credentials{cert: cert, token: token})
	return nil
}

func (s *server) reload(ctx context.Context, load func(context.Context) ([]byte, error)) {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := s.loadCredentials(ctx, load); err != nil && ctx.Err() == nil {
				log.Printf("reload credentials: %v", err)
			}
		}
	}
}
